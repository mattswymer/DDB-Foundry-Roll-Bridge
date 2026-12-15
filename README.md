# DDB Direct Roll Bridge

**Mirror D&D Beyond rolls in native Foundry VTT chat.**

[![Latest release](https://img.shields.io/github/v/release/mattswymer/DDB-Foundry-Roll-Bridge?label=release)](https://github.com/mattswymer/DDB-Foundry-Roll-Bridge/releases)
[![CI](https://github.com/mattswymer/DDB-Foundry-Roll-Bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/mattswymer/DDB-Foundry-Roll-Bridge/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/mattswymer/DDB-Foundry-Roll-Bridge)](LICENSE)
[![Open issues](https://img.shields.io/github/issues/mattswymer/DDB-Foundry-Roll-Bridge)](https://github.com/mattswymer/DDB-Foundry-Roll-Bridge/issues)

Roll on D&D Beyond and have the result appear as a native D&D 5e chat message in Foundry VTT. The Foundry module connects directly to the D&D Beyond Cloud Relay; a Chrome/Edge extension is available as an optional alternate capture path.

**Current release:** [v1.1.4](https://github.com/mattswymer/DDB-Foundry-Roll-Bridge/releases/tag/v1.1.4)  
**Foundry compatibility:** 12+ (verified on 14)  
**Game system:** D&D 5e (dnd5e)

## Contents

- [What it does](#what-it-does)
- [Requirements](#requirements)
- [Install the Foundry module](#install-the-foundry-module)
- [Connect through the Cloud Relay](#connect-through-the-cloud-relay)
- [Use the browser extension instead](#use-the-browser-extension-instead)
- [Behavior and limitations](#behavior-and-limitations)
- [Security and privacy](#security-and-privacy)
- [Troubleshooting](#troubleshooting)
- [Development and tests](#development-and-tests)
- [Project links](#project-links)

## What it does

- Mirrors supported attacks, ability checks, saving throws, initiative, damage, healing, death saves, and Hit Dice rolls as native Foundry chat messages.
- Uses D&D Beyond's actual die results, including advantage and disadvantage.
- Associates saving throws with a matching Foundry save request when the actor and ability can be identified unambiguously.
- Selects the appropriate activity for items with multiple damage activities and handles supported legacy spell rolls.
- Handles Blade of Disaster rolls and duplicate Divine Smite imports.
- Applies death-save counters and outcomes to the actor.
- Spends the correct class Hit Dice and automatically applies Hit Dice healing.
- Reconstructs standalone custom dice rolls, including d100 and mixed dice, as native Foundry Roll messages.
- Routes rolls to an eligible Foundry GM tab and coordinates delivery paths to prevent duplicate chat messages.
- Reconnects to an active Cloud Relay session after a Foundry reload.

The module mirrors roll results; it is not a character-sync tool and does not integrate with Midi-QOL.

## Requirements

- Foundry VTT 12 or later.
- The D&D 5e game system (dnd5e).
- A supported modern browser.
- A Foundry world open in a GM session.
- A D&D Beyond campaign/game log containing the rolls to mirror.
- A running, compatible DDB Cloud Relay session when using the direct connection.

## Install the Foundry module

1. In Foundry, open **Add-on Modules → Install Module**.
2. Paste the stable manifest URL:

   ~~~text
   https://github.com/mattswymer/DDB-Foundry-Roll-Bridge/releases/latest/download/module.json
   ~~~

3. Install **DDB Direct Roll Bridge**.
4. Enable it in the world's **Manage Modules** settings.
5. Launch the world as a GM.

The same manifest URL can be used with The Forge's module installation workflow.

## Connect through the Cloud Relay

This is the recommended path and does not require the browser extension.

1. Install and enable the Foundry module.
2. Open the module's **D&D Beyond Cloud Relay** settings.
3. Enter the admin key for your Cloud Relay and configure a campaign profile with the D&D Beyond Game ID.
4. Start a relay session using the CobaltSession cookie value.
5. Confirm the relay connects to D&D Beyond, then make a test roll.

The Cloud Relay is a separate service that must be deployed and operated by you or your administrator. See the [DDB Cloud Relay repository](https://github.com/mattswymer/DDB-Cloud-Relay) for deployment and operational instructions.

## Use the browser extension instead

The extension is an alternate capture and forwarding path. It does not require the Cloud Relay or a CobaltSession cookie.

1. Open chrome://extensions in Chrome or edge://extensions in Edge.
2. Enable **Developer mode**.
3. Select **Load unpacked**.
4. Choose this repository's chrome-extension/ directory.
5. Open Foundry as GM and the D&D Beyond campaign/game log.
6. Make a test roll and confirm one matching message appears in Foundry chat.

The extension's default Foundry host permissions cover The Forge and localhost/127.0.0.1. A custom self-hosted Foundry domain requires adding the appropriate host permission to the extension manifest before loading the extension.

## Behavior and limitations

| Roll or feature | Behavior |
|---|---|
| Attacks, checks, saves, initiative | Reconstructed as native D&D 5e chat messages when the roll can be mapped |
| Damage and healing | Native item/activity-based rolls; ordinary damage application remains the normal Foundry workflow |
| Death saves | Native death-save card; success/failure counters and natural 1/20 outcomes update the actor |
| Hit Dice | Native Hit Die card; the correct class resource is spent and healing is applied automatically |
| Custom dice | Native Foundry Roll message using the supplied individual die results |
| Unsupported or ambiguous actions | May be shown as a generic result or left unmatched rather than guessed |

The module does not automatically apply ordinary attack damage to targets. Use Foundry's normal damage workflow.

The module and Cloud Relay communicate using [protocol version 1](docs/relay-protocol.md). Deploy compatible module and relay versions together. D&D Beyond may change its game-log interface or event format; validate the roll types and browser/tab arrangement used by your table before relying on an update during a live session.

## Security and privacy

**Treat the CobaltSession cookie like a password.** It grants access to your D&D Beyond session. Never include it in an issue, chat, screenshot, commit, or source file.

- The Foundry module stores the relay admin key and cookie in local Foundry client settings. These values are not encrypted by the module.
- The Cloud Relay holds the active cookie in server memory while a session is running and exchanges it for short-lived tokens.
- Anyone with control of the relay and its admin key may be able to use an active session. Use a private relay deployment and stop sessions when finished.
- The optional browser extension observes completed D&D Beyond roll events and forwards supported roll data. It does not collect D&D Beyond passwords.
- Review chrome-extension/manifest.json for the extension's host permissions.

For vulnerability reports, use [GitHub's private security advisory form](https://github.com/mattswymer/DDB-Foundry-Roll-Bridge/security/advisories/new). Do not report security-sensitive details in a public issue.

## Troubleshooting

### Rolls do not appear

- Confirm the D&D Beyond game log is open and displaying the roll.
- Confirm the Foundry world is open, the module is enabled, and the active user is a GM.
- When using the direct path, check the module's Cloud Relay connection status.
- Confirm the campaign Game ID and relay configuration.
- When using the extension, check its popup and reload it after extension updates.

### A roll appears twice or is missing

- Start with one D&D Beyond game-log tab and one Foundry GM tab.
- Note the roll type, whether rolls were made rapidly, and whether multiple GM tabs were open.
- Check the Foundry console and, when applicable, the extension diagnostics.
- Report reproducible cases with relevant non-sensitive diagnostics. Remove names, private game data, cookies, passwords, and session tokens.

### D&D Beyond login expired

Update the saved CobaltSession cookie in the Cloud Relay settings and start a new session. Never share the cookie.

## Development and tests

The repository contains the Foundry module, optional browser extension, relay protocol documentation, and automated tests.

Run the automated tests locally with Node.js:

~~~bash
node --test tests/*.test.js
~~~

Check JavaScript syntax:

~~~bash
find chrome-extension foundry-module -name '*.js' -print0 | xargs -0 -n1 node --check
~~~

GitHub Actions runs syntax checks, manifest validation, and the test suite on relevant pushes and pull requests. Pull requests that change the Foundry module also produce a temporary test ZIP artifact; it is not a release package.

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. See [CHANGELOG.md](CHANGELOG.md) for release history.

## Project links

- [Latest release and downloads](https://github.com/mattswymer/DDB-Foundry-Roll-Bridge/releases/latest)
- [All releases](https://github.com/mattswymer/DDB-Foundry-Roll-Bridge/releases)
- [Issue tracker](https://github.com/mattswymer/DDB-Foundry-Roll-Bridge/issues)
- [Changelog](CHANGELOG.md)
- [Contribution guide](CONTRIBUTING.md)
- [Relay protocol](docs/relay-protocol.md)
- [DDB Cloud Relay](https://github.com/mattswymer/DDB-Cloud-Relay)

## License

This project is licensed under the [MIT License](LICENSE).
