# Global skills apply to every project

V1 treats global skill availability as a default that every project inherits. This keeps the model simple and avoids relying on an unverified project-specific disable control. A skill can instead be assigned only to the projects that need it.

Per-project exclusions are a potential future change. Before revisiting them, verify a reliable way to affect only the intended project in the supported Codex workflow. The tested release resolves individual skill enablement rules from user and session configuration. [Codex CLI 0.177.4 rule loader](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/config/src/skills_config.rs#L145-L154)
