(() => {
  const MODULE_ID = "ddb-direct-roll-bridge";
  const MODULE_VERSION = globalThis.game?.modules?.get?.(MODULE_ID)?.version || "1.1.2";
  const seen = new Set();
  const processing = new Set();
  const latestAttackContexts = new Map();
  const MAX_SEEN = 300;

  function log(...args) {
    console.debug(`${MODULE_ID} |`, ...args);
  }

  function escapeHtml(value) {
    const div = document.createElement("div");
    div.textContent = String(value ?? "");
    return div.innerHTML;
  }

  function parseEventDetail(detail) {
    if (!detail) return null;
    if (typeof detail === "string") {
      try { return JSON.parse(detail); } catch (_) { return null; }
    }
    if (typeof detail === "object") return detail;
    return null;
  }

  function emitExtensionEvent(name, payload) {
    document.dispatchEvent(new CustomEvent(name, { detail: JSON.stringify(payload || {}) }));
  }

  function getSpeaker(characterName, event = null) {
    const name = String(characterName || "").trim();
    const ddbId = String(event?.entityId || event?.data?.context?.entityId || "").trim();
    if (ddbId) {
      const actorId = game.settings.get(MODULE_ID, "actorMappings")?.[ddbId];
      const mappedActor = actorId ? game.actors.get(actorId) : null;
      if (mappedActor) return ChatMessage.getSpeaker({ actor: mappedActor });
    }
    if (!name) return ChatMessage.getSpeaker();
    const actors = game.actors?.filter?.(a => a.name?.toLowerCase() === name.toLowerCase()) || [];
    if (actors.length === 1) return ChatMessage.getSpeaker({ actor: actors[0] });
    return { ...ChatMessage.getSpeaker(), alias: name };
  }
  function buildContent(roll) {
    const character = escapeHtml(roll.character || "D&D Beyond");
    const title = escapeHtml(roll.title || "D&D Beyond Roll");
    const formula = escapeHtml(roll.formula || "");
    const diceSummary = escapeHtml(roll.diceSummary || "");
    const diceCount = Array.isArray(roll.dice) ? roll.dice.reduce((sum, d) => sum + Number(d.count || 0), 0) : 0;
    const diceLabel = diceSummary ? `${diceSummary}${diceCount ? ` (${diceCount} dice)` : ""}` : "";
    const total = roll.total !== null && roll.total !== undefined ? escapeHtml(roll.total) : "—";
    const raw = escapeHtml(roll.rawText || "");
    return `
      <div class="ddb-direct-roll-card">
        <div class="ddb-direct-roll-header">
          <div>
            <div class="ddb-direct-roll-character">${character}</div>
            <div class="ddb-direct-roll-title">${title}</div>
          </div>
          <div class="ddb-direct-roll-total">${total}</div>
        </div>
        ${formula ? `<div class="ddb-direct-roll-formula"><strong>Formula:</strong> ${formula}</div>` : ""}
        ${diceLabel ? `<div class="ddb-direct-roll-dice"><strong>Dice:</strong> ${diceLabel}</div>` : ""}
        ${raw ? `<details class="ddb-direct-roll-raw"><summary>D&D Beyond text</summary><div>${raw}</div></details>` : ""}
      </div>
    `;
  }

  function remember(id) {
    if (!id || seen.has(id)) return false;
    seen.add(id);
    if (seen.size > MAX_SEEN) seen.delete(seen.values().next().value);
    return true;
  }

  function findExistingMessage(id) {
    if (!id || !game.messages) return null;
    return game.messages.find(message => message.getFlag?.(MODULE_ID, "ddbRollId") === id) || null;
  }

  function isFallbackEligibleEvent(event) {
    // The standalone D&D Beyond dice roller does not have a character-sheet
    // action to map. Accept any fulfilled roll with a complete, safe dice
    // result so unsupported/custom roll types still reach Foundry chat.
    if (event?.eventType !== "dice/roll/fulfilled" || !event?.data?.rollId) return false;

    const source = event?.data?.rolls?.[0];
    const sets = source?.diceNotation?.set;
    const values = source?.result?.values;
    const total = source?.result?.total;
    if (!Array.isArray(sets) || !sets.length || !Array.isArray(values) || !values.length) return false;
    if (total === null || total === undefined || !Number.isFinite(Number(total))) return false;
    if (!values.every(value => Number.isFinite(Number(value)))) return false;

    return sets.every(set => {
      const dieType = String(set?.dieType || "");
      const count = Number(set?.count || set?.dice?.length || 0);
      return /^d\d+$/i.test(dieType) && Number.isInteger(count) && count > 0;
    });
  }

  function buildFallbackRoll(event, reason) {
    const data = event?.data || {};
    const source = data.rolls?.[0] || {};
    const result = source.result || {};
    const notation = source.diceNotation || {};
    const sets = Array.isArray(notation.set) ? notation.set : [];
    const values = Array.isArray(result.values) ? result.values : [];
    let valueOffset = 0;
    const formulaParts = [];
    const diceParts = [];
    for (const set of sets) {
      const count = Number(set.count || set.dice?.length || 0);
      const dieType = String(set.dieType || "die").toLowerCase();
      let part = count > 0 ? `${count}${dieType}` : dieType;
      const operation = Number(set.operation || 0);
      if (count > 1 && operation === 2) part += "kh1";
      else if (count > 1 && operation === 1) part += "kl1";
      formulaParts.push(part);

      const available = count > 0 ? values.slice(valueOffset, valueOffset + count) : [];
      if (available.length) diceParts.push(`${dieType}: ${available.map(Number).join(", ")}`);
      valueOffset += count;
    }
    if (valueOffset < values.length) diceParts.push(`Additional results: ${values.slice(valueOffset).map(Number).join(", ")}`);
    const constant = Number(notation.constant ?? result.constant ?? 0);
    if (Number.isFinite(constant) && constant !== 0) formulaParts.push(String(constant));
    const formula = formulaParts.join(" + ").replace(/\+ -/g, "-");
    const character = String(data.context?.name || "D&D Beyond").trim();
    const action = String(data.action || "Roll").trim();
    const rollType = String(source.rollType || "roll").trim();
    const total = result.total !== null && result.total !== undefined && Number.isFinite(Number(result.total))
      ? Number(result.total) : null;
    return {
      character,
      title: `${action} — ${rollType} (Fallback)`,
      formula,
      diceSummary: diceParts.join("; "),
      dice: sets.map(set => ({ count: Number(set.count || set.dice?.length || 0) })),
      total,
      rawText: reason === "Standalone D&D Beyond custom dice roll"
        ? "Standalone custom dice roll captured from D&D Beyond."
        : `Native Foundry processing failed: ${String(reason || "unknown error")}`
    };
  }

  async function postFallbackCard(event, reason) {
    const id = event?.data?.rollId;
    if (!id) throw new Error("Cannot create fallback without a D&D Beyond roll ID");
    const roll = buildFallbackRoll(event, reason);
    const messageData = {
      speaker: getSpeaker(roll.character, event),
      content: buildContent(roll),
      flags: {
        [MODULE_ID]: {
          ddbRollId: id,
          source: "ddb-websocket-fallback",
          fallback: true,
          failureReason: String(reason || "Native processing failed").slice(0, 500),
          characterId: event.entityId || event.data?.context?.entityId || null
        }
      }
    };
    if (event.messageScope === "userId" || event.data?.context?.messageScope === "userId") {
      messageData.whisper = ChatMessage.getWhisperRecipients("GM").map(user => user.id);
    }
    const message = await ChatMessage.create(messageData);
    if (!message?.id) throw new Error("Foundry did not return a message for the fallback card");
    return message;
  }

  function buildNativeCustomRoll(event) {
    const source = event?.data?.rolls?.[0];
    const notation = source?.diceNotation;
    const result = source?.result;
    const sets = notation?.set;
    const values = result?.values;
    if (!Array.isArray(sets) || !sets.length || !Array.isArray(values) || !values.length) {
      throw new Error("Custom roll is missing dice notation or individual die results");
    }

    const formulaParts = [];
    let expectedDice = 0;
    for (const set of sets) {
      const dieType = String(set?.dieType || "").toLowerCase();
      const count = Number(set?.count || set?.dice?.length || 0);
      if (!/^d\d+$/.test(dieType) || !Number.isInteger(count) || count < 1) {
        throw new Error("Custom roll contains an invalid die type or count");
      }
      let part = `${count}${dieType}`;
      const operation = Number(set.operation || 0);
      if (count > 1 && operation === 2) part += "kh1";
      else if (count > 1 && operation === 1) part += "kl1";
      else if (operation !== 0) throw new Error(`Unsupported custom dice operation: ${operation}`);
      formulaParts.push(part);
      expectedDice += count;
    }

    if (expectedDice !== values.length) {
      throw new Error(`D&D Beyond supplied ${values.length} die results; notation expects ${expectedDice}`);
    }
    if (!values.every(value => Number.isInteger(Number(value)))) {
      throw new Error("Custom roll contains a non-integer die result");
    }

    const constant = Number(notation.constant ?? result.constant ?? 0);
    if (!Number.isFinite(constant)) throw new Error("Custom roll has an invalid constant modifier");
    if (constant !== 0) formulaParts.push(String(constant));
    const formula = formulaParts.join(" + ").replace(/\+ -/g, "-");

    let rollData = {};
    try {
      const actor = resolveActorForEvent(event);
      rollData = actor.getRollData();
    } catch (_) {
      // A standalone dice roll does not require a mapped actor.
    }

    const template = new Roll(formula, rollData);
    const data = template.toJSON();
    let valueOffset = 0;
    for (const term of data.terms) {
      if (term.faces) {
        const count = Number(term.number || 1);
        const faces = Number(term.faces);
        const results = values.slice(valueOffset, valueOffset + count).map(value => {
          const resultValue = Number(value);
          if (resultValue < 1 || resultValue > faces) {
            throw new Error(`Custom roll result ${resultValue} is outside d${faces}`);
          }
          return { result: resultValue, active: true, discarded: false };
        });
        if (results.length !== count) throw new Error("Custom roll dice terms do not match D&D Beyond results");
        term.results = results;
        valueOffset += count;
      }
      term.evaluated = true;
    }
    if (valueOffset !== values.length) throw new Error("Could not map all D&D Beyond die results to the Foundry roll");

    data.evaluated = true;
    data.total = Number(result.total);
    const roll = Roll.fromData(data);
    if (!Number.isFinite(Number(roll.total)) || Number(roll.total) !== Number(result.total)) {
      throw new Error(`Reconstructed Foundry total ${roll.total} does not match D&D Beyond total ${result.total}`);
    }
    return roll;
  }

  async function postNativeCustomRoll(event) {
    if (!game.user?.isGM) throw new Error("The Foundry session receiving rolls must be a GM");
    const roll = buildNativeCustomRoll(event);
    const character = String(event.data.context?.name || "D&D Beyond").trim();
    const messageData = {
      speaker: getSpeaker(character, event),
      flavor: "Custom Roll",
      flags: {
        [MODULE_ID]: {
          ddbRollId: event.data.rollId,
          source: "ddb-websocket-custom",
          characterId: event.entityId || event.data.context?.entityId || null
        }
      }
    };
    if (event.messageScope === "userId" || event.data.context?.messageScope === "userId") {
      messageData.whisper = ChatMessage.getWhisperRecipients("GM").map(user => user.id);
    }
    const message = await roll.toMessage(messageData, { create: true });
    if (!message?.id) throw new Error("Foundry did not create a native custom-roll chat message");
    return { message, roll };
  }

  function normalizeItemName(name) {
    return String(name || "")
      .normalize("NFKC")
      .replace(/[‘’‛′]/g, "'")
      .replace(/[“”]/g, '"')
      .trim()
      .replace(/\s*\(legacy\)$/i, "")
      .toLowerCase();
  }

  function selectPreferredAttackActivity(activities, item, kind) {
    if (activities.length === 1) return activities[0];

    const preferred = activities.filter(
      activity => normalizeItemName(activity.name) === "attack"
    );

    if (preferred.length === 1) return preferred[0];

    throw new Error(
      `Expected one ${kind} activity on ${item.name}, found ${activities.length}`
    );
  }

  function getDiceSignature(sets) {
    if (!Array.isArray(sets) || !sets.length) return null;
    const dice = [];    for (const set of sets) {
      const count = Number(set.count || set.dice?.length || 0);
      const faces = Number(String(set.dieType || "").replace(/^d/i, ""));
      if (!Number.isInteger(count) || count < 1 || !Number.isInteger(faces) || faces < 2) return null;
      dice.push(`${count}d${faces}`);
    }
    return dice.sort().join("+");
  }

  function getDamagePartSignature(part) {
    if (Number(part?.number) > 0 && Number(part?.denomination) > 1) {
      return `${Number(part.number)}d${Number(part.denomination)}`;
    }
    const formula = String(part?.formula || part?.custom?.formula || "");
    const dice = [...formula.matchAll(/(\d*)d(\d+)/gi)]
      .map(match => `${Number(match[1] || 1)}d${Number(match[2])}`)
      .sort();
    return dice.length ? dice.join("+") : null;
  }

  function getEventDamageSignatures(sources) {
    if (!Array.isArray(sources) || !sources.length) return null;
    return sources.map(source => {
      const sets = source?.diceNotation?.set;
      if (!Array.isArray(sets) || sets.length !== 1) return null;
      const set = sets[0];
      const count = Number(set.count || set.dice?.length || 0);
      const faces = Number(String(set.dieType || "").replace(/^d/i, ""));
      if (!Number.isInteger(count) || count < 1 || !Number.isInteger(faces) || faces < 2) return null;
      return { count, faces };
    });
  }

  function getActivityDamageSignatures(activity) {
    return (activity.damage?.parts || []).map((part, index) => {
      const signature = getDamagePartSignature(part);
      const match = String(signature || "").match(/^(\d+)d(\d+)$/i);
      return match ? { index, count: Number(match[1]), faces: Number(match[2]) } : null;
    }).filter(Boolean);
  }

  function matchActivityDamageParts(activity, sources) {
    const eventSignatures = getEventDamageSignatures(sources);
    const activitySignatures = getActivityDamageSignatures(activity);
    if (!eventSignatures || eventSignatures.some(signature => !signature) ||
        !activitySignatures.length || eventSignatures.length > activitySignatures.length) return null;

    // A D&D Beyond damage event may report only one component of a
    // multi-part activity (e.g. the weapon's base damage separately from
    // its bonus damage). Flat-only activity parts have no dice signature
    // and are intentionally excluded from matching.
    const assignments = [];
    const used = new Set();
    function assign(sourceIndex) {
      if (sourceIndex === eventSignatures.length) return true;
      const eventSignature = eventSignatures[sourceIndex];
      for (const activitySignature of activitySignatures) {
        if (used.has(activitySignature.index) ||
            activitySignature.faces !== eventSignature.faces ||
            eventSignature.count < activitySignature.count) continue;
        used.add(activitySignature.index);
        assignments[sourceIndex] = activitySignature.index;
        if (assign(sourceIndex + 1)) return true;
        used.delete(activitySignature.index);
      }
      return false;
    }
    return assign(0) ? assignments : null;
  }

  function activityMatchesDamageRolls(activity, sources) {
    return matchActivityDamageParts(activity, sources) !== null;
  }

  function findAttackSource(event) {
    const data = event?.data;
    const action = String(data?.action || "").trim();
    if (!action) throw new Error("Missing D&D Beyond action name");
    const actor = resolveActorForEvent(event);

    const items = actor.items.filter(i => normalizeItemName(i.name) === normalizeItemName(action));
    if (items.length === 1) {
      const item = items[0];
      const activities = Array.from(item.system.activities?.values?.() || item.system.activities || [])
        .filter(a => a.type === "attack");
      if (activities.length) return { actor, item, activity: selectPreferredAttackActivity(activities, item, "attack"), standalone: false };
      if (normalizeItemName(action) === "blade of disaster") return { actor, item, activity: null, standalone: true };
    }
    if (!items.length && normalizeItemName(action) === "blade of disaster") {
      return { actor, item: null, activity: null, standalone: true };
    }
    throw new Error(`Expected one item with an attack activity named "${action}" on ${actor.name}, found ${items.length}`);
  }

  function buildNativeD20Roll(event, actor, activity, usageMessage) {
    const source = event.data.rolls?.[0];
    const notation = source?.diceNotation;
    const result = source?.result;
    if (!notation || !Array.isArray(notation.set) || !result || !Array.isArray(result.values)) {
      throw new Error("D&D Beyond attack event is missing dice notation or result values");
    }

    const sets = notation.set;
    if (!sets.length || sets.some(s => String(s.dieType).toLowerCase() !== "d20")) {
      throw new Error("Only d20 attack rolls are currently supported by native reconstruction");
    }

    const formulaParts = sets.map(s => {
      const count = Number(s.count || s.dice?.length || 0);
      if (!Number.isInteger(count) || count < 1) throw new Error("Invalid d20 count in D&D Beyond notation");
      let part = `${count}${String(s.dieType).toLowerCase()}`;
      const operation = Number(s.operation || 0);
      if (count > 1 && operation === 2) part += "kh1";
      else if (count > 1 && operation === 1) part += "kl1";
      return part;
    });
    const constant = Number(notation.constant ?? result.constant ?? 0);
    if (!Number.isFinite(constant)) throw new Error("Invalid D&D Beyond roll modifier");
    if (constant !== 0) formulaParts.push(String(constant));
    const formula = formulaParts.join(" + ").replace(/\+ -/g, "-");

    const targets = usageMessage?.system?.targets || [];
    const target = targets.length === 1 ? targets[0].ac : undefined;
    const ability = activity?.attack?.ability && activity.attack.ability !== "none"
      ? activity.attack.ability : activity?._getAbilityOptions?.()[0]?.value || actor.spellcastingAbility || "int";
    const item = activity?.item || null;
    const last = item?.getFlag("dnd5e", `last.${activity.id}`) || {};
    const attackModes = item?.system.attackModes || [];
    const ammunitionOptions = item?.system.ammunitionOptions || [];
    const masteryOptions = item?.system.masteryOptions || [];
    const attackMode = attackModes.some(option => option.value === last.attackMode)
      ? last.attackMode : attackModes[0]?.value;
    const ammunition = ammunitionOptions.some(option => option.value === last.ammunition)
      ? last.ammunition : ammunitionOptions[0]?.value;
    const mastery = masteryOptions.some(option => option.value === last.mastery)
      ? last.mastery : masteryOptions[0]?.value;
    const options = {
      target: Number.isFinite(target) ? target : undefined,
      ability, ammunition, attackMode, mastery,
      criticalSuccess: activity?.criticalThreshold ?? 18,
      criticalFailure: 1,
      rollType: "attack",
      configured: true,
      originatingMessage: usageMessage?.id || undefined
    };

    const roll = new CONFIG.Dice.D20Roll(formula, actor.getRollData(), options);
    const data = roll.toJSON();
    const dieTerms = data.terms.filter(t => t.class === "D20Die" || t.faces === 20);
    const diceCount = dieTerms.reduce((sum, t) => sum + Number(t.number || 1), 0);
    if (diceCount !== result.values.length) {
      throw new Error(`D&D Beyond supplied ${result.values.length} d20 values; Foundry formula expects ${diceCount}`);
    }

    const keptValue = Number(result.total) - constant;
    let valuesUsed = 0;
    let selectedOne = false;
    for (const term of data.terms) {
      if (term.class === "D20Die" || term.faces === 20) {
        const count = Number(term.number || 1);
        term.results = result.values.slice(valuesUsed, valuesUsed + count).map(value => {
          const face = Number(value);
          let active = true;
          const hasKeepRule = sets.some(s => Number(s.count || 0) > 1 && Number(s.operation || 0) !== 0);
          if (hasKeepRule) {
            active = !selectedOne && face === keptValue;
            if (active) selectedOne = true;
          }
          return { result: face, active, discarded: !active };
        });
        valuesUsed += count;
        term.evaluated = true;
      } else {
        term.evaluated = true;
      }
    }

    data.evaluated = true;
    data.total = Number(result.total);
    data.options = { ...data.options, ...options };
    return CONFIG.Dice.D20Roll.fromData(data);
  }


  function resolveActorForEvent(event) {
    const ddbId = String(event?.entityId || event?.data?.context?.entityId || "").trim();
    const name = String(event?.data?.context?.name || "").trim();
    if (ddbId) {
      const mappings = game.settings.get(MODULE_ID, "actorMappings") || {};
      const actorId = mappings[ddbId];
      if (actorId) {
        const actor = game.actors.get(actorId);
        if (actor) return actor;
        console.warn(`${MODULE_ID} | D&D Beyond character mapping points to a missing Foundry actor; trying name fallback`, {
          ddbId, actorId, characterName: name
        });
      }
    }
    if (!name) throw new Error(`No Foundry actor mapping or D&D Beyond character name is available (DDB ID: ${ddbId || "missing"})`);
    const actors = game.actors.filter(a => a.name?.toLowerCase() === name.toLowerCase());
    if (actors.length !== 1) throw new Error(`Expected one Foundry actor named "${name}", found ${actors.length}. Configure a DDB character mapping in Module Settings.`);
    return actors[0];
  }

  function resolveAbility(action) {
    const value = String(action || "").trim().toLowerCase();
    const abilities = CONFIG.DND5E.abilities || {};
    for (const [key, data] of Object.entries(abilities)) {
      if (key.toLowerCase() === value || String(data.label || "").toLowerCase() === value) return key;
    }
    return null;
  }

  function resolveSkill(action) {
    const value = String(action || "").trim().toLowerCase();
    const skills = CONFIG.DND5E.skills || {};
    for (const [key, data] of Object.entries(skills)) {
      if (key.toLowerCase() === value || String(data.label || "").toLowerCase() === value) return key;
    }
    return null;
  }

  function getRecordedTargetTokens(message) {
    const card = document.querySelector?.(`[data-message-id="${message.id}"]`);
    if (!card) return [];

    const entries = Array.from(card.querySelectorAll?.(
      "recorded-targets .target-entries li.active[data-uuid]"
    ) || []);
    const uuids = entries.map(entry => String(entry.dataset?.uuid || "").trim()).filter(Boolean);
    const tokens = [];

    for (const uuid of uuids) {
      const match = uuid.match(/^Scene\.([^.]+)\.Token\.([^.]+)$/);
      if (!match) continue;
      const tokenDocument = game.scenes?.get?.(match[1])?.tokens?.get?.(match[2]);
      const token = tokenDocument?.object || tokenDocument;
      if (token?.actor) tokens.push(token);
    }

    return tokens;
  }

  function findPendingSaveRequest(actor, ability) {
    const now = Date.now();
    const candidates = [];
    for (const message of Array.from(game.messages?.contents || [])) {
      if (message.type !== "usage" || !message.system?.activity || !message.system?.item) continue;
      const timestamp = Number(message.timestamp || message._source?.timestamp || 0);
      if (!timestamp || now - timestamp > 10 * 60 * 1000 || timestamp > now + 60 * 1000) continue;
      const buttons = Array.isArray(message.system.buttons) ? message.system.buttons : [];
      const requests = buttons.filter(button =>
        button.action === "rollSave" &&
        String(button.dataset?.ability || "").toLowerCase() === ability &&
        Number.isFinite(Number(button.dataset?.dc))
      );
      if (requests.length !== 1) continue;

      const targetTokens = getRecordedTargetTokens(message).filter(token =>
        (token.actor?.id || token.document?.actor?.id) === actor.id
      );
      if (targetTokens.length === 1) {
        candidates.push({ message, button: requests[0], token: targetTokens[0] });
      }
    }

    if (!candidates.length) return null;

    // When a creature has triggered the same save more than once, the newest
    // matching usage card is the active request. Do not let older test cards
    // make a later, otherwise exact match ambiguous.
    candidates.sort((a, b) =>
      Number(b.message.timestamp || b.message._source?.timestamp || 0) -
      Number(a.message.timestamp || a.message._source?.timestamp || 0)
    );
    const newestTimestamp = Number(candidates[0].message.timestamp || candidates[0].message._source?.timestamp || 0);
    const secondTimestamp = candidates[1]
      ? Number(candidates[1].message.timestamp || candidates[1].message._source?.timestamp || 0)
      : null;
    if (secondTimestamp === newestTimestamp) {
      log("D&D Beyond save was not associated because the newest matching Foundry save requests have identical timestamps", {
        actor: actor.name, ability, requests: candidates.filter(candidate =>
          Number(candidate.message.timestamp || candidate.message._source?.timestamp || 0) === newestTimestamp
        ).map(candidate => candidate.message.id)
      });
      return null;
    }
    if (candidates.length > 1) {
      log("D&D Beyond save associated with the most recent matching Foundry save request", {
        actor: actor.name, ability, selected: candidates[0].message.id,
        olderRequests: candidates.slice(1).map(candidate => candidate.message.id)
      });
    }
    return candidates[0];
  }

  function buildNativeCheckSaveRoll(event, actor, ability, saveRequest = null) {
    const source = event.data.rolls?.[0];
    const notation = source?.diceNotation;
    const result = source?.result;
    if (!notation || !Array.isArray(notation.set) || !result || !Array.isArray(result.values)) {
      throw new Error("D&D Beyond event is missing dice notation or result values");
    }
    const sets = notation.set;
    if (!sets.length || sets.some(s => String(s.dieType).toLowerCase() !== "d20")) {
      throw new Error("Native check/save reconstruction currently requires d20 dice");
    }
    const parts = sets.map(s => {
      const count = Number(s.count || s.dice?.length || 0);
      if (!Number.isInteger(count) || count < 1) throw new Error("Invalid d20 count in D&D Beyond notation");
      let part = `${count}d20`;
      const operation = Number(s.operation || 0);
      if (count > 1 && operation === 2) part += "kh1";
      else if (count > 1 && operation === 1) part += "kl1";
      return part;
    });
    const constant = Number(notation.constant ?? result.constant ?? 0);
    if (!Number.isFinite(constant)) throw new Error("Invalid D&D Beyond roll modifier");    if (constant !== 0) parts.push(String(constant));
    const formula = parts.join(" + ").replace(/\+ -/g, "-");
    const rollOptions = {
      ability,
      target: saveRequest ? Number(saveRequest.button.dataset.dc) : undefined,
      criticalSuccess: 20,
      criticalFailure: 1,
      configured: true,
      rollType: saveRequest ? "save" : undefined,
      originatingMessage: saveRequest?.message?.id || null
    };
    const roll = new CONFIG.Dice.D20Roll(formula, actor.getRollData(), rollOptions);
    const data = roll.toJSON();
    const dieTerms = data.terms.filter(t => t.class === "D20Die" || t.faces === 20);
    const expectedDice = dieTerms.reduce((sum, t) => sum + Number(t.number || 1), 0);
    if (expectedDice !== result.values.length) {
      throw new Error(`D&D Beyond supplied ${result.values.length} d20 values; Foundry formula expects ${expectedDice}`);
    }
    const keptValue = Number(result.total) - constant;
    let offset = 0;
    let selectedOne = false;
    for (const term of data.terms) {
      if (term.class === "D20Die" || term.faces === 20) {
        const count = Number(term.number || 1);
        term.options = {
          ...term.options,
          criticalSuccess: rollOptions.criticalSuccess,
          criticalFailure: rollOptions.criticalFailure,
          ...(Number.isFinite(rollOptions.target) ? { target: rollOptions.target } : {})
        };
        term.results = result.values.slice(offset, offset + count).map(value => {
          const face = Number(value);
          let active = true;
          const hasKeepRule = sets.some(s => Number(s.count || 0) > 1 && Number(s.operation || 0) !== 0);
          if (hasKeepRule) {
            active = !selectedOne && face === keptValue;
            if (active) selectedOne = true;
          }
          return { result: face, active, discarded: !active };
        });
        offset += count;
      }
      term.evaluated = true;
    }
    data.evaluated = true;
    data.total = Number(result.total);
    data.options = { ...data.options, ...rollOptions };
    return CONFIG.Dice.D20Roll.fromData(data);
  }

  async function postNativeCheckOrSave(event, kind, abilityOverride = null) {
    if (!game.user?.isGM) throw new Error("The Foundry session receiving rolls must be a GM");
    const actor = resolveActorForEvent(event);
    const action = event.data.action;
    const ability = abilityOverride || resolveAbility(action);
    const skill = kind === "check" ? resolveSkill(action) : null;
    const resolvedAbility = ability || (skill ? CONFIG.DND5E.skills[skill]?.ability : null);
    if (!resolvedAbility) throw new Error(`Could not identify the ${kind} ability or skill from "${action}"`);
    const saveRequest = kind === "save" ? findPendingSaveRequest(actor, resolvedAbility) : null;
    const roll = buildNativeCheckSaveRoll(event, actor, resolvedAbility, saveRequest);
    const system = kind === "save"
      ? {
          ability: resolvedAbility,
          type: "ability",
          ...(saveRequest ? {
            activity: saveRequest.message.system.activity,
            item: saveRequest.message.system.item,
            origin: saveRequest.message.id,
            targets: [],
            deltas: { actor: [], item: {} },
            outcome: null,
            resisted: false
          } : {})
        }
      : { ability: resolvedAbility, skill: skill || null, tool: null, type: "ability" };
    const messageData = {
      speaker: (() => {
        const speaker = saveRequest
          ? ChatMessage.getSpeaker({ actor, token: saveRequest.token })
          : ChatMessage.getSpeaker({ actor });
        if (saveRequest) {
          speaker.scene = saveRequest.token.document?.parent?.id ||
            saveRequest.token.parent?.id || speaker.scene || null;
          speaker.token = saveRequest.token.id || saveRequest.token.document?.id || speaker.token;
        }
        return speaker;
      })(),
      flavor: `${action} - ${kind === "save" ? "Saving Throw" : "Ability Check"}`,
      type: kind,
      system,
      flags: {
        [MODULE_ID]: {
          ddbRollId: event.data.rollId,
          source: "ddb-websocket",
          characterId: event.entityId || event.data.context?.entityId || null
        }
      }
    };
    if (event.messageScope === "userId" || event.data.context?.messageScope === "userId") {
      messageData.whisper = ChatMessage.getWhisperRecipients("GM").map(user => user.id);
    }
    const message = await CONFIG.Dice.D20Roll.toMessage([roll], messageData, { create: true });
    return { message, actor, roll, ability: resolvedAbility, skill, saveRequest };
  }

  async function postNativeInitiative(event) {
    const initiativeAbility = resolveAbility(event.data.action) || "dex";
    const result = await postNativeCheckOrSave(event, "check", initiativeAbility);
    await result.message.update({
      flavor: "Initiative",
      "system.type": "initiative",
      "system.skill": null,
      "flags.core.initiativeRoll": true
    });
    const combatants = game.combat?.combatants?.filter(c => c.actor?.id === result.actor.id) || [];
    if (combatants.length === 1) {
      const dexterity = Number(result.actor.system?.abilities?.dex?.value);
      const initiative = Number.isFinite(dexterity)
        ? Number((Number(result.roll.total) + dexterity / 100).toFixed(2))
        : Number(result.roll.total);
      await combatants[0].update({ initiative });
      log("Updated combat initiative from D&D Beyond", {
        actor: result.actor.name, total: result.roll.total, dexterity,
        initiative, combatant: combatants[0].id
      });
    } else {
      log("Posted initiative roll but did not update combat", {
        actor: result.actor.name, matchingCombatants: combatants.length
      });
    }
    return result;
  }


  function findDamageSource(event) {
    const actor = resolveActorForEvent(event);
    const action = String(event.data.action || "").trim();
    const baseAction = action.replace(/\s*\(lvl\s*\d+\)\s*$/i, "").trim();
    const items = actor.items.filter(item => normalizeItemName(item.name) === normalizeItemName(baseAction));
    const sources = event.data.rolls || [];
    if (normalizeItemName(baseAction) === "blade of disaster") {
      return { actor, item: items[0] || null, activity: null, standalone: true, damageType: "force" };
    }
    if (!items.length) throw new Error(`Expected one item named "${baseAction}" on ${actor.name}, found 0`);
    const itemActivities = items.flatMap(item => Array.from(item.system.activities?.values?.() || item.system.activities || [])
      .filter(activity => Array.isArray(activity.damage?.parts) && activity.damage.parts.length)
      .map(activity => ({ item, activity })));
    const matching = itemActivities.filter(({ activity }) => activityMatchesDamageRolls(activity, sources));
    if (!matching.length) throw new Error(`No matching damage activity found for "${action}" on ${actor.name}`);
    const eventSignature = sources.map(source => {
      const set = source?.diceNotation?.set?.[0];
      return set ? `${Number(set.count || set.dice?.length || 0)}d${Number(String(set.dieType || "").replace(/^d/i, ""))}` : "";
    }).sort().join("+");
    const exact = matching.filter(({ activity }) =>
      (activity.damage?.parts || []).map(getDamagePartSignature).filter(Boolean).sort().join("+") === eventSignature
    );
    const pool = exact.length ? exact : matching;
    const feature = pool.filter(({ item, activity }) => item.type === "feat" && activity.type === "damage");
    const upcast = /\(lvl\s*\d+\)/i.test(action)
      ? feature.filter(({ activity }) => !/fiends or undead/i.test(String(activity.name || "")))
      : [];
    const selected = upcast.length === 1 ? upcast[0]
      : feature.length === 1 ? feature[0] : pool.length === 1 ? pool[0] : null;
    if (!selected) throw new Error(`Found ${pool.length} equally valid damage activities for "${action}" on ${actor.name}`);
    return { actor, item: selected.item, activity: selected.activity, standalone: false };
  }

  function findHealingSource(event) {
    const actor = resolveActorForEvent(event);
    const action = String(event.data.action || "").trim();
    const items = actor.items.filter(item => normalizeItemName(item.name) === normalizeItemName(action));
    if (!items.length) {
      throw new Error(`No item matching "${event.data.action}" found on ${actor.name}`);
    }

    const candidates = items.map(item => ({
      item,
      activities: Array.from(item.system.activities?.values?.() || item.system.activities || [])
        .filter(activity => activity.type === "heal" && activity.healing?.formula)
    })).filter(candidate => candidate.activities.length > 0);

    if (candidates.length === 1) {
      const [{ item, activities }] = candidates;
      if (activities.length !== 1) {
        throw new Error(`Expected one healing activity on ${item.name}, found ${activities.length}`);
      }
      return { actor, item, activity: activities[0] };
    }

    if (!candidates.length) {
      throw new Error(`No valid healing activity found for "${event.data.action}" on ${actor.name}`);
    }

    // DDB Importer can create both a feat-granted spell and a character spell item.
    // Accept duplicates only when their importer provenance and healing activity
    // are identical, then prefer the concrete DDB item (ddbimporter.id).
    if (candidates.some(candidate => candidate.activities.length !== 1)) {
      throw new Error(`Multiple matching items have ambiguous healing activities for "${event.data.action}" on ${actor.name}`);
    }

    const metadata = candidates.map(({ item, activities }) => ({
      definitionId: item.flags?.ddbimporter?.definitionId,
      importId: item.flags?.ddbimporter?.importId,
      activity: activities[0]
    }));
    const first = metadata[0];
    const sameImporterSpell = first.definitionId != null && first.importId &&
      metadata.every(entry =>
        entry.definitionId === first.definitionId &&
        entry.importId === first.importId &&
        entry.activity.id === first.activity.id &&
        entry.activity.type === first.activity.type &&
        entry.activity.healing?.formula === first.activity.healing?.formula &&
        JSON.stringify(entry.activity.healing) === JSON.stringify(first.activity.healing)
      );

    if (sameImporterSpell) {
      const concreteItems = candidates.filter(({ item }) => item.flags?.ddbimporter?.id != null);
      if (concreteItems.length === 1) {
        return { actor, item: concreteItems[0].item, activity: concreteItems[0].activities[0] };
      }
    }

    throw new Error(`Found ${candidates.length} matching healing items for "${event.data.action}" on ${actor.name}; unable to distinguish them safely`);
  }

  function buildNativeDamageRoll(event, actor, damagePart, source, defaultType = null) {
    const notation = source?.diceNotation;
    const result = source?.result;
    if (!notation || !Array.isArray(notation.set) || !result || !Array.isArray(result.values)) {
      throw new Error("D&D Beyond damage event is missing dice notation or result values");
    }
    const sets = notation.set;
    if (!sets.length || sets.some(s => !/^d\d+$/i.test(String(s.dieType)))) {
      throw new Error("Unsupported damage dice notation");
    }
    const parts = sets.map(s => {
      const count = Number(s.count || s.dice?.length || 0);
      if (!Number.isInteger(count) || count < 1) throw new Error("Invalid damage dice count");
      return `${count}${String(s.dieType).toLowerCase()}`;
    });
    const constant = Number(notation.constant ?? result.constant ?? 0);
    if (!Number.isFinite(constant)) throw new Error("Invalid D&D Beyond damage modifier");
    if (constant !== 0) parts.push(String(constant));
    const formula = parts.join(" + ").replace(/\+ -/g, "-");
    const damageType = Array.from(damagePart.types || [])[0] || defaultType;
    if (!damageType) throw new Error("Foundry activity has no configured damage type for this roll");
    const roll = new CONFIG.Dice.DamageRoll(formula, actor.getRollData(), {
      type: damageType,
      configured: true
    });
    const data = roll.toJSON();
    const diceTerms = data.terms.filter(term => term.faces && term.faces > 0);
    const expectedDice = diceTerms.reduce((sum, term) => sum + Number(term.number || 1), 0);
    if (expectedDice !== result.values.length) {
      throw new Error(`D&D Beyond supplied ${result.values.length} damage dice; Foundry formula expects ${expectedDice}`);
    }
    let offset = 0;
    for (const term of diceTerms) {
      const count = Number(term.number || 1);
      term.results = result.values.slice(offset, offset + count).map(value => ({
        result: Number(value), active: true
      }));
      term.evaluated = true;
      offset += count;
    }
    for (const term of data.terms) term.evaluated = true;
    data.evaluated = true;
    data.total = Number(result.total);
    data.options = { ...data.options, type: damageType, configured: true };
    return CONFIG.Dice.DamageRoll.fromData(data);
  }

  async function postNativeDamage(event) {
    if (!game.user?.isGM) throw new Error("The Foundry session receiving rolls must be a GM");
    const { actor, item, activity, standalone, damageType } = findDamageSource(event);
    const key = item ? `${actor.id}:${item.id}` : null;
    let usageMessage = key ? game.messages.get(latestAttackContexts.get(key)?.usageMessageId) : null;
    if (!standalone && !usageMessage) {
      const usage = await activity.use(
        { consume: false, subsequentActions: false },
        { configure: false }
      );
      usageMessage = usage?.message;
    }
    if (!standalone && !usageMessage) throw new Error("Foundry did not create a native activity usage card");
    const sources = event.data.rolls || [];
    if (!sources.length) throw new Error("D&D Beyond damage event contains no rolls");
    const damageParts = activity?.damage?.parts || [];
    const matchedPartIndexes = activity
      ? matchActivityDamageParts(activity, sources)
      : null;
    if (!standalone && !matchedPartIndexes) {
      throw new Error(`Damage rolls no longer match the selected activity on ${item?.name || actor.name}`);
    }
    const rolls = sources.map((source, index) => {
      const partIndex = matchedPartIndexes?.[index];
      const part = Number.isInteger(partIndex) ? damageParts[partIndex] : { types: [damageType] };
      return buildNativeDamageRoll(event, actor, part, source, damageType);
    });
    const system = usageMessage ? { ...(usageMessage.system?.toObject?.() || usageMessage.system || {}), origin: usageMessage.id } : {};
    const messageData = {
      speaker: ChatMessage.getSpeaker({ actor }),
      flavor: `${item?.name || event.data.action} - Damage Roll`,
      type: "damage",
      system,
      flags: {        [MODULE_ID]: {
          ddbRollId: event.data.rollId,
          source: "ddb-websocket",
          characterId: event.entityId || event.data.context?.entityId || null
        }
      }
    };
    if (event.messageScope === "userId" || event.data.context?.messageScope === "userId") {
      messageData.whisper = ChatMessage.getWhisperRecipients("GM").map(user => user.id);
    }
    const message = await CONFIG.Dice.DamageRoll.toMessage(rolls, messageData, { create: true });
    return { message, usageMessage, actor, item };
  }

  async function postNativeHealing(event) {
    if (!game.user?.isGM) throw new Error("The Foundry session receiving rolls must be a GM");
    const { actor, item, activity } = findHealingSource(event);
    const usage = await activity.use(
      { consume: false, subsequentActions: false },
      { configure: false }
    );
    const usageMessage = usage?.message;
    if (!usageMessage) throw new Error("Foundry did not create a native healing activity usage card");

    const sources = event.data.rolls || [];
    if (!sources.length) throw new Error("D&D Beyond healing event contains no rolls");
    const healingPart = activity.healing;
    const rolls = sources.map(source => buildNativeDamageRoll(event, actor, healingPart, source, "healing"));
    const system = {
      ...(usageMessage.system?.toObject?.() || usageMessage.system || {}),
      origin: usageMessage.id
    };
    const messageData = {
      speaker: ChatMessage.getSpeaker({ actor }),
      flavor: `${item.name} - Healing Roll`,
      type: "healing",
      system,
      flags: {
        [MODULE_ID]: {
          ddbRollId: event.data.rollId,
          source: "ddb-websocket",
          characterId: event.entityId || event.data.context?.entityId || null
        }
      }
    };
    if (event.messageScope === "userId" || event.data.context?.messageScope === "userId") {
      messageData.whisper = ChatMessage.getWhisperRecipients("GM").map(user => user.id);
    }
    const message = await CONFIG.Dice.DamageRoll.toMessage(rolls, messageData, { create: true });
    return { message, usageMessage, actor, item };
  }

  function buildNativeEventRoll(event, actor, RollClass, options = {}) {
    const source = event?.data?.rolls?.[0], notation = source?.diceNotation, result = source?.result;
    if (!notation || !Array.isArray(notation.set) || !notation.set.length || !result || !Array.isArray(result.values)) {
      throw new Error("D&D Beyond event is missing dice notation or individual results");
    }
    const parts = [];
    let expected = 0;
    for (const set of notation.set) {
      const die = String(set?.dieType || "").toLowerCase();
      const count = Number(set?.count || set?.dice?.length || 0);
      if (!/^d\d+$/.test(die) || !Number.isInteger(count) || count < 1) throw new Error("Invalid D&D Beyond dice notation");
      parts.push(`${count}${die}`); expected += count;
    }
    if (expected !== result.values.length) throw new Error("D&D Beyond dice count does not match individual results");
    const constant = Number(notation.constant ?? result.constant ?? 0);
    if (!Number.isFinite(constant)) throw new Error("Invalid D&D Beyond modifier");
    if (constant) parts.push(String(constant));
    const roll = new RollClass(parts.join(" + "), actor.getRollData(), options);
    const data = roll.toJSON();
    let offset = 0;
    for (const term of data.terms) {
      if (term.faces) {
        const count = Number(term.number || 1), faces = Number(term.faces);
        term.results = result.values.slice(offset, offset + count).map(value => {
          const face = Number(value);
          if (!Number.isInteger(face) || face < 1 || face > faces) throw new Error("Invalid individual die result");
          return { result: face, active: true, discarded: false };
        });
        if (term.results.length !== count) throw new Error("Incomplete individual die results");
        offset += count;
      }
      term.evaluated = true;
    }
    if (offset !== result.values.length) throw new Error("Could not map all individual die results");
    data.evaluated = true; data.total = Number(result.total); data.options = { ...data.options, ...options };
    const reconstructed = RollClass.fromData(data);
    if (Number(reconstructed.total) !== Number(result.total)) throw new Error("Reconstructed total does not match D&D Beyond");
    return reconstructed;
  }

  function buildActorDeltas(actor, updates) {
    const flattened = foundry.utils.flattenObject(updates);
    const deltas = [];
    for (const [keyPath, value] of Object.entries(flattened)) {
      const current = foundry.utils.getProperty(actor, keyPath);
      const delta = Number(value) - Number(current);
      if (delta && !Number.isNaN(delta)) deltas.push({ delta, keyPath });
    }
    return deltas.length ? { actor: deltas } : {};
  }

  async function postNativeDeathSave(event) {
    if (!game.user?.isGM) throw new Error("The Foundry session receiving rolls must be a GM");
    const actor = resolveActorForEvent(event), death = actor.system.attributes?.death;
    if (!death) throw new Error(`Actor "${actor.name}" does not support death saves`);
    if (Number(actor.system.attributes.hp.value) > 0 || Number(death.failure || 0) >= 3 || Number(death.success || 0) >= 3) {
      throw new Error(`Death save is not currently available for ${actor.name}`);
    }
    const roll = buildNativeEventRoll(event, actor, CONFIG.Dice.D20Roll, {
      saveType: "death", target: 10, criticalSuccess: 20, criticalFailure: 1, rollType: "save", configured: true
    });
    const natural = Number(event.data.rolls?.[0]?.result?.values?.[0]), updates = {};
    let outcome = null;
    if (roll.total >= 10) {
      const successes = Number(death.success || 0) + 1;
      if (natural === 20) {
        Object.assign(updates, { "system.attributes.death.success": 0, "system.attributes.death.failure": 0, "system.attributes.hp.value": 1 });
        outcome = "revive";
      } else if (successes >= 3) {
        Object.assign(updates, { "system.attributes.death.success": 0, "system.attributes.death.failure": 0 });
        outcome = "stable";
      } else updates["system.attributes.death.success"] = successes;
    } else {
      const failures = Math.min(3, Number(death.failure || 0) + (natural === 1 ? 2 : 1));
      updates["system.attributes.death.failure"] = failures;
      if (failures >= 3) outcome = "death";
    }
    const details = { subject: actor, updates, outcome };
    if (Hooks.call("dnd5e.rollDeathSave", [roll], details) === false ||
        Hooks.call("dnd5e.rollDeathSaveV2", [roll], details) === false) return { actor, roll };
    const deltas = buildActorDeltas(actor, updates);
    const messageData = {
      speaker: ChatMessage.getSpeaker({ actor }), flavor: "Death Saving Throw", type: "save",
      system: { type: "death", deltas, outcome },
      flags: { [MODULE_ID]: { ddbRollId: event.data.rollId, source: "ddb-websocket",
        characterId: event.entityId || event.data.context?.entityId || null } }
    };
    if (event.messageScope === "userId" || event.data.context?.messageScope === "userId") {
      messageData.whisper = ChatMessage.getWhisperRecipients("GM").map(user => user.id);
    }
    const message = await CONFIG.Dice.D20Roll.toMessage([roll], messageData, { create: true });
    if (Object.keys(updates).length) await actor.update(updates);
    Hooks.callAll("dnd5e.postRollDeathSave", [roll], { message, subject: actor });
    return { message, actor, roll };
  }

  async function postNativeHitDice(event) {
    if (!game.user?.isGM) throw new Error("The Foundry session receiving rolls must be a GM");
    const actor = resolveActorForEvent(event), sets = event.data.rolls?.[0]?.diceNotation?.set || [];
    if (!sets.length) throw new Error("Hit Dice event contains no dice");
    const faces = new Set(sets.map(set => Number(String(set.dieType || "").replace(/^d/i, ""))));
    if (faces.size !== 1) throw new Error("Hit Dice roll contains mixed denominations");
    const denomination = `d${[...faces][0]}`;
    const count = sets.reduce((sum, set) => sum + Number(set.count || set.dice?.length || 0), 0);
    if (!Number.isInteger(count) || count < 1) throw new Error("Invalid Hit Dice count");
    let cls = null;
    if (actor.system.isNPC) {
      const hd = actor.system.attributes?.hd;
      if (`d${hd?.denomination}` !== denomination ||
          Math.max(0, Number(hd?.value || 0) - Number(hd?.spent || 0)) < count) {
        throw new Error(`Not enough available ${denomination} Hit Dice on ${actor.name}`);
      }
    } else {
      // In dnd5e 6.x, actor.system.attributes.hd.classes is a Set
      // of full class documents. Hit Dice values are nested under system.hd.
      const classData = Array.from(actor.system.attributes?.hd?.classes || [])
        .filter(entry => entry.system?.hd?.denomination === denomination &&
          Number(entry.system.hd?.value || 0) >= count);
      const candidates = classData
        .filter(entry => entry.type === "class" &&
          entry.system?.hd?.denomination === denomination);
      if (candidates.length !== 1) throw new Error(`Expected one class with ${count} available ${denomination} Hit Dice on ${actor.name}, found ${candidates.length}`);
      cls = candidates[0];
    }
    const roll = buildNativeEventRoll(event, actor, CONFIG.Dice.BasicRoll, { rollType: "hitDie" });
    const updates = { actor: {}, class: {} };
    if (cls) updates.class["system.hd.spent"] = Number(cls.system.hd.spent || 0) + count;
    else updates.actor["system.attributes.hd.spent"] = Number(actor.system.attributes.hd.spent || 0) + count;
    const hp = actor.system.attributes.hp;
    const calculated = actor.calculateDamage([{ type: "healing", value: Number(roll.total) }], { only: "healing", invertHealing: false });
    const max = Number(hp.effectiveMax ?? hp.max);
    const healed = Math.min(Math.max(0, max - Number(hp.value || 0)), calculated ? calculated.amount : Number(roll.total));
    updates.actor["system.attributes.hp.value"] = Number(hp.value || 0) + healed;
    const messageData = {
      speaker: ChatMessage.getSpeaker({ actor }), flavor: "Hit Dice", title: `Hit Dice: ${actor.name}`, type: "hitDie",
      flags: { [MODULE_ID]: { ddbRollId: event.data.rollId, source: "ddb-websocket",
        characterId: event.entityId || event.data.context?.entityId || null } }
    };
    if (event.messageScope === "userId" || event.data.context?.messageScope === "userId") {
      messageData.whisper = ChatMessage.getWhisperRecipients("GM").map(user => user.id);
    }
    const message = await CONFIG.Dice.BasicRoll.toMessage([roll], messageData, { create: true });
    const details = { subject: actor, updates };
    if (Hooks.call("dnd5e.rollHitDie", [roll], details) === false ||
        Hooks.call("dnd5e.rollHitDieV2", [roll], details) === false) return { message, actor, item: cls };
    if (!foundry.utils.isEmpty(updates.actor)) await actor.update(updates.actor);
    if (cls && !foundry.utils.isEmpty(updates.class)) await cls.update(updates.class);
    Hooks.callAll("dnd5e.postRollHitDie", [roll], { subject: actor });
    return { message, actor, item: cls, roll };
  }

  async function postNativeEvent(event) {
    const source = event?.data?.rolls?.[0];
    const type = String(source?.rollType || "").toLowerCase();
    if (type === "to hit") return postNativeAttack(event);
    if (type === "check") return postNativeCheckOrSave(event, "check");
    if (type === "save" && /^death$/i.test(String(event.data.action || "").trim())) return postNativeDeathSave(event);
    if (type === "save") return postNativeCheckOrSave(event, "save");
    if (type === "damage") return postNativeDamage(event);
    if (type === "heal" && /^hit dice$/i.test(String(event.data.action || "").trim())) return postNativeHitDice(event);
    if (type === "heal") return postNativeHealing(event);
    if (type === "roll" && String(event.data.action || "").trim().toLowerCase() === "custom") {
      return postNativeCustomRoll(event);
    }
    if (type === "roll" && /initiative/i.test(String(event.data.action || ""))) {
      return postNativeInitiative(event);
    }
    throw new Error(`Native handling not yet enabled for roll type "${source?.rollType || "unknown"}"`);
  }

  async function postNativeAttack(event) {
    const rollId = event?.data?.rollId;
    if (!game.user?.isGM) throw new Error("The Foundry session receiving rolls must be a GM");
    if (event?.eventType !== "dice/roll/fulfilled" || !rollId) throw new Error("Invalid fulfilled WebSocket roll event");
    const source = event.data.rolls?.[0];
    if (String(source?.rollType || "").toLowerCase() !== "to hit") {
      throw new Error(`Native handling not yet enabled for roll type "${source?.rollType || "unknown"}"`);
    }

    const { actor, item, activity, standalone } = findAttackSource(event);
    let usageMessage = null;
    if (!standalone) {
      const usage = await activity.use({ consume: false, subsequentActions: false }, { configure: false });
      usageMessage = usage?.message;
      if (!usageMessage) throw new Error("Foundry did not create the native activity usage card");
    }
    const roll = buildNativeD20Roll(event, actor, activity, usageMessage);
    const system = {
      ...(usageMessage?.system?.toObject?.() || usageMessage?.system || {}),
      ...(usageMessage ? { origin: usageMessage.id } : {}),
      ability: roll.options.ability
    };
    if (roll.options.ammunition) system.ammunition = roll.options.ammunition;
    if (roll.options.mastery) system.mastery = roll.options.mastery;
    if (roll.options.attackMode) system.mode = roll.options.attackMode;

    const messageData = {
      speaker: ChatMessage.getSpeaker({ actor }),
      flavor: `${item?.name || event.data.action} - Attack Roll`,
      type: "attack",
      system,
      flags: {
        [MODULE_ID]: {
          ddbRollId: rollId,
          source: "ddb-websocket",
          characterId: event.entityId || event.data.context?.entityId || null
        }
      }
    };

    if (event.messageScope === "userId" || event.data.context?.messageScope === "userId") {
      messageData.whisper = ChatMessage.getWhisperRecipients("GM").map(user => user.id);
    }

    const message = await CONFIG.Dice.D20Roll.toMessage([roll], messageData, { create: true });
    if (item) latestAttackContexts.set(`${actor.id}:${item.id}`, { usageMessageId: usageMessage?.id || null, attackMessageId: message.id });
    return { message, usageMessage, actor, item };
  }

  async function postRoll(roll) {
    if (!game.user?.isGM) {
      emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_ACK", { ok: false, reason: "not-gm", id: roll?.id || null, at: Date.now() });
      return;
    }
    if (!roll?.id) {
      emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_ACK", { ok: false, reason: "missing-roll-id", at: Date.now() });
      return;
    }
    if (seen.has(roll.id)) {
      emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_ACK", { ok: true, duplicate: true, id: roll.id, at: Date.now() });
      return;
    }
    if (processing.has(roll.id)) return;
    processing.add(roll.id);
    try {
      const message = await ChatMessage.create({
        speaker: getSpeaker(roll.character),
        content: buildContent(roll),
        flags: {
          [MODULE_ID]: {
            ddbRollId: roll.id,
            source: "ddb-direct-extension",
            raw: roll
          }
        }
      });
      remember(roll.id);
      emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_ACK", { ok: true, id: roll.id, messageId: message?.id || null, at: Date.now() });    } finally {
      processing.delete(roll.id);
    }
  }

  async function handleWebSocketRoll(event) {
    const id = event?.data?.rollId || null;
    try {
      if (!id) throw new Error("WebSocket event is missing rollId");
      if (processing.has(id)) return;

      const existing = findExistingMessage(id);
      if (existing) {
        remember(id);
        processing.delete(id);
        emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_ACK", {
          ok: true, id, duplicate: true, messageId: existing.id, native: true, at: Date.now()
        });
        return;
      }
      if (seen.has(id)) {
        emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_ACK", { ok: true, duplicate: true, id, at: Date.now() });
        return;
      }
      processing.add(id);

      const source = event?.data?.rolls?.[0];
      const isCustomDiceRoll =
        String(source?.rollType || "").toLowerCase() === "roll" &&
        String(event?.data?.action || "").trim().toLowerCase() === "custom";

      if (isCustomDiceRoll) {
        if (!isFallbackEligibleEvent(event)) {
          throw new Error("Standalone custom dice roll has incomplete or invalid dice results");
        }
        log("Received standalone D&D Beyond custom dice roll", {
          id,
          dice: source.diceNotation.set.map(set => ({
            count: Number(set.count || set.dice?.length || 0),
            dieType: String(set.dieType || "")
          })),
          total: source.result.total
        });
        const result = await postNativeCustomRoll(event);
        if (!result?.message?.id) throw new Error("Native custom roll processing returned without creating a chat message");
        processing.delete(id);
        remember(id);
        emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_ACK", {
          ok: true, id, messageId: result.message.id, native: true, custom: true, at: Date.now()
        });
        log("Posted native standalone custom dice roll to Foundry chat", {
          id, messageId: result.message.id, formula: result.roll.formula, total: result.roll.total
        });
        return;
      }

      const result = await postNativeEvent(event);
      if (!result?.message?.id) throw new Error("Native roll processing returned without creating a chat message");
      processing.delete(id);
      remember(id);

      emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_ACK", {
        ok: true, id, messageId: result.message.id,
        usageMessageId: result.usageMessage?.id || null,
        native: true, at: Date.now()
      });
      log("Posted native D&D5e roll", {
        character: result.actor?.name || event.data.context?.name || "Unknown",
        item: result.item?.name || event.data.action || null,
        total: event.data.rolls?.[0]?.result?.total, messageId: result.message.id
      });
    } catch (error) {
      const reason = String(error?.message || error);
      console.error(`${MODULE_ID} | Native WebSocket roll failed`, {
        id,
        rollType: event?.data?.rolls?.[0]?.rollType || null,
        action: event?.data?.action || null,
        reason,
        stack: error?.stack || null
      });

      // Initiative can create its roll card successfully and then fail while
      // updating the tracker. Do not add a second card when the roll already exists.
      const existing = id ? findExistingMessage(id) : null;
      if (existing) {
        remember(id);
        if (id) processing.delete(id);
        emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_ACK", {
          ok: true, id, messageId: existing.id, native: true,
          partialNative: true, reason, at: Date.now()
        });
        return;
      }

      if (isFallbackEligibleEvent(event)) {
        try {
          const fallback = await postFallbackCard(event, reason);
          remember(id);
          processing.delete(id);
          emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_ACK", {
            ok: true, id, messageId: fallback.id, fallback: true, reason, at: Date.now()
          });
          log("Posted fallback D&D Beyond roll", { id, messageId: fallback.id, reason });
          return;
        } catch (fallbackError) {
          console.error(`${MODULE_ID} | Fallback WebSocket card failed`, fallbackError);
          if (id) processing.delete(id);
          if (id) seen.delete(id);
          emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_ACK", {
            ok: false, id, reason,
            fallbackError: String(fallbackError?.message || fallbackError),
            native: true, at: Date.now()
          });
          return;
        }
      }

      if (id) processing.delete(id);
      emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_ACK", {
        ok: false, id, reason, native: true, at: Date.now()
      });
    }
  }

  Hooks.once("ready", () => {
    document.addEventListener("DDB_DIRECT_ROLL_BRIDGE_PING", () => {
      emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_MODULE_READY", {
        ok: true, moduleId: MODULE_ID, version: MODULE_VERSION,
        user: game.user?.name, isGM: !!game.user?.isGM, world: game.world?.id, at: Date.now()
      });
    });

    document.addEventListener("DDB_DIRECT_ROLL_BRIDGE_ROLL", event => {
      const roll = parseEventDetail(event.detail);
      if (!roll) {
        emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_ACK", { ok: false, reason: "bad-event-detail", at: Date.now() });
        return;
      }
      postRoll(roll).catch(err => {
        console.error(`${MODULE_ID} | Failed to post DDB roll`, { id: roll?.id || null, title: roll?.title || null, reason: String(err?.message || err) });
        emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_ACK", { ok: false, reason: String(err?.message || err), id: roll?.id || null, at: Date.now() });
      });
    });

    document.addEventListener("DDB_DIRECT_ROLL_BRIDGE_WS_STATUS_QUERY", event => {
      const query = parseEventDetail(event.detail) || {};
      const id = String(query.id || "");
      if (!id) return;
      const existing = findExistingMessage(id);
      const status = existing ? "exists" : processing.has(id) ? "pending" : "unknown";
      emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_WS_STATUS_RESULT", {
        id, requestId: query.requestId || null, status,
        messageId: existing?.id || null, at: Date.now()
      });
    });

    document.addEventListener("DDB_DIRECT_ROLL_BRIDGE_WS_ROLL", event => {
      const payload = parseEventDetail(event.detail);
      if (!payload) {
        emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_ACK", { ok: false, reason: "bad-ws-event-detail", at: Date.now() });
        return;
      }
      handleWebSocketRoll(payload).catch(error => {
        console.error(`${MODULE_ID} | Unhandled WebSocket receiver error`, error);
        emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_ACK", {
          ok: false, id: payload?.data?.rollId || null,
          reason: String(error?.message || error), native: true, at: Date.now()
        });
      });
    });

    emitExtensionEvent("DDB_DIRECT_ROLL_BRIDGE_MODULE_READY", {
      ok: true, moduleId: MODULE_ID, version: MODULE_VERSION,
      user: game.user?.name, isGM: !!game.user?.isGM, world: game.world?.id, at: Date.now()
    });
    log("Ready. Waiting for D&D Beyond WebSocket rolls and legacy DOM fallback.");
  });
})();