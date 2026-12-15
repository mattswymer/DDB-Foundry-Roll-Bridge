# Contributing

Thanks for helping improve DDB Direct Roll Bridge.

## Before opening an issue

- Search existing issues for the same problem.
- Include the Foundry VTT version, dnd5e version, browser, and module version.
- Describe the roll type and the expected versus actual result.
- Include relevant console diagnostics only after removing personal or private game information.

**Never include** D&D Beyond passwords, CobaltSession cookies, relay admin keys, access tokens, or other credentials. Do not attach unredacted session or account data.

## Before opening a pull request

1. Keep changes focused and explain the user-visible behavior they affect.
2. Avoid unrelated refactors in the roll receiver and delivery pipeline.
3. Run the automated tests:

   ~~~bash
   node --test tests/*.test.js
   ~~~

4. Check JavaScript syntax:

   ~~~bash
   find chrome-extension foundry-module -name '*.js' -print0 | xargs -0 -n1 node --check
   ~~~

5. Update the changelog for user-visible changes.
6. Describe manual Foundry/D&D Beyond testing, including versions and roll types tested.

## Compatibility and testing notes

The module targets Foundry VTT 12+ and is verified against Foundry VTT 14. Changes involving D&D 5e activities, chat messages, actor resources, or damage application should be tested against the relevant dnd5e version. D&D Beyond event formats can change independently of this project.

Pull requests that change the Foundry module generate a temporary test ZIP artifact. It is for review and testing only; releases are built from version tags.

## Scope

This project mirrors completed roll results. It does not aim to synchronize character sheets or provide Midi-QOL integration. Please discuss substantial architectural changes before investing in them.
