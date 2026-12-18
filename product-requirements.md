# AI Capability Manager V1

## Product

A local-first desktop app for discovering, organizing, creating, editing, and managing AI agent capabilities. V1 targets Codex on Windows. Future clients may have different controls and support different capabilities.

## Agreed scope

| Area | V1 scope |
| --- | --- |
| Home | Inventory and basic usage statistics. The data source and meaning of usage remain open. |
| Skill library | Search, categories, tags, ratings, favorites, source information, and installation status. |
| Skill details | Documentation, file inspection, dependencies, and deployment management. |
| Skills and projects | Global and project-specific activation and deactivation. Projects can have direct assignments, loadout assignments, and inherited global capabilities. The exact behavior of activation remains open. |
| Import and authoring | Discover and install skills from GitHub, local folders, archives, and existing registries. Create, edit, and validate skills manually. |
| Plugins | Inspect installed plugins, bundled skills, and supported controls. Use the native Codex marketplace. |
| Loadouts and templates | Reusable combinations of skills and plugins. Customizable templates can include optional capability slots. |
| Stretch | MCP server management, subject to feasibility. |

Prefer deterministic behavior, existing standards and installers, and native Codex controls. Minimize passive context and unnecessary activation. Preserve security, user control, and reversibility.

## Agreed deployment behavior

**Review and apply.** Saving an assignment records the intended setup. Applying it changes supported persistent Codex settings or skill deployments only after the user reviews and approves the proposed changes.

The preview shows the affected scope, the proposed changes, and any known restart or new-conversation requirement. After applying, report which changes could be verified and which items still need native setup. Applying a loadout does not run it or inject instructions into an open conversation. See the [decision record](docs/adr/0001-review-and-apply.md).

**Changes made outside the app.** If Codex differs from the saved assignment, show both states and flag the difference. Leave both in place until the user chooses to keep the difference, update the saved assignment, or review and reapply it. See the [decision record](docs/adr/0002-preserve-external-changes.md).

## Decision in progress

When a user imports a skill, where should the editable copy live? This affects whether the library can work offline, what happens when the original moves or changes, and whether edits can affect skills already available in Codex.

## Technical evidence and open questions

- **Confirmed.** Prior Windows CLI probes distinguished the native skill listing from what Codex advertises to the model. A listed skill can be absent from the automatic catalogue. See the [architecture memo](codex-capability-decision.md).
- **Needs verification.** Verify which global and project operations are supported on the target Codex client, including bundled skills and whether changes require a new conversation. Define what deployment, deactivation, and reversibility mean for each operation.
- **Future possibility.** Session-specific controls may be possible through native interfaces. They are a separate decision from persistent configuration.
