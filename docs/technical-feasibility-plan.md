# Phase 2 technical feasibility plan

Goal: learn which Codex actions Spellbook can implement using supported interfaces on Windows. The result is a written capability and limitation report.

## Approach

Use read-only inventory against the current installation. Run every mutation against a disposable Codex home and scratch projects with inert skills. Compare the native inventory, the model-facing catalogue, and the underlying files when they answer different questions. Record the CLI version and run a negative control for claims about isolation or filtering. Use synthetic local endpoints for runtime checks. The probes do not authenticate to providers or read old conversations.

Two approaches were considered. A live desktop trial would prove the interaction in the target client but could touch existing configuration. Disposable CLI and app-server fixtures establish the fundamentals first. Keep desktop-only differences explicitly unverified.

| Probe | Steps and evidence |
| --- | --- |
| Inventory | Count live configuration and file categories without printing contents or modifying them. Compare with a native listing for fixtures. Distinguish configured, cached, enabled, and discoverable. |
| Central library and Windows links | Keep an inert skill outside discovery roots. Link or copy it into one project. Check visibility, target edits, reference files, and removal. Try a Windows junction and a directory symlink independently. |
| Global and project scope | Compare sibling projects. Toggle a global fixture by exact path in scratch user configuration. Test a project-only copy and a project override against a globally enabled copy. |
| Plugin boundaries | Install a dummy bundle only in the disposable home through a local marketplace. Disable one bundled skill and verify its sibling and the plugin remain enabled. Check any registered MCP server separately. |
| MCP | Begin with unrelated settings and comments in a scratch config. Add, list, and remove a loopback server. Compare the saved config, detect collateral changes, and verify whether a disposable server becomes callable without contacting an external service. |
| Usage | Reuse the earlier explicit-invocation probe as evidence. Test one additional observed path if practical. Use only generated events. Leave existing conversations out of the experiment. |
| Discovery and import | Inspect the native installer and discovery sources. Test local materialization and validation against a controlled package. Record where a native installer writes and whether it serves an archive-first workflow. |
| Editing and refresh | Change a dummy skill's metadata or body and re-read it in a new native observation. Test refresh in a surviving app-server when practical. Include a malformed edit as a negative control. |
| Verification | Cross-check each finding against its observation. Report blocked cases and limits. Leave product code, real settings, and live chat state alone. |
