import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import type {
  McpInventory,
  McpServerEntry,
  McpToolSummary,
  NewMcpServerInput,
  SpellbookApi,
} from "../../shared/contracts.js";

const explain = (value: unknown) => String(value instanceof Error ? value.message : value)
  .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/u, "");

export type McpPageProps = {
  api: SpellbookApi;
  onOpenPlugin: (pluginId: string) => void;
};

type InspectedMcp = {
  authStatus?: string;
  tools: McpToolSummary[];
  detail: string;
  error?: string;
};

function parseEnvLines(text: string): Record<string, string> | undefined {
  const entries: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) {
      throw new Error(`Invalid environment variable line "${line}". Use KEY=value format.`);
    }
    const key = line.slice(0, eqIndex).trim();
    const value = line.slice(eqIndex + 1);
    if (!key) {
      throw new Error(`Invalid environment variable line "${line}". Key cannot be empty.`);
    }
    entries[key] = value;
  }
  return Object.keys(entries).length ? entries : undefined;
}

function parseArgs(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.includes("\n")) {
    return trimmed.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  }
  return trimmed.split(/\s+/u).filter(Boolean);
}

function Modal({ title, busy, error, close, children }: {
  title: string;
  busy: boolean;
  error: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={event => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <h2>{title}</h2>
      {error && <p className="notice error" role="alert">{error}</p>}
      {children}
    </dialog>
  );
}

export function McpPage({ api, onOpenPlugin }: McpPageProps) {
  const [inventory, setInventory] = useState<McpInventory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busyServer, setBusyServer] = useState<string | null>(null);
  const [inspectingServer, setInspectingServer] = useState<string | null>(null);
  const [inspected, setInspected] = useState<Record<string, InspectedMcp>>({});

  const [addOpen, setAddOpen] = useState(false);
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState("");
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<"stdio" | "http">("stdio");
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [envText, setEnvText] = useState("");
  const [url, setUrl] = useState("");
  const [bearerTokenEnvVar, setBearerTokenEnvVar] = useState("");

  const [removeTarget, setRemoveTarget] = useState<McpServerEntry | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState("");

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError("");
    void api.listMcpServers()
      .then(result => {
        if (current) setInventory(result);
      })
      .catch(value => {
        if (current) setError(explain(value));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => { current = false; };
  }, [api]);

  async function refreshServers(announce = false) {
    setLoading(true);
    setError("");
    if (announce) setMessage("");
    try {
      const result = await api.listMcpServers();
      setInventory(result);
      if (announce) {
        setMessage(`Loaded ${result.servers.length} MCP ${result.servers.length === 1 ? "server" : "servers"}.`);
      }
    } catch (value) {
      setError(explain(value));
    } finally {
      setLoading(false);
    }
  }

  function resetAddForm() {
    setName("");
    setTransport("stdio");
    setCommand("");
    setArgsText("");
    setEnvText("");
    setUrl("");
    setBearerTokenEnvVar("");
    setAddError("");
  }

  function openAddModal() {
    resetAddForm();
    setAddOpen(true);
  }

  function closeAddModal() {
    if (addBusy) return;
    setAddOpen(false);
    setAddError("");
  }

  async function handleAddSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAddError("");

    const trimmedName = name.trim();
    if (!trimmedName || !/^[a-zA-Z0-9._-]+$/u.test(trimmedName)) {
      setAddError("Server name must contain only letters, numbers, dots, underscores, or hyphens.");
      return;
    }

    const input: NewMcpServerInput = { name: trimmedName, transport };

    if (transport === "stdio") {
      const trimmedCommand = command.trim();
      if (!trimmedCommand) {
        setAddError("Command is required for stdio MCP servers.");
        return;
      }
      input.command = trimmedCommand;
      const parsedArgs = parseArgs(argsText);
      if (parsedArgs.length) input.args = parsedArgs;
      try {
        const env = parseEnvLines(envText);
        if (env) input.env = env;
      } catch (value) {
        setAddError(explain(value));
        return;
      }
    } else {
      const trimmedUrl = url.trim();
      if (!/^https?:\/\/\S+$/iu.test(trimmedUrl)) {
        setAddError("Enter a valid http:// or https:// server URL.");
        return;
      }
      input.url = trimmedUrl;
      const trimmedBearer = bearerTokenEnvVar.trim();
      if (trimmedBearer) input.bearerTokenEnvVar = trimmedBearer;
    }

    setAddBusy(true);
    try {
      const result = await api.addMcpServer(input);
      setAddOpen(false);
      resetAddForm();
      setMessage(result.detail || `Added MCP server ${result.name}.`);
      await refreshServers(false);
    } catch (value) {
      setAddError(explain(value));
    } finally {
      setAddBusy(false);
    }
  }

  async function handleToggle(server: McpServerEntry) {
    setBusyServer(server.name);
    setError("");
    setMessage("");
    try {
      const result = await api.setMcpServerEnabled(server.name, !server.enabled);
      setMessage(result.detail || `${result.name} ${result.enabled ? "enabled" : "disabled"}.`);
      await refreshServers(false);
    } catch (value) {
      setError(explain(value));
    } finally {
      setBusyServer(null);
    }
  }

  async function handleInspectTools(serverName: string) {
    setInspectingServer(serverName);
    setError("");
    try {
      const result = await api.inspectMcpTools(serverName);
      setInspected(previous => ({ ...previous, [serverName]: result }));
    } catch (value) {
      const errText = explain(value);
      setInspected(previous => ({
        ...previous,
        [serverName]: { tools: [], detail: "", error: errText },
      }));
    } finally {
      setInspectingServer(null);
    }
  }

  async function confirmRemoveServer() {
    if (!removeTarget) return;
    setRemoveBusy(true);
    setRemoveError("");
    try {
      const result = await api.removeMcpServer(removeTarget.name);
      const removedName = removeTarget.name;
      setRemoveTarget(null);
      setInspected(previous => {
        const next = { ...previous };
        delete next[removedName];
        return next;
      });
      setMessage(result.detail || `Removed MCP server ${result.name}.`);
      await refreshServers(false);
    } catch (value) {
      setRemoveError(explain(value));
    } finally {
      setRemoveBusy(false);
    }
  }

  const servers = inventory?.servers ?? [];
  const directServers = servers.filter(server => server.origin === "codex-config");
  const pluginServers = servers.filter(server => server.origin === "plugin");

  function renderInspection(server: McpServerEntry) {
    const inspection = inspected[server.name];
    const authStatus = inspection?.authStatus ?? server.authStatus;
    const tools = inspection?.tools ?? server.tools;
    if (!inspection && !authStatus && !tools) return null;

    return (
      <div className="sample">
        {authStatus && (
          <div className="row-actions">
            <strong>Auth status</strong>
            <span className="badge">{authStatus}</span>
          </div>
        )}
        {inspection?.error && <p className="notice error lower" role="alert">{inspection.error}</p>}
        {inspection?.detail && <p className="quiet">{inspection.detail}</p>}
        {tools && (
          tools.length ? (
            <details open>
              <summary>{tools.length} {tools.length === 1 ? "tool" : "tools"}</summary>
              <ul className="files">
                {tools.map(tool => (
                  <li className="loadout-row" key={tool.name}>
                    <div>
                      <strong>{tool.title || tool.name}</strong>{" "}
                      {tool.title && tool.title !== tool.name && (
                        <code className="quiet">{tool.name}</code>
                      )}
                      {tool.description && <p className="quiet">{tool.description}</p>}
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          ) : !inspection?.error && (
            <p className="quiet">No tools reported for this server.</p>
          )
        )}
      </div>
    );
  }

  return (
    <>
      <header>
        <div>
          <h1>MCP Servers</h1>
          <p>
            {inventory
              ? `${directServers.length} configured in Codex · ${pluginServers.length} declared by plugins`
              : "Configured in Codex and installed plugins"}
          </p>
        </div>
        <div className="row-actions">
          <button type="button" disabled={loading || addBusy || removeBusy} onClick={() => void refreshServers(true)}>
            Refresh
          </button>
          <button type="button" className="primary" disabled={addBusy} onClick={openAddModal}>
            + Add MCP server
          </button>
        </div>
      </header>

      {error && <p className="notice error" role="alert">{error}</p>}
      {message && <p className="notice" role="status">{message}</p>}
      {inventory?.note && <p className="notice" role="status">{inventory.note}</p>}
      {loading && <p className="quiet progress" role="status">Reading MCP servers…</p>}

      <section aria-label="Configured in Codex">
        <h2 style={{ marginBottom: ".65rem" }}>
          Configured in Codex <span className="quiet">· {directServers.length}</span>
        </h2>
        {!loading && !directServers.length && (
          <p className="card panel quiet">No MCP servers configured in Codex yet.</p>
        )}
        <div className="card-grid" style={{ gridTemplateColumns: "1fr" }}>
          {directServers.map(server => {
            const isToggling = busyServer === server.name;
            const isInspecting = inspectingServer === server.name;
            const endpoint = server.url
              ? server.url
              : server.command
                ? [server.command, ...(server.args ?? [])].join(" ")
                : "";
            return (
              <article className="card panel" key={`codex-config:${server.name}`}>
                <div className="row-actions" style={{ justifyContent: "space-between" }}>
                  <div className="row-actions">
                    <strong>{server.name}</strong>
                    <span className="badge">{server.transport}</span>
                  </div>
                  <div className="row-actions">
                    <button
                      type="button"
                      className="scope-toggle"
                      role="switch"
                      aria-checked={server.enabled}
                      aria-label={`Enable ${server.name}`}
                      disabled={loading || isToggling || removeBusy}
                      onClick={() => void handleToggle(server)}
                    >
                      <span className="switch-track" aria-hidden="true" />
                      {server.enabled ? "Enabled" : "Disabled"}
                    </button>
                    <button
                      type="button"
                      disabled={loading || isInspecting}
                      onClick={() => void handleInspectTools(server.name)}
                    >
                      {isInspecting ? "Inspecting…" : "Inspect tools"}
                    </button>
                    <button
                      type="button"
                      className="danger"
                      disabled={loading || isToggling || removeBusy}
                      onClick={() => {
                        setRemoveError("");
                        setRemoveTarget(server);
                      }}
                    >
                      Remove
                    </button>
                  </div>
                </div>

                {endpoint && <code className="path quiet">{endpoint}</code>}

                {!!server.envKeys.length && (
                  <div className="lower">
                    <div className="row-actions">
                      <span className="quiet">Env vars:</span>
                      {server.envKeys.map(key => <span className="badge" key={key}>{key}</span>)}
                    </div>
                    <p className="quiet">Values stay private in Codex config</p>
                  </div>
                )}

                {server.statusDetail && <p className="quiet lower">{server.statusDetail}</p>}
                {renderInspection(server)}
              </article>
            );
          })}
        </div>
      </section>

      <section className="lower" aria-label="Declared by installed plugins">
        <h2 style={{ marginBottom: ".65rem" }}>
          Declared by installed plugins <span className="quiet">· {pluginServers.length}</span>
        </h2>
        {!loading && !pluginServers.length && (
          <p className="card panel quiet">No installed plugins declare MCP servers.</p>
        )}
        <div className="card-grid" style={{ gridTemplateColumns: "1fr" }}>
          {pluginServers.map(server => {
            const isInspecting = inspectingServer === server.name;
            const endpoint = server.url
              ? server.url
              : server.command
                ? [server.command, ...(server.args ?? [])].join(" ")
                : "";
            return (
              <article className="card panel" key={`plugin:${server.pluginId ?? ""}:${server.name}`}>
                <div className="row-actions" style={{ justifyContent: "space-between" }}>
                  <div className="row-actions">
                    <strong>{server.name}</strong>
                    {server.transport !== "unknown" && <span className="badge">{server.transport}</span>}
                    <span className={server.enabled ? "badge good" : "badge"}>
                      {server.enabled ? "Enabled" : "Disabled"}
                    </span>
                  </div>
                  <div className="row-actions">
                    <button
                      type="button"
                      disabled={loading || isInspecting}
                      onClick={() => void handleInspectTools(server.name)}
                    >
                      {isInspecting ? "Inspecting…" : "Inspect tools"}
                    </button>
                  </div>
                </div>

                {server.pluginId && (
                  <p className="quiet lower">
                    Declared by plugin{" "}
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => onOpenPlugin(server.pluginId!)}
                    >
                      {server.pluginId}
                    </button>
                  </p>
                )}
                {endpoint && <code className="path quiet">{endpoint}</code>}
                {server.statusDetail && <p className="quiet lower">{server.statusDetail}</p>}
                {renderInspection(server)}
              </article>
            );
          })}
        </div>
      </section>

      {addOpen && (
        <Modal title="Add MCP server" busy={addBusy} error={addError} close={closeAddModal}>
          <form onSubmit={event => void handleAddSubmit(event)}>
            <div className="form-grid">
              <label>
                Server name
                <input
                  value={name}
                  onChange={event => setName(event.target.value)}
                  placeholder="my-mcp-server"
                  pattern="[a-zA-Z0-9._-]+"
                  title="Use letters, numbers, dots, underscores, or hyphens"
                  disabled={addBusy}
                  required
                />
              </label>
              <label>
                Transport
                <select
                  aria-label="Transport"
                  value={transport}
                  disabled={addBusy}
                  onChange={event => setTransport(event.target.value === "http" ? "http" : "stdio")}
                >
                  <option value="stdio">Stdio command</option>
                  <option value="http">HTTP / Streamable URL</option>
                </select>
              </label>
            </div>

            {transport === "stdio" ? (
              <>
                <label className="lower">
                  Command
                  <input
                    value={command}
                    onChange={event => setCommand(event.target.value)}
                    placeholder="npx"
                    disabled={addBusy}
                    required
                  />
                </label>
                <label className="lower">
                  Arguments (space-separated or one per line)
                  <textarea
                    rows={2}
                    value={argsText}
                    onChange={event => setArgsText(event.target.value)}
                    placeholder="-y @modelcontextprotocol/server-filesystem ."
                    disabled={addBusy}
                  />
                </label>
                <label className="lower">
                  Environment variables (optional, KEY=value per line)
                  <textarea
                    rows={3}
                    value={envText}
                    onChange={event => setEnvText(event.target.value)}
                    placeholder={"API_KEY=...\nLOG_LEVEL=info"}
                    disabled={addBusy}
                  />
                </label>
              </>
            ) : (
              <>
                <label className="lower">
                  Server URL
                  <input
                    type="url"
                    value={url}
                    onChange={event => setUrl(event.target.value)}
                    placeholder="https://example.com/mcp"
                    disabled={addBusy}
                    required
                  />
                </label>
                <label className="lower">
                  Bearer token env var (optional)
                  <input
                    value={bearerTokenEnvVar}
                    onChange={event => setBearerTokenEnvVar(event.target.value)}
                    placeholder="GITHUB_TOKEN"
                    disabled={addBusy}
                  />
                </label>
              </>
            )}

            <div className="actions">
              <button type="submit" className="primary" disabled={addBusy}>
                {addBusy ? "Adding…" : "Add MCP server"}
              </button>
              <button type="button" disabled={addBusy} onClick={closeAddModal}>
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}

      {removeTarget && (
        <Modal
          title="Remove MCP server"
          busy={removeBusy}
          error={removeError}
          close={() => {
            if (!removeBusy) {
              setRemoveTarget(null);
              setRemoveError("");
            }
          }}
        >
          <p>
            Remove <strong>{removeTarget.name}</strong> from your Codex MCP configuration?
          </p>
          <div className="actions">
            <button
              type="button"
              className="danger"
              disabled={removeBusy}
              onClick={() => void confirmRemoveServer()}
            >
              {removeBusy ? "Removing…" : "Remove server"}
            </button>
            <button
              type="button"
              disabled={removeBusy}
              onClick={() => {
                setRemoveTarget(null);
                setRemoveError("");
              }}
            >
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
