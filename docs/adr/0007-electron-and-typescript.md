# Use Electron and TypeScript for V1

Spellbook will use Electron and TypeScript for its Windows-first desktop app. This lets us use one language for the interface, local application logic, and Codex integration while we prove project deployment and undo. We accept a larger installer in exchange for fewer languages and build tools during V1.

Tauri remains a reasonable alternative if installer size becomes a real constraint. WinUI remains an option if native Windows UI becomes a stronger priority. The first packaged test must verify that Spellbook can find Codex and complete the project workflow as a normal Windows user. [Electron process model](https://www.electronjs.org/docs/latest/tutorial/process-model)
