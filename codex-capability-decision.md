# Codex capability architecture

December 17, 2026

## Working decision

Use a small native automatic core and a human-facing dashboard for a broader capability registry. Permit implicit selection for frequently used skills with distinct triggers. Keep overlapping native workflows explicit-only where the packaging supports it, and keep rare skills outside discovery roots. Browse and compare skills, plugins, MCP servers and tools, CLI tools, subagents, hooks, and collections. The dashboard shows blockers and native setup steps, and generates prompts for ready capabilities. Codex owns invocation, permissions, and session state.

## Day-to-day use

- **Ordinary work.** Keep durable project rules in the relevant `AGENTS.md`. Give each recurring task in the native core one preferred implicit skill. Keep plugins and MCP servers where they provide a needed tool or authorized data source. Their availability and permissions are separate from skill selection.
- **Manual use.** Use Codex's picker for an explicit native skill. For an archived skill, paste a request to read its exact `SKILL.md` and resolve relative references from its directory. Keep the whole package at a reviewed revision, including adjacent references, helpers, and any shared files it needs. Record the supported client, runtime, and required tools. Use sandbox and tool permissions to enforce access boundaries.
- **Presets.** Save ordinary prompts that name the necessary workflows and specify phase order and handoffs. Pick one workflow for each phase. If two skills cover the same phase, choose one. Treat prompt order as guidance when sequencing matters.
- **Dashboard.** Provide browse, search, overlap comparison, dependency inspection, and an ordered loadout editor. Recommendations use a short, deterministic ranking on request. An optional discovery mode searches the reviewed registry only when enabled for a task, limits results to a few eligible items, and leaves missing dependencies visible. A collection groups related entries. A loadout picks exact entries and describes their phases and fallback behavior.

## Registry

Keep one record per identifiable capability or package. Record its origin, revision, purpose, supported client and environment, activation mechanism, prerequisites, and review status. Record `contains`, `requires`, and `alternative to` as distinct relationships. Separate desired policy from observed state. Installed, enabled, authenticated, callable, and visible to the model can differ, particularly across desktop, CLI, and Cloud. Store credential requirements as references to native sign-in. Keep capability evaluation results tied to the tested revision and surface.

Native pickers and project scoping are the smallest alternative. They leave cross-type comparison and ordered loadouts to the user. The dashboard adds those functions and can later read native status where a supported interface exists. A session controller could also use the app-server, separate launch profiles, or config reloads to change availability. That adds client-version dependencies and permission handling. The chosen handoff is to show the missing requirement and the native setup step.

## Evidence and limits

Windows CLI 0.177.4 advertised explicit-only fixtures as enabled in its listing while omitting them from the automatic prompt. The default prompt grew by 3,461, 6,711, and 9,961 characters with 50, 100, and 150 additional discoverable fixtures. Omitting the automatic catalog eliminated those increases. The fixture bodies were absent from the diagnostic prompt. These were local diagnostics without model calls. They did not measure plan allowance, latency, answer quality, or desktop submission.

Selecting one native skill leaves eligible implicit skills available. That makes narrow trigger boundaries important even in the small core. Direct-path reads depend on the active environment having access to the package and its dependencies. Verify a representative external skill with a relative reference and a helper on each client you rely on. [OpenAI skill documentation](https://learn.chatgpt.com/docs/build-skills) · [Codex turn source for 0.177.4](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/ext/skills/src/extension.rs)

On the same CLI, a scale probe advertised 300 of 300, 318 of 500, 318 of 750, and 318 of 1,000 synthetic skills. The native listing returned all 1,000. The full prompt catalog plateaued at 21,912 characters for the fixture names and paths. Hiding it removed the text and preserved most scan time. This is a fixture-specific budget result. Measure tool definitions, server instructions, plugin contributions, and hook output independently of the skill catalog. A local HTTP capture confirmed that one MCP server can add instruction text before any tool is called. It did not expose the tool definitions, so their context cost remains unmeasured.

## Revisit criteria

When you choose to evaluate the architecture, compare ordinary and ambiguous tasks in fresh threads with the same model and settings. Compare the curated implicit set with explicit selection and the automatic catalog hidden. Record correctness, unexpected skill reads, tool calls, cached and uncached input, elapsed time, and human interventions. Move an overlapping workflow to explicit-only if it repeatedly causes the wrong process to run. Evaluate recommendations on whether they surface useful reviewed capabilities. Evaluate automatic discovery on whether it improves task success enough to justify extra reads, latency, and interventions.
