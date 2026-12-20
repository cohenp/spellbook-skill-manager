# Keep the UI separate from local changes

V1 runs as one local Electron application. The screen displays data and requests named actions through a limited bridge. The main process validates requests and owns the library files, database, and Codex adapter. The adapter handles Codex-specific discovery, approved deployment, and verification.

This boundary lets the app display downloaded skill content without giving the screen direct access to local files or command execution. The first workflow runs without a separate background service. [Electron process model](https://www.electronjs.org/docs/latest/tutorial/process-model) · [Context isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation)
