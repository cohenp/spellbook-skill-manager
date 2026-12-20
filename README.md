# Spellbook Skill Manager

Spellbook is a local-first desktop app for managing AI agent capabilities. The first Windows development preview focuses on deploying a standalone skill to one Codex project.

## First workflow

1. Import a local skill folder containing `SKILL.md`. Spellbook keeps its own library copy, including supporting files, outside Codex discovery.
2. Add a project folder and assign the skill. Assignment saves the desired setup.
3. Review the destination and files, then apply. Spellbook copies the package to the project's `.agents/skills` folder and asks Codex to verify the exact deployed copy.
4. Undo deployment to reverse that copy operation. The saved assignment and library copy are preserved. Unassign removes the desired assignment. Disable globally stops making a global skill available. Uninstall removes the library copy. The latter two actions are outside this preview.

Spellbook checks its deployment record, ownership marker, and package contents before undoing. Existing external files and externally edited copies are left in place.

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

**Checkpoint.** The build and eight test results passed, including a check against installed Codex. Codex listed the skill in Project A, never listed it in Project B, and stopped listing it after undo. The tests also covered SQLite persistence and preservation of external files. Packaging could not download the Electron runtime from GitHub in the current environment. The separate packaged acceptance test covers the desktop UI and remains pending.

Plugin inspection and verified enable/disable controls are V1 objectives after this slice.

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
