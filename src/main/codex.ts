import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { InstalledPlugin, Observation, PluginBundle, PluginInventory, PluginTools } from "../shared/contracts.js";
import { samePath } from "./packages.js";

const execute = promisify(execFile);
type SkillEntry = { path?: string; enabled?: boolean };
type ListGroup = { cwd?: string; skills?: SkillEntry[]; errors?: unknown[] };
type Reply = { id?: number; result?: unknown; error?: { message?: string } };

async function findCodex() {
  const configured = process.env.SPELLBOOK_CODEX_PATH;
  if (configured) {
    if (!configured.toLowerCase().endsWith(".exe") || !existsSync(configured)) {
      throw new Error("The configured Codex executable could not be found.");
    }
    return configured;
  }
  try {
    const { stdout } = await execute("where.exe", ["codex.exe"], { timeout: 3_000, windowsHide: true });
    const path = stdout.split(/\r?\n/u).map(line => line.trim()).find(candidate => candidate && existsSync(candidate));
    if (path) return path;
  } catch {
    // The Desktop installation need not be on PATH.
  }
  try {
    const script = "(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation";
    const { stdout } = await execute("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script],
      { timeout: 6_000, windowsHide: true });
    const root = stdout.trim();
    const path = root && root.replace(/[\\/]$/u, "") + "\\app\\resources\\codex.exe";
    if (path && existsSync(path)) return path;
  } catch {
    // Surface unavailable verification without changing a user's Codex setup.
  }
  throw new Error("Codex was not found. Install Codex or put codex.exe on PATH to verify this copy.");
}

function requestInventory(executable: string, cwd: string, method: string, params: object, skillsOnly = false): Promise<unknown> {
  return new Promise((resolve, reject) => {
    // A read-only inventory request opens no thread and runs no model.
    const features = skillsOnly ? ["--disable", "apps", "--disable", "plugins"] : [];
    const child = spawn(executable, ["app-server", ...features, "--disable", "hooks",
      "-c", "analytics.enabled=false"], { cwd, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    const lines = createInterface({ input: child.stdout });
    let done = false;
    const finish = (error?: Error, data?: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      child.kill();
      if (error) reject(error);
      else resolve(data);
    };
    const timer = setTimeout(() => finish(new Error("Codex didn't finish the inventory request in time.")), 15_000);
    child.once("error", () => finish(new Error("Spellbook could not start the Codex inventory command.")));
    child.once("close", () => finish(new Error("Codex closed before providing the inventory.")));
    child.stdin.on("error", () => finish(new Error("Spellbook could not send the inventory request to Codex.")));
    const send = (message: object) => child.stdin.write(JSON.stringify(message) + "\n");
    lines.on("line", line => {
      let reply: Reply;
      try { reply = JSON.parse(line) as Reply; } catch { return; }
      if (reply.id !== 1 && reply.id !== 2) return;
      if (reply.error) {
        finish(new Error("Codex could not complete the inventory request."));
      } else if (reply.id === 1 && reply.result) {
        send({ method: "initialized" });
        send({ id: 2, method, params });
      } else if (reply.id === 2) {
        finish(undefined, reply.result);
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "spellbook", version: "0.1.0" },
      ...(skillsOnly ? {} : { capabilities: { experimentalApi: true } }) } });
  });
}

function nativePath(path: string) {
  try { return path.startsWith("file:") ? fileURLToPath(path) : path; } catch { return ""; }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sortedPlugins(entries: InstalledPlugin[]) {
  const unique = [...new Map(entries.map(entry => [entry.id, entry])).values()];
  return unique.sort((a, b) => a.name.localeCompare(b.name) || a.marketplace.localeCompare(b.marketplace));
}

export async function listInstalledPlugins(): Promise<PluginInventory> {
  const executable = await findCodex();
  try {
    // Native account and local installs, without loading the storefront.
    const value = await requestInventory(executable, homedir(), "plugin/installed", {});
    if (!record(value) || !Array.isArray(value.marketplaces)) throw new Error("Unsupported native plugin inventory.");
    const entries: InstalledPlugin[] = [];
    let incomplete = Array.isArray(value.marketplaceLoadErrors) && value.marketplaceLoadErrors.length > 0;
    for (const market of value.marketplaces) {
      if (!record(market) || typeof market.name !== "string" || !Array.isArray(market.plugins)) {
        incomplete = true;
        continue;
      }
      for (const item of market.plugins) {
        if (record(item) && item.installed === false) continue;
        if (!record(item) || item.installed !== true || typeof item.id !== "string" ||
            typeof item.name !== "string" || typeof item.enabled !== "boolean") {
          incomplete = true;
          continue;
        }
        const presentation = record(item.interface) ? item.interface : {};
        const displayName = presentation.displayName;
        const description = presentation.longDescription || presentation.shortDescription;
        const version = item.localVersion ?? item.version;
        entries.push({ id: item.id, name: typeof displayName === "string" && displayName.trim() ? displayName : item.name,
          marketplace: market.name, version: typeof version === "string" ? version : null, enabled: item.enabled,
          description: typeof description === "string" ? description.trim() : undefined });
      }
    }
    if (entries.length || !incomplete) return { plugins: sortedPlugins(entries), coverage: incomplete ? "partial" : "installed" };
  } catch {
    // Older Codex builds can still report local installs through the CLI.
  }
  return { plugins: await listLocalPlugins(executable), coverage: "local-only" };
}

export async function readConnectorTools(connectors: PluginBundle["connectors"]): Promise<PluginTools> {
  const ids = [...new Set(connectors.flatMap(app => app.id ? [app.id] : []))].slice(0, 100);
  if (!ids.length) return [];
  const response = await requestInventory(await findCodex(), homedir(), "app/read", { appIds: ids, includeTools: true });
  if (!record(response) || !Array.isArray(response.apps)) throw new Error("Codex did not return connector tool descriptions.");
  const apps = response.apps.filter(record);
  return connectors.map(connector => {
    const result = apps.find(app => app.id === connector.id);
    const summaries = result && Array.isArray(result.toolSummaries) ? result.toolSummaries.filter(record) : null;
    return {
      name: typeof result?.name === "string" ? result.name : connector.name,
      tools: summaries?.flatMap(tool => {
        if (typeof tool.name !== "string") return [];
        return [{ name: tool.name, title: typeof tool.title === "string" ? tool.title : tool.name,
          description: typeof tool.description === "string" ? tool.description : "" }];
      }) ?? null,
    };
  });
}

async function listLocalPlugins(executable: string): Promise<InstalledPlugin[]> {
  let stdout: string;
  try {
    // The viewer reads local installs. A remote catalog lookup can block even an installed-only listing.
    ({ stdout } = await execute(executable, ["plugin", "list", "--json", "--disable", "hooks",
      "--disable", "remote_plugin", "-c", "analytics.enabled=false"], {
      cwd: homedir(), timeout: 12_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
    }));
  } catch {
    throw new Error("Codex could not list its installed plugins. Check that Codex is up to date and try again.");
  }
  let value: unknown;
  try { value = JSON.parse(stdout); } catch { /* Report the unsupported response below. */ }
  if (!value || typeof value !== "object" || !("installed" in value) || !Array.isArray(value.installed)) {
    throw new Error("This Codex version returned an unsupported plugin list.");
  }
  const plugins: InstalledPlugin[] = [];
  for (const entry of value.installed) {
    if (!entry || typeof entry.pluginId !== "string" || typeof entry.name !== "string" ||
        typeof entry.marketplaceName !== "string" || typeof entry.enabled !== "boolean") {
      throw new Error("This Codex version returned an unsupported installed plugin entry.");
    }
    plugins.push({ id: entry.pluginId, name: entry.name, marketplace: entry.marketplaceName,
      version: typeof entry.version === "string" ? entry.version : null, enabled: entry.enabled });
  }
  return sortedPlugins(plugins);
}

export async function observeSkill(projectRoot: string, skillPath: string): Promise<Observation> {
  const result = await requestInventory(await findCodex(), projectRoot, "skills/list", { cwds: [projectRoot], forceReload: true }, true);
  if (!record(result) || !Array.isArray(result.data)) {
    return { status: "unknown", detail: "Codex returned an unsupported skill inventory response." };
  }
  const groups = result.data as ListGroup[];
  const group = groups.find(item => typeof item.cwd === "string" && samePath(nativePath(item.cwd), projectRoot));
  if (!group || !Array.isArray(group.skills)) {
    return { status: "unknown", detail: "Codex did not return an inventory for this project." };
  }
  const found = group.skills.find(item => typeof item.path === "string" && samePath(nativePath(item.path), skillPath));
  if (found?.enabled === true) return { status: "verified", detail: "Codex listed this exact skill copy as enabled." };
  if (found?.enabled === false) return { status: "disabled", detail: "Codex listed this copy as disabled. Review its native settings." };
  if (found || group.errors?.length) return { status: "unknown", detail: "The inventory was incomplete or included discovery errors." };
  return { status: "absent", detail: "Codex did not list this exact skill copy for the project." };
}
