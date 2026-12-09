const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function createHarness({ actor, targets = [], messages = [], combatants = [], sceneTokens = [] }) {
  const listeners = new Map();
  const chatMessages = [...messages];
  let ready;

  class MockRoll {
    constructor(formula, data = {}, options = {}) {
      this.formula = formula;
      this.data = data;
      this.options = options;
      this.terms = [...formula.matchAll(/(\d*)d(\d+)/gi)].map(match => ({
        class: 'Die', number: Number(match[1] || 1), faces: Number(match[2]),
        results: [], evaluated: false
      }));
      this.total = null;
      this.evaluated = false;
    }
    toJSON() {
      return {
        class: 'D20Roll', formula: this.formula, options: this.options,
        terms: this.terms.map(term => ({ ...term, results: [...term.results] })),
        total: this.total, evaluated: this.evaluated
      };
    }
    static fromData(data) {
      const roll = new this(data.formula, {}, data.options || {});
      roll.terms = data.terms;
      roll.total = Number(data.total);
      roll.evaluated = data.evaluated;
      return roll;
    }
    async toMessage(messageData, options = {}) {
      return ChatMessage.create({ ...messageData, roll: this, create: options.create });
    }
  }

  class MockD20Roll extends MockRoll {
    constructor(formula, data, options) { super(formula, data, options); }
    static async toMessage(rolls, messageData) {
      return ChatMessage.create({ ...messageData, rolls });
    }
  }
  class MockDamageRoll extends MockRoll {
    constructor(formula, data, options) { super(formula, data, options); }
    static async toMessage(rolls, messageData) {
      return ChatMessage.create({ ...messageData, rolls });
    }
  }

  const messagesCollection = {
    contents: chatMessages,
    get(id) { return chatMessages.find(message => message.id === id) || null; },
    find(callback) { return chatMessages.find(callback) || null; },
    filter(callback) { return chatMessages.filter(callback); }
  };

  const ChatMessage = {
    getSpeaker({ actor: speakerActor, token } = {}) {
      return {
        scene: token?.document?.parent?.id || null,
        actor: speakerActor?.id || null,
        token: token?.id || null,
        alias: speakerActor?.name || 'D&D Beyond'
      };
    },
    getWhisperRecipients() { return []; },
    async create(data) {
      const message = {
        id: `message-${chatMessages.length + 1}`,
        timestamp: Date.now(),
        ...data,
        async update(changes) {
          Object.assign(this, changes);
          if (changes['system.type']) this.system.type = changes['system.type'];
          return this;
        }
      };
      chatMessages.push(message);
      return message;
    }
  };

  const actors = actor ? [actor] : [];
  const sandbox = {
    document: {
      addEventListener(name, callback) { listeners.set(name, callback); },
      dispatchEvent() {},
      createElement() {
        let value = '';
        return {
          set textContent(next) { value = String(next); },
          get innerHTML() {
            return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
          }
        };
      },
      querySelector(selector) {
        const messageId = selector.split('"')[1];
        const message = chatMessages.find(entry => entry.id === messageId);
        if (!message) return null;
        return {
          querySelectorAll(query) {
            if (query !== 'recorded-targets .target-entries li.active[data-uuid]') return [];
            return (message.recordedTargetTokenUuids || []).map(uuid => ({ dataset: { uuid } }));
          }
        };
      }
    },
    CustomEvent: class { constructor(type, options = {}) { this.type = type; this.detail = options.detail; } },
    Hooks: { once(name, callback) { if (name === 'ready') ready = callback; } },
    game: {
      modules: { get: () => ({ version: '1.1.2' }) },
      user: { isGM: true, targets: new Set(targets) },
      messages: messagesCollection,
      scenes: {
        get(sceneId) {
          if (sceneId !== 'scene-1') return null;
          return { tokens: { get(tokenId) { return sceneTokens.find(token => token.id === tokenId) || null; } } };
        }
      },
      actors: {
        get(id) { return actors.find(entry => entry.id === id) || null; },
        filter(callback) { return actors.filter(callback); }
      },
      settings: { get(_module, key) { return key === 'actorMappings' ? { 'ddb-character-1': actor?.id } : {}; } },
      combat: { combatants }
    },
    ChatMessage,
    CONFIG: {
      DND5E: {
        abilities: { dex: { label: 'Dexterity' }, str: { label: 'Strength' } },
        skills: {}
      },
      Dice: { D20Roll: MockD20Roll, DamageRoll: MockDamageRoll }
    },
    console,
    Date, Set, Map, Array, Number, String, JSON, Math, Promise
  };

  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '../foundry-module/ddb-direct-roll-bridge/scripts/receiver.js'), 'utf8'),
    sandbox,
    { filename: 'receiver.js' }
  );
  ready();

  return {
    chatMessages,
    async send(payload) {
      listeners.get('DDB_DIRECT_ROLL_BRIDGE_WS_ROLL')({ detail: JSON.stringify(payload) });
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
    }
  };
}

function makeActor() {
  return {
    id: 'foundry-actor-1',
    name: 'Tyndall',
    system: { abilities: { dex: { value: 12 } } },
    items: [],
    getRollData() { return {}; }
  };
}

function d20Event({ rollId, action, rollType, total = 16, entityId = 'ddb-character-1' }) {
  return {
    eventType: 'dice/roll/fulfilled',
    entityId,
    data: {
      rollId, action,
      context: { entityId, entityType: 'character', name: 'Tyndall', messageScope: 'gameId' },
      rolls: [{
        rollType,
        diceNotation: { set: [{ count: 1, dieType: 'd20', operation: 0 }], constant: 0 },
        result: { values: [total], constant: 0, text: String(total), total }
      }]
    }
  };
}

test('D&D Beyond save matches one targeted Foundry save request and carries its DC and origin', async () => {
  const actor = makeActor();
  const token = { id: 'target-token', actor, document: { parent: { id: 'scene-1' } } };
  const origin = {
    id: 'save-request-1',
    type: 'usage',
    timestamp: Date.now(),
    system: {
      activity: { id: 'activity-save', name: 'Bone Maul', type: 'save' },
      item: { id: 'item-bone-maul', name: 'Bone Maul', type: 'feat' },
      buttons: [{ action: 'rollSave', dataset: { dc: 22, ability: 'str' } }]
    },
    recordedTargetTokenUuids: ['Scene.scene-1.Token.target-token']
  };
  const h = createHarness({ actor, messages: [origin], sceneTokens: [token] });
  await h.send(d20Event({ rollId: 'save-roll-1', action: 'str', rollType: 'save', total: 16 }));

  const save = h.chatMessages.find(message => message.flags?.['ddb-direct-roll-bridge']?.ddbRollId === 'save-roll-1');
  assert.ok(save);
  assert.equal(save.type, 'save');
  assert.equal(save.speaker.actor, actor.id);
  assert.equal(save.speaker.token, token.id);
  assert.equal(save.speaker.scene, 'scene-1');
  assert.equal(save.system.ability, 'str');
  assert.equal(save.system.origin, origin.id);
  assert.equal(save.system.activity.id, 'activity-save');
  assert.equal(save.system.item.id, 'item-bone-maul');
  assert.equal(save.rolls[0].options.target, 22);
  assert.equal(save.rolls[0].options.originatingMessage, origin.id);
  const d20 = save.rolls[0].terms.find(term => term.faces === 20);
  assert.equal(d20.options.target, 22);
  assert.equal(d20.options.criticalSuccess, 20);
  assert.equal(d20.options.criticalFailure, 1);
});

test('multiple matching save requests associate with the newest targeted usage card', async () => {
  const actor = makeActor();
  const now = Date.now();
  const request = (id, timestamp) => ({
    id, type: 'usage', timestamp,
    system: {
      activity: { id: `activity-${id}`, type: 'save' },
      item: { id: `item-${id}` },
      buttons: [{ action: 'rollSave', dataset: { dc: 22, ability: 'str' } }]
    },
    recordedTargetTokenUuids: ['Scene.scene-1.Token.target-token']
  });
  const h = createHarness({
    actor,
    messages: [request('older', now - 14000), request('newest', now)],
    sceneTokens: [{ id: 'target-token', actor }]
  });
  await h.send(d20Event({ rollId: 'save-roll-newest', action: 'str', rollType: 'save' }));

  const save = h.chatMessages.find(message => message.flags?.['ddb-direct-roll-bridge']?.ddbRollId === 'save-roll-newest');
  assert.ok(save);
  assert.equal(save.system.origin, 'newest');
  assert.equal(save.system.activity.id, 'activity-newest');
  assert.equal(save.system.item.id, 'item-newest');
  assert.equal(save.rolls[0].options.target, 22);
  assert.equal(save.rolls[0].options.originatingMessage, 'newest');
});

test('untargeted save requests remain standalone rather than receiving a guessed DC', async () => {
  const actor = makeActor();
  const h = createHarness({
    actor,
    messages: [{
      id: 'untargeted', type: 'usage', timestamp: Date.now(),
      system: {
        activity: { id: 'activity-untargeted', type: 'save' },
        item: { id: 'item-untargeted' },
        buttons: [{ action: 'rollSave', dataset: { dc: 22, ability: 'str' } }]
      }
    }],
    sceneTokens: [{ id: 'target-token', actor }]
  });
  await h.send(d20Event({ rollId: 'save-roll-untargeted', action: 'str', rollType: 'save' }));

  const save = h.chatMessages.find(message => message.flags?.['ddb-direct-roll-bridge']?.ddbRollId === 'save-roll-untargeted');
  assert.ok(save);
  assert.equal(save.system.origin, undefined);
  assert.equal(save.rolls[0].options.target, undefined);
  assert.equal(save.rolls[0].options.originatingMessage, null);
});

test('initiative adds the Dexterity score as hundredths to the combat tracker value', async () => {
  const actor = makeActor();
  const combatant = {
    id: 'combatant-1', actor, initiative: null,
    async update(changes) { Object.assign(this, changes); }
  };
  const h = createHarness({ actor, combatants: [combatant] });
  await h.send(d20Event({ rollId: 'initiative-roll-1', action: 'initiative', rollType: 'roll', total: 8 }));

  assert.equal(combatant.initiative, 8.12);
  const message = h.chatMessages.find(entry => entry.flags?.['ddb-direct-roll-bridge']?.ddbRollId === 'initiative-roll-1');
  assert.ok(message);
  assert.equal(message.flavor, 'Initiative');
  assert.equal(message.rolls[0].total, 8);
});

test('damage activity selection matches the incoming dice when an item has multiple damage activities', async () => {
  const actor = makeActor();
  const selected = {
    id: 'wall-fire-damage',
    name: 'Wall Damage',
    type: 'damage',
    damage: { parts: [{ number: 5, denomination: 8, types: ['fire'] }] },
    item: null,
    async use() {
      return {
        message: {
          id: 'wall-fire-usage',
          system: {
            activity: { id: this.id, name: this.name, type: this.type },
            item: { id: 'wall-fire-item', name: 'Wall of Fire (Legacy)' }
          }
        }
      };
    }
  };
  const activities = [
    { id: 'wall-fire-place', name: 'Place Wall', type: 'save', damage: { parts: [{ number: 6, denomination: 8, types: ['fire'] }] } },
    { id: 'wall-fire-ring', name: 'Place Ring', type: 'save', damage: { parts: [{ number: 6, denomination: 8, types: ['fire'] }] } },
    selected
  ];
  const item = {
    id: 'wall-fire-item', name: 'Wall of Fire (Legacy)', type: 'spell',
    system: { activities: new Map(activities.map(activity => [activity.id, activity])) }
  };
  actor.items.push(item);
  selected.item = item;
  const h = createHarness({ actor });
  await h.send({
    eventType: 'dice/roll/fulfilled',
    entityId: 'ddb-character-1',
    data: {
      rollId: 'wall-fire-damage-1',
      action: 'Wall of Fire (Legacy)',
      context: { entityId: 'ddb-character-1', name: 'Tyndall', messageScope: 'gameId' },
      rolls: [{
        rollType: 'damage',
        diceNotation: { set: [{ count: 5, dieType: 'd8', operation: 0 }], constant: 0 },
        result: { values: [1, 2, 3, 4, 5], constant: 0, total: 15 }
      }]
    }
  });

  const damage = h.chatMessages.find(message => message.flags?.['ddb-direct-roll-bridge']?.ddbRollId === 'wall-fire-damage-1');
  assert.ok(damage);
  assert.equal(damage.rolls[0].options.type, 'fire');
  assert.equal(damage.system.origin, 'wall-fire-usage');
});

for (const spell of [
  { name: 'Thunderwave (Legacy)', count: 2, rolledCount: 6, activityType: 'save', type: 'thunder', values: [2, 7, 4, 1, 7, 1] },
  { name: 'Shatter (Legacy)', count: 3, rolledCount: 6, activityType: 'save', type: 'thunder', values: [2, 1, 1, 5, 8, 4] },
  { name: 'Scorching Ray (Legacy)', count: 2, rolledCount: 2, activityType: 'attack', denomination: 6, type: 'fire', values: [6, 3] }
]) {
  test(`legacy ${spell.name} uses its legacy activity as the native damage source`, async () => {
    const actor = makeActor();
    const activity = {
      id: `${spell.activityType}-${spell.name.toLowerCase().replace(/[^a-z]+/g, '-')}`,
      name: spell.activityType === 'save' ? 'Save' : 'Attack',
      type: spell.activityType,
      damage: {
        ...(spell.activityType === 'save' ? { onSave: 'half' } : {}),
        parts: [{ number: spell.count, denomination: spell.denomination || 8, types: [spell.type] }]
      },
      item: null,
      async use() {
        return {
          message: {
            id: `${spell.name}-usage`,
            system: {
              activity: { id: this.id, name: this.name, type: this.type },
              item: { id: `${spell.name}-item`, name: spell.name }
            }
          }
        };
      }
    };
    const item = {
      id: `${spell.name}-item`,
      name: spell.name,
      type: 'spell',
      system: { activities: new Map([[activity.id, activity]]) }
    };
    activity.item = item;
    actor.items.push(item);
    const h = createHarness({ actor });
    await h.send({
      eventType: 'dice/roll/fulfilled',
      entityId: 'ddb-character-1',
      data: {
        rollId: `${spell.name}-damage-roll`,
        action: spell.name,
        context: { entityId: 'ddb-character-1', name: 'Tyndall', messageScope: 'gameId' },
        rolls: [{
          rollType: 'damage',
          diceNotation: { set: [{ count: spell.rolledCount, dieType: `d${spell.denomination || 8}`, operation: 0 }], constant: 0 },
          result: { values: spell.values, constant: 0, total: spell.values.reduce((sum, value) => sum + value, 0) }
        }]
      }
    });

    const damage = h.chatMessages.find(message =>
      message.flags?.['ddb-direct-roll-bridge']?.ddbRollId === `${spell.name}-damage-roll`
    );
    assert.ok(damage, 'native damage message should be created');
    assert.equal(damage.flags['ddb-direct-roll-bridge'].fallback, undefined);
    assert.equal(damage.rolls[0].options.type, spell.type);
    assert.equal(damage.system.origin, `${spell.name}-usage`);
  });
}
