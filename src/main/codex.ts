import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type {
  CodexHandoffRequest,
  CodexHandoffResult,
  InstalledPlugin,
  Observation,
  PluginBundle,
  PluginInventory,
  PluginToggleResult,
  PluginTools,
} from "../shared/contracts.js";
import { plainDirectory, samePath } from "./packages.js";

const execute = promisify(execFile);
const pluginIdPattern = /^[a-z0-9._-]+@[a-z0-9._-]+$/iu;
type SkillEntry = { path?: string; enabled?: boolean };
type ListGroup = { cwd?: string; skills?: SkillEntry[]; errors?: unknown[] };
type Reply = { id?: number; result?: unknown; error?: { message?: string } };

export class CodexUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CodexUnavailableError";
  }
}

export class CodexRpcError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CodexRpcError";
  }
}

export function resolveCodexHome(): string {
  return resolve(process.env.CODEX_HOME || join(homedir(), ".codex"));
}

export function writeTextAtomic(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = join(dirname(filePath), `.${basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);
  writeFileSync(tempPath, content, { encoding: "utf8", flag: "wx" });
  try {
    renameSync(tempPath, filePath);
  } catch (error) {
    try { unlinkSync(tempPath); } catch { /* Ignore temp cleanup errors. */ }
    throw error;
  }
}

function readTomlBasicString(input: string, start: number): { value: string; next: number } | null {
  if (input[start] !== "\"") return null;
  let out = "";
  let i = start + 1;
  while (i < input.length) {
    const ch = input[i];
    if (ch === "\"") return { value: out, next: i + 1 };
    if (ch === "\\") {
      const esc = input[i + 1];
      if (esc === undefined) return null;
      if (esc === "\"" || esc === "\\") { out += esc; i += 2; continue; }
      if (esc === "b") { out += "\b"; i += 2; continue; }
      if (esc === "f") { out += "\f"; i += 2; continue; }
      if (esc === "n") { out += "\n"; i += 2; continue; }
      if (esc === "r") { out += "\r"; i += 2; continue; }
      if (esc === "t") { out += "\t"; i += 2; continue; }
      if (esc === "u") {
        const hex = input.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/u.test(hex)) return null;
        out += String.fromCodePoint(parseInt(hex, 16));
        i += 6;
        continue;
      }
      if (esc === "U") {
        const hex = input.slice(i + 2, i + 10);
        if (!/^[0-9a-fA-F]{8}$/u.test(hex)) return null;
        out += String.fromCodePoint(parseInt(hex, 16));
        i += 10;
        continue;
      }
      return null;
    }
    out += ch;
    i += 1;
  }
  return null;
}

function readTomlLiteralString(input: string, start: number): { value: string; next: number } | null {
  if (input[start] !== "'") return null;
  const end = input.indexOf("'", start + 1);
  if (end === -1) return null;
  return { value: input.slice(start + 1, end), next: end + 1 };
}

export function parseTomlTableHeader(line: string): string[] | null {
  let i = 0;
  while (i < line.length && (line[i] === " " || line[i] === "\t")) i++;
  if (line[i] !== "[" || line[i + 1] === "[") return null;
  i++;
  const segments: string[] = [];
  while (i < line.length) {
    while (i < line.length && (line[i] === " " || line[i] === "\t")) i++;
    if (i >= line.length) return null;
    let segment: string;
    if (line[i] === "\"") {
      const parsed = readTomlBasicString(line, i);
      if (!parsed) return null;
      segment = parsed.value;
      i = parsed.next;
    } else if (line[i] === "'") {
      const parsed = readTomlLiteralString(line, i);
      if (!parsed) return null;
      segment = parsed.value;
      i = parsed.next;
    } else {
      const start = i;
      while (i < line.length && /[A-Za-z0-9_-]/u.test(line[i])) i++;
      if (i === start) return null;
      segment = line.slice(start, i);
    }
    segments.push(segment);
    while (i < line.length && (line[i] === " " || line[i] === "\t")) i++;
    if (line[i] === ".") {
      i++;
      continue;
    }
    if (line[i] === "]") {
      i++;
      while (i < line.length && (line[i] === " " || line[i] === "\t")) i++;
      if (i === line.length || line[i] === "#") return segments;
      return null;
    }
    return null;
  }
  return null;
}

export async function findCodex(): Promise<string> {
  const configured = process.env.SPELLBOOK_CODEX_PATH;
  if (configured) {
    if (!configured.toLowerCase().endsWith(".exe") || !existsSync(configured)) {
      throw new CodexUnavailableError("The configured Codex executable could not be found.");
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
  throw new CodexUnavailableError("Codex was not found. Install Codex or put codex.exe on PATH to verify this copy.");
}

export function requestInventory(
  executable: string,
  cwd: string,
  method: string,
  params: object,
  skillsOnly = false,
  env?: NodeJS.ProcessEnv,
): Promise<unknown> {
  return new Promise((resolvePromise, reject) => {
    // A read-only inventory request opens no thread and runs no model.
    const features = skillsOnly ? ["--disable", "apps", "--disable", "plugins"] : [];
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(executable, ["app-server", ...features, "--disable", "hooks",
        "-c", "analytics.enabled=false"], {
        cwd,
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
        ...(env ? { env } : {}),
      });
    } catch {
      reject(new CodexUnavailableError("Spellbook could not start the Codex inventory command."));
      return;
    }
    const lines = createInterface({ input: child.stdout! });
    let done = false;
    let initialized = false;
    const finish = (error?: Error, data?: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      child.stdin?.end();
      child.kill();
      if (error) reject(error);
      else resolvePromise(data);
    };
    const timer = setTimeout(() => finish(new Error("Codex didn't finish the inventory request in time.")), 15_000);
    child.once("error", () => finish(new CodexUnavailableError("Spellbook could not start the Codex inventory command.")));
    child.once("close", () => finish(
      initialized
        ? new Error("Codex closed before providing the inventory.")
        : new CodexUnavailableError("Codex closed before providing the inventory."),
    ));
    child.stdin?.on("error", () => finish(new CodexUnavailableError("Spellbook could not send the inventory request to Codex.")));
    const send = (message: object) => child.stdin?.write(JSON.stringify(message) + "\n");
    lines.on("line", line => {
      let reply: Reply;
      try { reply = JSON.parse(line) as Reply; } catch { return; }
      if (reply.id !== 1 && reply.id !== 2) return;
      if (reply.error) {
        const message = typeof reply.error.message === "string" && reply.error.message.trim()
          ? `Codex rejected the request: ${reply.error.message.trim()}`
          : "Codex could not complete the inventory request.";
        finish(new CodexRpcError(message));
      } else if (reply.id === 1 && reply.result) {
        initialized = true;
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

function validatePluginId(pluginId: string): void {
  if (typeof pluginId !== "string" || !pluginId || pluginId.length > 512 || !pluginIdPattern.test(pluginId)) {
    throw new Error("Invalid plugin identifier.");
  }
}

export function parsePluginSectionHeader(line: string): string | null {
  const header = parseTomlTableHeader(line);
  if (header && header.length === 2 && header[0] === "plugins" && header[1]) {
    return header[1];
  }
  const bareMatch = line.match(/^[ \t]*\[[ \t]*plugins[ \t]*\.[ \t]*([a-z0-9._-]+@[a-z0-9._-]+)[ \t]*\][ \t]*(?:#.*)?$/iu);
  return bareMatch ? bareMatch[1] : null;
}

function isTableBoundary(line: string): boolean {
  return parseTomlTableHeader(line) !== null || parsePluginSectionHeader(line) !== null || /^\s*\[\[/u.test(line);
}

export function updatePluginEnabledInToml(toml: string, pluginId: string, enabled: boolean): string {
  validatePluginId(pluginId);
  const eol = toml.includes("\r\n") ? "\r\n" : "\n";
  const boolValue = enabled ? "true" : "false";
  if (!toml.trim()) {
    return `[plugins."${pluginId}"]${eol}enabled = ${boolValue}${eol}`;
  }
  const hasTrailingNewline = toml.endsWith("\n");
  const lines = toml.split(/\r?\n/u);
  if (hasTrailingNewline) lines.pop();

  let sectionStart = -1;
  let sectionEnd = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (parsePluginSectionHeader(lines[i]) === pluginId) {
      sectionStart = i;
      for (let j = i + 1; j < lines.length; j++) {
        if (isTableBoundary(lines[j])) {
          sectionEnd = j;
          break;
        }
      }
      break;
    }
  }

  if (sectionStart !== -1) {
    let updatedLine = false;
    for (let i = sectionStart + 1; i < sectionEnd; i++) {
      const match = lines[i].match(/^([ \t]*enabled[ \t]*=[ \t]*)([^#\r\n]*?)([ \t]*(?:#.*)?)$/u);
      if (match) {
        lines[i] = `${match[1]}${boolValue}${match[3]}`;
        updatedLine = true;
        break;
      }
    }
    if (!updatedLine) {
      lines.splice(sectionStart + 1, 0, `enabled = ${boolValue}`);
    }
    return lines.join(eol) + (hasTrailingNewline ? eol : "");
  }

  const prefix = toml.endsWith("\n") ? toml : toml + eol;
  const separator = /\r?\n[ \t]*\r?\n$/u.test(prefix) ? "" : eol;
  return `${prefix}${separator}[plugins."${pluginId}"]${eol}enabled = ${boolValue}${eol}`;
}

function writePluginToggleFallback(pluginId: string, enabled: boolean, codexHome: string): PluginToggleResult {
  const configPath = join(codexHome, "config.toml");
  const existing = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  const updated = updatePluginEnabledInToml(existing, pluginId, enabled);
  writeTextAtomic(configPath, updated);
  return {
    pluginId,
    enabled,
    verified: false,
    detail: (enabled ? "Enabled" : "Disabled") + " in Codex config.toml. Open a new Codex chat to verify.",
  };
}

export async function setPluginEnabled(pluginId: string, enabled: boolean, codexHome = resolveCodexHome()): Promise<PluginToggleResult> {
  validatePluginId(pluginId);
  const home = resolve(codexHome);
  const env = samePath(home, resolveCodexHome()) ? undefined : { ...process.env, CODEX_HOME: home };

  let executable: string;
  try {
    executable = await findCodex();
  } catch (error) {
    if (error instanceof CodexUnavailableError) {
      return writePluginToggleFallback(pluginId, enabled, home);
    }
    throw error;
  }

  try {
    await requestInventory(executable, homedir(), "config/value/write", {
      keyPath: `plugins."${pluginId}".enabled`,
      value: enabled,
      mergeStrategy: "upsert",
    }, false, env);
  } catch (error) {
    if (error instanceof CodexUnavailableError) {
      return writePluginToggleFallback(pluginId, enabled, home);
    }
    throw error;
  }

  try {
    const inventory = await listInstalledPlugins();
    const found = inventory.plugins.find(plugin => plugin.id === pluginId);
    if (found && found.enabled === enabled) {
      return {
        pluginId,
        enabled,
        verified: true,
        detail: enabled
          ? "Enabled in Codex. Start a new Codex chat to pick up the change."
          : "Disabled in Codex. Start a new Codex chat to apply the change.",
      };
    }
    if (found && found.enabled !== enabled) {
      return {
        pluginId,
        enabled: found.enabled,
        verified: false,
        detail: "Codex kept the previous plugin state. This plugin may be account- or workspace-managed.",
      };
    }
  } catch {
    // Write already succeeded; return an unverified status if the follow-up inventory could not be read.
  }

  return {
    pluginId,
    enabled,
    verified: false,
    detail: (enabled ? "Enabled" : "Disabled") + " in Codex. Start a new Codex chat to verify.",
  };
}

async function findChatGptDesktop(): Promise<string | null> {
  if (process.env.LOCALAPPDATA) {
    const candidate = join(process.env.LOCALAPPDATA, "Microsoft", "WindowsApps", "chatgpt-desktop.exe");
    if (existsSync(candidate)) return candidate;
  }
  try {
    const { stdout } = await execute("where.exe", ["chatgpt-desktop.exe"], { timeout: 3_000, windowsHide: true });
    const found = stdout.split(/\r?\n/u).map(line => line.trim()).find(candidate => candidate && existsSync(candidate));
    if (found) return found;
  } catch {
    // chatgpt-desktop.exe need not be on PATH.
  }
  return null;
}

function spawnDetached(executable: string, args: string[]): Promise<boolean> {
  return new Promise(resolveSpawn => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolveSpawn(ok);
    };
    try {
      const child = spawn(executable, args, { detached: true, stdio: "ignore", windowsHide: false });
      child.once("spawn", () => {
        child.unref();
        finish(true);
      });
      child.once("error", () => finish(false));
    } catch {
      finish(false);
    }
  });
}

export async function openInCodex(
  request: CodexHandoffRequest,
  deps?: { openExternal?: (url: string) => Promise<void>; copyToClipboard?: (text: string) => void },
): Promise<CodexHandoffResult> {
  const prompt = typeof request.prompt === "string" && request.prompt.trim().length > 0 ? request.prompt : undefined;
  let promptCopied = false;
  if (prompt) {
    deps?.copyToClipboard?.(prompt);
    promptCopied = true;
  }

  if (request.projectRoot) {
    const projectRoot = resolve(request.projectRoot);
    plainDirectory(projectRoot);

    const desktopExe = await findChatGptDesktop();
    if (desktopExe && await spawnDetached(desktopExe, ["--open-project", projectRoot])) {
      return {
        launched: true,
        method: "chatgpt-desktop",
        promptCopied,
        detail: promptCopied
          ? "Opened project in Codex Desktop. Prompt copied to clipboard — paste it into your chat."
          : "Opened project in Codex Desktop.",
      };
    }

    try {
      const codexExe = await findCodex();
      if (await spawnDetached(codexExe, ["app", projectRoot])) {
        return {
          launched: true,
          method: "codex-cli",
          promptCopied,
          detail: promptCopied
            ? "Opened project via Codex CLI. Prompt copied to clipboard."
            : "Opened project via Codex CLI.",
        };
      }
    } catch {
      // Fall through to clipboard fallback when Codex CLI is unavailable.
    }

    if (!promptCopied) {
      deps?.copyToClipboard?.(projectRoot);
    }
    return {
      launched: false,
      method: "clipboard",
      promptCopied: true,
      detail: "Codex Desktop was not found. Copied project handoff to clipboard.",
    };
  }

  if (request.pluginId) {
    const pluginId = request.pluginId.trim();
    if (!pluginId || /[\x00-\x1f\x7f]/u.test(pluginId)) {
      throw new Error("Invalid plugin identifier.");
    }
    const url = `codex://plugins/${encodeURIComponent(pluginId)}`;
    await deps?.openExternal?.(url);
    return {
      launched: true,
      method: "codex-uri",
      promptCopied,
      detail: "Opened plugin in Codex Desktop.",
    };
  }

  if (prompt) {
    const url = new URL("codex://threads/new");
    url.searchParams.set("prompt", prompt.slice(0, 4000));
    await deps?.openExternal?.(url.toString());
    return {
      launched: true,
      method: "codex-uri",
      promptCopied,
      detail: "Opened a new Codex thread with your prompt.",
    };
  }

  await deps?.openExternal?.("codex://launch");
  return {
    launched: true,
    method: "codex-uri",
    promptCopied: false,
    detail: "Launched Codex Desktop.",
  };
}
