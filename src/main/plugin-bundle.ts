import { closeSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import type { BundledSkill, PluginBundle } from "../shared/contracts.js";
import { entryAt, parseSkillMetadata, plainDirectory, samePath } from "./packages.js";

const segment = /^[a-z0-9][a-z0-9._-]{0,191}$/iu;
const unavailable: PluginBundle = { status: "unavailable", skills: [], servers: [], connectors: [] };

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function resolveChild(root: string, request: string) {
  const path = resolve(root, request);
  const trail = relative(root, path);
  if (!trail || isAbsolute(trail) || trail === ".." || trail.startsWith(".." + (process.platform === "win32" ? "\\" : "/"))) {
    throw new Error("The plugin resource is outside its package.");
  }
  return path;
}

function readLocal(path: string, limit: number, allowPrefix = false): string | undefined {
  const info = entryAt(path);
  if (!info?.isFile() || info.isSymbolicLink() || !samePath(realpathSync(path), path) || (!allowPrefix && info.size > limit)) return;
  const descriptor = openSync(path, "r");
  try {
    const bytes = Buffer.alloc(Math.min(info.size, limit));
    const count = readSync(descriptor, bytes, 0, bytes.length, 0);
    return bytes.toString("utf8", 0, count);
  } finally {
    closeSync(descriptor);
  }
}

function readJson(path: string) {
  const content = readLocal(path, 1024 * 1024);
  try { return content ? object(JSON.parse(content)) : undefined; } catch { return undefined; }
}

function bundleRoot(pluginId: string, version: string | null) {
  const ids = pluginId.split("@");
  if (ids.length !== 2 || !ids.every(item => segment.test(item) && !item.endsWith("."))) return;
  const [name, marketplace] = ids;
  const cache = join(resolve(process.env.CODEX_HOME || join(homedir(), ".codex")), "plugins", "cache");
  const base = join(cache, marketplace, name);
  try {
    plainDirectory(base);
    const candidates = version && segment.test(version) && !version.endsWith(".") ? [version, "local"] : ["local"];
    if (!version) {
      const dirs = readdirSync(base, { withFileTypes: true }).filter(entry => entry.isDirectory());
      if (dirs.length === 1) candidates.push(dirs[0].name);
    }
    for (const candidate of new Set(candidates)) {
      const path = join(base, candidate);
      if (!entryAt(path)) continue;
      plainDirectory(path);
      const portable = readJson(join(path, "plugin.json"));
      const legacy = readJson(join(path, ".codex-plugin", "plugin.json"));
      if (portable || legacy) return { path, portable, legacy };
    }
  } catch {
    // An unavailable or redirected local package isn't safe to inspect.
  }
}

function pathList(value: unknown, fallback: string) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter(item => typeof item === "string") as string[];
  return [fallback];
}

export function inspectPluginBundle(pluginId: string, version: string | null): PluginBundle {
  const bundle = bundleRoot(pluginId, version);
  if (!bundle) return unavailable;
  const { path, portable, legacy } = bundle;
  const extension = object(object(portable?.extensions)["com.openai"]);
  const skills = new Map<string, BundledSkill>();
  let visited = 0;
  const walk = (directory: string, depth: number) => {
    if (depth > 8 || visited++ >= 600) return;
    try {
      plainDirectory(directory);
      const markdown = readLocal(join(directory, "SKILL.md"), 16_384, true);
      if (markdown !== undefined) {
        const key = relative(path, join(directory, "SKILL.md"));
        let details: { name: string; description: string };
        try { details = parseSkillMetadata(markdown); } catch { details = { name: basename(directory), description: "" }; }
        skills.set(key, { path: key, ...details });
        return;
      }
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.name.startsWith(".")) walk(join(directory, entry.name), depth + 1);
      }
    } catch { /* Skip a missing or redirected skill directory. */ }
  };

  for (const request of pathList(portable ? undefined : legacy?.skills, "skills")) {
    try { walk(resolveChild(path, request), 0); } catch { /* Skip invalid package paths. */ }
  }
  function declarations(value: unknown, fallback: string, section: string) {
    const found: Record<string, unknown> = Object.create(null);
    for (const request of pathList(value, fallback)) {
      try {
        const data = readJson(resolveChild(path, request));
        Object.assign(found, object(data?.[section] ?? data));
      } catch { /* Skip invalid or unreadable manifests. */ }
    }
    return found;
  }
  const servers = Object.keys(declarations(portable ? undefined : legacy?.mcpServers, portable ? "mcp.json" : ".mcp.json", "mcpServers"))
    .filter(key => !key.startsWith("$"));
  const apps = declarations(extension.apps ?? legacy?.apps, ".app.json", "apps");
  const connectors = Object.entries(apps).filter(([key, value]) => !key.startsWith("$") && value !== null && typeof value === "object")
    .map(([name, value]) => {
      const id = object(value).id;
      return { name, id: typeof id === "string" ? id : null };
    });
  return { status: "available", skills: [...skills.values()].sort((a, b) => a.name.localeCompare(b.name)), servers, connectors };
}

export function readBundledSkill(pluginId: string, version: string | null, skillPath: string) {
  const bundle = bundleRoot(pluginId, version);
  if (!bundle || basename(skillPath) !== "SKILL.md") throw new Error("The bundled skill is unavailable.");
  const text = readLocal(resolveChild(bundle.path, skillPath), 1024 * 1024);
  if (text === undefined) throw new Error("Spellbook could not read that bundled skill.");
  return text;
}
