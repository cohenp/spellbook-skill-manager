# Spellbook Skill Manager

Spellbook is a local-first desktop app for managing AI agent capabilities. The Windows preview supports a standalone skill library and project or global deployment.

## First workflow

1. Import a local skill folder containing `SKILL.md`. Spellbook keeps its own library copy, including supporting files, outside Codex discovery.
2. Open the skill card to view its files, edit the library copy, organize it with tags or a rating, or add it to a loadout.
3. Choose a project, click **Deploy to project**, and confirm the destination. Spellbook copies the package to that project's `.agents/skills` folder and asks Codex to verify the exact copy. The global switch uses the Codex home skill directory and applies to every project.
4. Click **Remove** on the skill or project page to withdraw a project deployment. Switch global off to withdraw the global copy. The library entry stays available for redeployment. **Uninstall skill** removes the library entry after its deployments have been removed.

Spellbook checks its deployment record, ownership marker, and package contents before removing a deployed copy. Existing external files and externally edited copies stay in place.

You can turn global on while the skill is deployed to projects. The single confirmation lists those projects. Spellbook keeps their copies until Codex verifies the global copy, then removes the copies it owns to avoid duplicate entries. Turning global off later removes global availability and does not recreate the former project deployments.

## Run and verify

From PowerShell on Windows with Node.js 24 and Codex installed:

```powershell
npm ci
npx install-electron
npm start
$env:SPELLBOOK_TEST_NATIVE = '1'
npm test
npm run package:win
npm run test:packaged
```

The build uses Electron, React, TypeScript, Vite, and SQLite. The unpacked Windows package is written to `release/Spellbook-win32-x64`. Keep the executable with its companion files.

To try it from Windows File Explorer, double-click `release/Open Spellbook.cmd`. In Spellbook, click **Set up demo** to select a sample skill and a test project. Click **Deploy to project**, confirm once, then try **Remove**. The demo lives in Spellbook’s local data folder.

**Acceptance.** The tests cover project isolation, global discovery in two projects, restart persistence, and preservation of external files. The packaged test supplies temporary paths to the folder picker and uses a separate Codex home.

The Windows package is unsigned. The latest build passed the packaged acceptance test on the test machine. If Windows blocks the package, you can test the built UI separately with a disposable Codex home. Set `SPELLBOOK_TEST_CHROME` to the local Chrome executable and run `npm run test:packaged` after building.

**Discover** scans known Codex and agent skill folders, or any folder you choose, so you can preview `SKILL.md` and bulk-import library copies. The marketplace tab searches skills.sh or a GitHub `owner/repo` and imports into the library only.

**Plugins** lists installed Codex plugins and can enable or disable them through Codex, then reads the inventory back. Open a card to see its description, version, bundled skills, and loadouts. Open a bundled skill to read its `SKILL.md`, or request the connector tool catalogue when available. **MCP servers** lists Codex config servers and plugin-declared servers, shows env key names only, and can add, enable, disable, remove, or inspect tools for config servers.

**Loadouts** can save standalone skills and plugin references together. A saved plugin stays in its loadout if it is later removed from Codex. **Deploy loadout** reviews the project, copies ready skills, assigns plugins, and can enable disabled plugins. **Use in Codex** opens the project in Codex Desktop when available and copies the handoff prompt. Opt-in usage tracking remains separate V1 work.

## Project docs

- [V1 product requirements](product-requirements.md)
- [Working architecture and technical findings](codex-capability-decision.md)
- [Phase 2 technical feasibility plan](docs/technical-feasibility-plan.md)
- [Verified capabilities and limitations](docs/verified-capabilities-and-limitations.md)
- [Glossary](GLOSSARY.md)
- [Decision 0001 · Review and apply persistent changes](docs/adr/0001-review-and-apply.md)
- [Decision 0002 · Preserve external Codex changes](docs/adr/0002-preserve-external-changes.md)
- [Decision 0003 · Copy skills on import](docs/adr/0003-copy-skills-on-import.md)
- [Decision 0004 · Review before replacing a skill](docs/adr/0004-review-before-replace.md)
- [Decision 0005 · Global skill inheritance](docs/adr/0005-global-skill-inheritance.md)
- [Decision 0006 · Opt-in local usage tracking](docs/adr/0006-opt-in-local-usage.md)
- [Decision 0007 · Electron and TypeScript for V1](docs/adr/0007-electron-and-typescript.md)
- [Decision 0008 · Keep the UI separate from local changes](docs/adr/0008-desktop-process-boundary.md)

The requirements track confirmed scope, decisions, and feasibility questions.
