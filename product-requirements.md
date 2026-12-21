# AI Capability Manager V1

## Product

A local-first desktop app for discovering, organizing, creating, editing, and managing AI agent capabilities. V1 targets Codex on Windows. Future clients may have different controls and support different capabilities.

## Agreed scope

| Area | V1 scope |
| --- | --- |
| Home | Inventory and actual Codex usage as a V1 goal, subject to feasibility. Distinguish observed skill use from installation, assignment, and deployment activity. |
| Skill library | Search, categories, tags, ratings, favorites, source information, and installation status. |
| Skill details | Documentation, file inspection, dependencies, and deployment management. |
| Skills and projects | Global and project-specific activation and deactivation. Projects can have direct assignments, loadout assignments, and inherited global capabilities. The exact behavior of activation remains open. |
| Import and authoring | Discover and install skills from GitHub, local folders, archives, and existing registries. Create, edit, and validate skills manually. |
| Plugins | Inspect installed plugins and bundled skills. Preserve verified enable and disable controls as V1 objectives, with unsupported operations handed off to Codex. Let users include plugins in a project or loadout. Codex owns installation and sign-in. Plugin work follows the first skill deployment slice. |
| Loadouts and templates | Reusable combinations of skills and plugins. Customizable templates can include optional capability slots. |
| Stretch | MCP server management, subject to feasibility. |

Prefer deterministic behavior, existing standards and installers, and native Codex controls. Minimize passive context and unnecessary activation. Preserve security, user control, and reversibility.

## Agreed deployment behavior

**Review and apply.** For a direct skill deployment, choosing a project and confirming once creates the assignment and deploys the copy together. Loadout planning may still preview the intended setup before applying a batch of changes.

The preview shows the affected scope, the proposed changes, and any known restart or new-conversation requirement. After applying, report which changes could be verified and which items still need native setup. Applying a loadout does not run it or inject instructions into an open conversation. See the [decision record](docs/adr/0001-review-and-apply.md).

**Changes made outside the app.** If Codex differs from the saved assignment, show both states and flag the difference. Leave both in place until the user chooses to keep the difference, update the saved assignment, or review and reapply it. See the [decision record](docs/adr/0002-preserve-external-changes.md).

**Copy on import.** Importing a skill creates an editable local copy and records its source. Editing that copy leaves the original source and existing Codex deployments alone. Deployment is a separate Review and apply action. Linked folders are deferred beyond V1. See the [decision record](docs/adr/0003-copy-skills-on-import.md).

**Library only by default.** Downloads and imports go into Spellbook's library outside Codex discovery locations. Adding a skill to a loadout leaves Codex unchanged. Confirming a project deployment makes the skill available in that project. Global availability requires an explicit global deployment.

**Review before replace.** When re-import detects a newer revision of the same source skill, show the differences and keep the current library copy unless the user explicitly replaces it. Replacement updates the library copy only. Any Codex deployment update requires Review and apply. See the [decision record](docs/adr/0004-review-before-replace.md).

**Global skill inheritance.** A globally enabled skill is inherited by every project. V1 offers no per-project exclusions. To make a skill available only in selected projects, use project assignments and Review and apply. Project exceptions are a potential future change. See the [decision record](docs/adr/0005-global-skill-inheritance.md).

**Overlapping assignments.** Show the same skill once in a project's intended setup and show every assignment that includes it. Removing one assignment keeps the skill assigned while any other direct, loadout, or inherited global assignment still includes it. Removing the last assignment can propose a deployment change for Review and apply.

**Loadout edits.** Existing project assignments follow the reusable loadout. Show which projects would gain or lose each capability and which already receive it through another assignment. Saving the edit updates intended setups. Users choose which projects to change in Codex through Review and apply.

**Partial apply (provisional).** Let users apply ready changes as a group. Show blocked items and their setup steps in the same review. Leave blocked items and any changes that depend on them pending.

**Batch review.** Show ready changes selected by default in one review across the affected projects. Users can deselect projects. One Apply action covers the selected changes. Spellbook adds no separate confirmation per skill or project. Any approval required by Codex remains in effect.

**Remove a deployment, disable globally, and uninstall.** A direct skill has one project control to add it and one to remove it. Remove withdraws Spellbook's project copy and retains the library entry. The global switch withdraws the global copy from every project. Uninstall removes the library entry and its loadout memberships after its deployments have been removed. Spellbook may remove or replace only a deployment it can prove it owns, using its stored deployment record and a matching ownership marker. An unknown or changed copy stops the operation and surfaces the conflict.

**Open chats.** Removing a deployed copy withdraws it from fresh project discovery. In the hands-on test, a chat that had already used the skill still followed its format after removal. An open chat's prior context is outside deployment control.

## Capability handoff

The next workflow centers on a **read-only Plugins page** and **mixed loadouts**. A loadout holds standalone skill IDs and Codex plugin IDs. Saving it changes Spellbook's library only. Show missing and disabled plugins in saved loadouts so users know what to check in Codex.

Skill categories come from a preset list. Tags are user-defined. Keep existing categories available on records that already use them. Under **Use in Codex**, show the native skill mention and all declared package commands when they can be identified. Package command files are documentation until a client-specific invocation has been verified.

Project handoff should open Codex and make the project path easy to copy on Windows. Confirm direct project navigation before promising it. The separate installed-skill inventory and bulk import can follow. Start with known Codex skill roots and user-selected folders, preview duplicates, and import library copies. Keep finding a skill separate from deploying it.

For tasks started through Spellbook, skills and plugins share the same handoff: the user selects the capabilities and Spellbook prepares a prompt requesting them. Ordinary Codex conversations retain their current behavior. Installation, enablement, permissions, and sign-in for plugins are native prerequisites. Verify how to carry native mentions into the Windows desktop client. [Codex plugins](https://learn.chatgpt.com/docs/plugins)

An already-deployed skill could also be named in a task prompt. A library-only skill stays outside Codex until the user explicitly deploys it.

## Agreed usage policy

Track observed skill use only after the user opts in. Collect and store the data locally, starting when tracking is enabled. Do not scan older chats to backfill usage. Show collection coverage and leave unobserved usage unknown. Discard unrelated records before storage. [Decision record](docs/adr/0006-opt-in-local-usage.md)

## Revisit after hands-on testing

- **Partial apply and approval fatigue.** Watch how many decisions and interruptions it takes to deploy or update a loadout. Revisit partial apply if people frequently have to make the same choice or if partially configured projects are hard to understand. Prefer sensible defaults and one clear summary over repeated item-by-item decisions.

## Technical evidence and open questions

- **Confirmed.** Prior Windows CLI probes distinguished the native skill listing from what Codex advertises to the model. A listed skill can be absent from the automatic catalogue. See the [architecture memo](codex-capability-decision.md).
- **Confirmed for an isolated CLI fixture.** The Windows-bundled CLI reported version 0.179.0-alpha.5.1. With a temporary Codex home and a loopback OpenTelemetry collector, it exported a skill-invocation event containing the fixture name after explicit selection. A separate capture verified that the fixture's instructions entered the model request. The request went to a local test endpoint without inference. No existing settings or chats were used. [Skill invocation event documentation](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/otel/README.md#skill-invocation-logs)
- **Confirmed protocol shape.** The installed CLI's app-server schema exposes token usage by thread and turn, including cached input. This is a separate measure from skill invocations. It does not assign tokens or credits to individual skills. [Codex app-server notifications](https://learn.chatgpt.com/docs/app-server)
- **Usage feasibility to verify.** Test ordinary Windows desktop threads, automatic selection, and archived skills opened by path. Check how repeated events and same-name copies should count. The log exporter can carry events besides skill invocations. Verify what reaches the collector and discard unrelated data before storage. [Codex OpenTelemetry event configuration](https://learn.chatgpt.com/docs/config-file/config-advanced#what-gets-emitted)
- **Needs verification.** Verify which global and project operations are supported on the target Codex client, including bundled skills and whether changes require a new conversation. Define what deployment, deactivation, and reversibility mean for each operation.
- **Future possibility.** Session-specific controls may be possible through native interfaces. They are a separate decision from persistent configuration.
