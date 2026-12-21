import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { McpInventory, McpServerEntry, McpToolSummary, NewMcpServerInput } from "../shared/contracts.js";
import {
  CodexUnavailableError,
  findCodex,
  parsePluginSectionHeader,
  parseTomlTableHeader,
  requestInventory,
  resolveCodexHome,
  writeTextAtomic,
} from "./codex.js";
import { samePath } from "./packages.js";
import { inspectPluginBundle } from "./plugin-bundle.js";

const execute = promisify(execFile);
const mcpNamePattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u;
const bareTomlKeyPattern = /^[a-zA-Z0-9_-]+$/u;
const envKeyPattern = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/u;
const envVarPattern = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;
const controlCharsPattern = /[\x00-\x1f\x7f]/u;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTableBoundary(line: string): boolean {
  return parseTomlTableHeader(line) !== null || parsePluginSectionHeader(line) !== null || /^\s*\[\[/u.test(line);
}

function isExecStartFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === "string" && ["ENOENT", "EPERM", "EACCES", "EBUSY", "EFTYPE", "UNKNOWN"].includes(code);
}

export function validateMcpName(name: string): string {
  if (typeof name !== "string" || !mcpNamePattern.test(name)) {
    throw new Error("MCP server name must start with a letter or number and use up to 128 letters, numbers, dots, hyphens, or underscores.");
  }
  return name;
}

function formatTomlString(value: string): string {
  return "\"" + value
    .replace(/\\/gu, "\\\\")
    .replace(/"/gu, "\\\"")
    .replace(/\x08/gu, "\\b")
    .replace(/\f/gu, "\\f")
    .replace(/\n/gu, "\\n")
    .replace(/\r/gu, "\\r")
    .replace(/\t/gu, "\\t") + "\"";
}

function formatTomlKeySegment(key: string): string {
  return bareTomlKeyPattern.test(key) ? key : formatTomlString(key);
}

function readBasicString(input: string, start: number): { value: string; next: number } | null {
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

function readLiteralString(input: string, start: number): { value: string; next: number } | null {
  if (input[start] !== "'") return null;
  const end = input.indexOf("'", start + 1);
  if (end === -1) return null;
  return { value: input.slice(start + 1, end), next: end + 1 };
}

function parseKeyAssignment(line: string): { keys: string[]; value: string } | null {
  let i = 0;
  while (i < line.length && (line[i] === " " || line[i] === "\t")) i++;
  if (i >= line.length || line[i] === "#" || line[i] === "[") return null;
  const keys: string[] = [];
  while (i < line.length) {
    while (i < line.length && (line[i] === " " || line[i] === "\t")) i++;
    if (i >= line.length) return null;
    let key: string;
    if (line[i] === "\"") {
      const parsed = readBasicString(line, i);
      if (!parsed) return null;
      key = parsed.value;
      i = parsed.next;
    } else if (line[i] === "'") {
      const parsed = readLiteralString(line, i);
      if (!parsed) return null;
      key = parsed.value;
      i = parsed.next;
    } else {
      const start = i;
      while (i < line.length && /[A-Za-z0-9_-]/u.test(line[i])) i++;
      if (i === start) return null;
      key = line.slice(start, i);
    }
    keys.push(key);
    while (i < line.length && (line[i] === " " || line[i] === "\t")) i++;
    if (line[i] === ".") {
      i++;
      continue;
    }
    if (line[i] === "=") {
      return { keys, value: line.slice(i + 1).trim() };
    }
    return null;
  }
  return null;
}

function stripTomlComment(text: string): string {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inDouble) {
      if (ch === "\\") { i++; continue; }
      if (ch === "\"") inDouble = false;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else if (ch === "\"") {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === "#") {
      return text.slice(0, i).trim();
    }
  }
  return text.trim();
}

function bracketBalance(text: string, openChar: string, closeChar: string): number {
  let depth = 0;
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inDouble) {
      if (ch === "\\") { i++; continue; }
      if (ch === "\"") inDouble = false;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else if (ch === "\"") {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === "#") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
    }
  }
  return depth;
}

function parseTomlStringValue(raw: string): string | null {
  const cleaned = stripTomlComment(raw);
  if (!cleaned) return null;
  const parsed = cleaned[0] === "\"" ? readBasicString(cleaned, 0) : cleaned[0] === "'" ? readLiteralString(cleaned, 0) : null;
  if (!parsed) return null;
  const rest = cleaned.slice(parsed.next).trim();
  return rest === "" ? parsed.value : null;
}

function parseTomlBooleanValue(raw: string): boolean | null {
  const cleaned = stripTomlComment(raw);
  if (cleaned === "true") return true;
  if (cleaned === "false") return false;
  return null;
}

function parseTomlStringArray(raw: string): string[] | null {
  let i = 0;
  const skipWsAndComments = () => {
    while (i < raw.length) {
      const ch = raw[i];
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        i++;
      } else if (ch === "#") {
        while (i < raw.length && raw[i] !== "\n") i++;
      } else {
        break;
      }
    }
  };
  skipWsAndComments();
  if (raw[i] !== "[") return null;
  i++;
  const items: string[] = [];
  while (i < raw.length) {
    skipWsAndComments();
    if (raw[i] === "]") {
      i++;
      skipWsAndComments();
      return i === raw.length ? items : null;
    }
    const parsed = raw[i] === "\"" ? readBasicString(raw, i) : raw[i] === "'" ? readLiteralString(raw, i) : null;
    if (!parsed) return null;
    items.push(parsed.value);
    i = parsed.next;
    skipWsAndComments();
    if (raw[i] === ",") {
      i++;
      continue;
    }
    if (raw[i] === "]") {
      i++;
      skipWsAndComments();
      return i === raw.length ? items : null;
    }
    return null;
  }
  return null;
}

function parseTomlInlineTableKeys(raw: string): string[] {
  let i = 0;
  const skipWs = () => {
    while (i < raw.length && (raw[i] === " " || raw[i] === "\t" || raw[i] === "\r" || raw[i] === "\n")) i++;
  };
  skipWs();
  if (raw[i] !== "{") return [];
  i++;
  const keys: string[] = [];
  while (i < raw.length) {
    skipWs();
    if (raw[i] === "}") break;
    let key: string | null = null;
    if (raw[i] === "\"") {
      const parsed = readBasicString(raw, i);
      if (!parsed) break;
      key = parsed.value;
      i = parsed.next;
    } else if (raw[i] === "'") {
      const parsed = readLiteralString(raw, i);
      if (!parsed) break;
      key = parsed.value;
      i = parsed.next;
    } else {
      const start = i;
      while (i < raw.length && /[A-Za-z0-9_-]/u.test(raw[i])) i++;
      if (i === start) break;
      key = raw.slice(start, i);
    }
    skipWs();
    if (raw[i] !== "=") break;
    i++;
    if (key) keys.push(key);
    let braceDepth = 0;
    let bracketDepth = 0;
    while (i < raw.length) {
      const ch = raw[i];
      if (ch === "\"") {
        const parsed = readBasicString(raw, i);
        if (!parsed) return keys;
        i = parsed.next;
        continue;
      }
      if (ch === "'") {
        const parsed = readLiteralString(raw, i);
        if (!parsed) return keys;
        i = parsed.next;
        continue;
      }
      if (ch === "{") braceDepth++;
      else if (ch === "}") {
        if (braceDepth === 0) break;
        braceDepth--;
      } else if (ch === "[") bracketDepth++;
      else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
      else if (ch === "," && braceDepth === 0 && bracketDepth === 0) {
        i++;
        break;
      }
      i++;
    }
  }
  return keys;
}

type MutableMcpEntry = {
  name: string;
  enabled: boolean;
  command?: string;
  args?: string[];
  url?: string;
  envKeys: Set<string>;
};

const secretSubtables = new Set(["env", "headers", "http_headers", "env_http_headers"]);

export function parseMcpServersFromToml(toml: string): McpServerEntry[] {
  const entries = new Map<string, MutableMcpEntry>();
  const ensureEntry = (name: string): MutableMcpEntry => {
    let entry = entries.get(name);
    if (!entry) {
      entry = { name, enabled: true, envKeys: new Set<string>() };
      entries.set(name, entry);
    }
    return entry;
  };

  const lines = toml.split(/\r?\n/u);
  let currentHeader: string[] | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*\[\[/u.test(line)) {
      currentHeader = null;
      continue;
    }
    const header = parseTomlTableHeader(line);
    if (header) {
      currentHeader = header;
      if (header[0] === "mcp_servers" && header.length >= 2 && header[1]) {
        ensureEntry(header[1]);
      }
      continue;
    }
    if (!currentHeader || currentHeader[0] !== "mcp_servers" || currentHeader.length < 2) continue;

    const assignment = parseKeyAssignment(line);
    if (!assignment) continue;

    const serverName = currentHeader[1];
    const entry = ensureEntry(serverName);

    let fullValue = assignment.value;
    if (fullValue.startsWith("[") && bracketBalance(fullValue, "[", "]") > 0) {
      while (i + 1 < lines.length && bracketBalance(fullValue, "[", "]") > 0) {
        if (isTableBoundary(lines[i + 1])) break;
        i++;
        fullValue += "\n" + lines[i];
      }
    } else if (fullValue.startsWith("{") && bracketBalance(fullValue, "{", "}") > 0) {
      while (i + 1 < lines.length && bracketBalance(fullValue, "{", "}") > 0) {
        if (isTableBoundary(lines[i + 1])) break;
        i++;
        fullValue += "\n" + lines[i];
      }
    }

    if (currentHeader.length === 2) {
      const [key, nestedKey] = assignment.keys;
      if (assignment.keys.length === 1) {
        if (key === "command") {
          const parsed = parseTomlStringValue(fullValue);
          if (parsed !== null) entry.command = parsed;
        } else if (key === "args") {
          const parsed = parseTomlStringArray(fullValue);
          if (parsed !== null) entry.args = parsed;
        } else if (key === "url") {
          const parsed = parseTomlStringValue(fullValue);
          if (parsed !== null) entry.url = parsed;
        } else if (key === "enabled") {
          const parsed = parseTomlBooleanValue(fullValue);
          if (parsed !== null) entry.enabled = parsed;
        } else if (key === "bearer_token_env_var") {
          const parsed = parseTomlStringValue(fullValue);
          if (parsed) entry.envKeys.add(parsed);
        } else if (key === "env_vars") {
          const parsed = parseTomlStringArray(fullValue);
          if (parsed) {
            for (const envName of parsed) {
              if (envName.trim()) entry.envKeys.add(envName.trim());
            }
          }
        } else if (secretSubtables.has(key)) {
          for (const inlineKey of parseTomlInlineTableKeys(fullValue)) {
            entry.envKeys.add(inlineKey);
          }
        }
      } else if (assignment.keys.length === 2 && secretSubtables.has(key) && nestedKey) {
        entry.envKeys.add(nestedKey);
      }
    } else if (currentHeader.length === 3 && secretSubtables.has(currentHeader[2])) {
      const keyName = assignment.keys.join(".");
      if (keyName) entry.envKeys.add(keyName);
    }
  }

  return [...entries.values()]
    .map<McpServerEntry>(entry => ({
      name: entry.name,
      origin: "codex-config",
      transport: entry.url ? "http" : entry.command ? "stdio" : "unknown",
      enabled: entry.enabled,
      ...(entry.command !== undefined ? { command: entry.command } : {}),
      ...(entry.args !== undefined ? { args: entry.args } : {}),
      ...(entry.url !== undefined ? { url: entry.url } : {}),
      envKeys: [...entry.envKeys],
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function setMcpEnabledInToml(toml: string, name: string, enabled: boolean): string {
  validateMcpName(name);
  const eol = toml.includes("\r\n") ? "\r\n" : "\n";
  const boolValue = enabled ? "true" : "false";
  const hasTrailingNewline = toml.endsWith("\n");
  const lines = toml.split(/\r?\n/u);
  if (hasTrailingNewline) lines.pop();

  let sectionStart = -1;
  let sectionEnd = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const header = parseTomlTableHeader(lines[i]);
    if (header && header.length === 2 && header[0] === "mcp_servers" && header[1] === name) {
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

  if (sectionStart === -1) {
    throw new Error(`MCP server "${name}" was not found in config.toml.`);
  }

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

function validateNewMcpServerInput(input: NewMcpServerInput): {
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  env?: [string, string][];
  bearerTokenEnvVar?: string;
} {
  if (!input || typeof input !== "object") {
    throw new Error("Invalid MCP server configuration.");
  }
  const name = validateMcpName(input.name);
  if (input.transport !== "stdio" && input.transport !== "http") {
    throw new Error("MCP server transport must be either \"stdio\" or \"http\".");
  }

  let envEntries: [string, string][] | undefined;
  if (input.env !== undefined) {
    if (!record(input.env)) throw new Error("Environment variables must be a key-value map.");
    envEntries = [];
    for (const [key, value] of Object.entries(input.env)) {
      if (!envKeyPattern.test(key)) {
        throw new Error(`Invalid environment variable name "${key}".`);
      }
      if (typeof value !== "string" || controlCharsPattern.test(value)) {
        throw new Error(`Invalid environment variable value for "${key}".`);
      }
      envEntries.push([key, value]);
    }
  }

  if (input.transport === "stdio") {
    const command = typeof input.command === "string" ? input.command.trim() : "";
    if (!command || controlCharsPattern.test(command)) {
      throw new Error("A stdio MCP server requires a valid command.");
    }
    const args: string[] = [];
    if (input.args !== undefined) {
      if (!Array.isArray(input.args)) throw new Error("Command arguments must be a list of strings.");
      for (const arg of input.args) {
        if (typeof arg !== "string" || controlCharsPattern.test(arg)) {
          throw new Error("Command arguments cannot contain control characters.");
        }
        args.push(arg);
      }
    }
    return { name, transport: "stdio", command, ...(args.length ? { args } : {}), ...(envEntries?.length ? { env: envEntries } : {}) };
  }

  const rawUrl = typeof input.url === "string" ? input.url.trim() : "";
  if (!rawUrl || controlCharsPattern.test(rawUrl)) {
    throw new Error("An HTTP MCP server requires a valid http:// or https:// URL.");
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new Error("An HTTP MCP server requires a valid http:// or https:// URL.");
  }
  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    throw new Error("An HTTP MCP server URL must start with http:// or https://.");
  }

  let bearerTokenEnvVar: string | undefined;
  if (input.bearerTokenEnvVar !== undefined && input.bearerTokenEnvVar.trim() !== "") {
    const candidate = input.bearerTokenEnvVar.trim();
    if (!envVarPattern.test(candidate)) {
      throw new Error("Bearer token environment variable name must use letters, numbers, and underscores.");
    }
    bearerTokenEnvVar = candidate;
  }

  return {
    name,
    transport: "http",
    url: rawUrl,
    ...(bearerTokenEnvVar ? { bearerTokenEnvVar } : {}),
    ...(envEntries?.length ? { env: envEntries } : {}),
  };
}

export function addMcpServerToToml(toml: string, input: NewMcpServerInput): string {
  const validated = validateNewMcpServerInput(input);
  const lines = toml.split(/\r?\n/u);
  for (const line of lines) {
    const header = parseTomlTableHeader(line);
    if (header && header.length >= 2 && header[0] === "mcp_servers" && header[1] === validated.name) {
      throw new Error(`MCP server "${validated.name}" already exists in config.toml.`);
    }
  }

  const eol = toml.includes("\r\n") ? "\r\n" : "\n";
  const keySegment = formatTomlKeySegment(validated.name);
  const block: string[] = [`[mcp_servers.${keySegment}]`];

  if (validated.transport === "stdio") {
    block.push(`command = ${formatTomlString(validated.command!)}`);
    if (validated.args && validated.args.length > 0) {
      block.push(`args = [${validated.args.map(formatTomlString).join(", ")}]`);
    }
  } else {
    block.push(`url = ${formatTomlString(validated.url!)}`);
    if (validated.bearerTokenEnvVar) {
      block.push(`bearer_token_env_var = ${formatTomlString(validated.bearerTokenEnvVar)}`);
    }
  }

  if (validated.env && validated.env.length > 0) {
    block.push("");
    block.push(`[mcp_servers.${keySegment}.env]`);
    for (const [k, v] of validated.env) {
      block.push(`${formatTomlKeySegment(k)} = ${formatTomlString(v)}`);
    }
  }

  const sectionText = block.join(eol) + eol;
  if (!toml.trim()) return sectionText;
  const prefix = toml.endsWith("\n") ? toml : toml + eol;
  const separator = /\r?\n[ \t]*\r?\n$/u.test(prefix) ? "" : eol;
  return `${prefix}${separator}${sectionText}`;
}

export function removeMcpServerFromToml(toml: string, name: string): string {
  validateMcpName(name);
  const eol = toml.includes("\r\n") ? "\r\n" : "\n";
  const hasTrailingNewline = toml.endsWith("\n");
  const lines = toml.split(/\r?\n/u);
  if (hasTrailingNewline) lines.pop();

  const ranges: { start: number; end: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const header = parseTomlTableHeader(lines[i]);
    if (header && header.length >= 2 && header[0] === "mcp_servers" && header[1] === name) {
      let end = lines.length;
      for (let j = i + 1; j < lines.length; j++) {
        if (isTableBoundary(lines[j])) {
          end = j;
          break;
        }
      }
      // Preserve comments attached directly to the next unrelated table header.
      if (end < lines.length) {
        const nextHeader = parseTomlTableHeader(lines[end]);
        const nextIsSameServer = Boolean(nextHeader && nextHeader.length >= 2 && nextHeader[0] === "mcp_servers" && nextHeader[1] === name);
        if (!nextIsSameServer) {
          let cursor = end - 1;
          while (cursor > i && /^\s*#/u.test(lines[cursor])) cursor--;
          if (cursor < end - 1) {
            end = cursor + 1;
          }
        }
      }
      ranges.push({ start: i, end });
      i = end - 1;
    }
  }

  if (ranges.length === 0) {
    throw new Error(`MCP server "${name}" was not found in config.toml.`);
  }

  const removed = new Set<number>();
  for (const range of ranges) {
    for (let idx = range.start; idx < range.end; idx++) removed.add(idx);
  }

  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (removed.has(i)) continue;
    const isBlank = lines[i].trim() === "";
    if (isBlank && kept.length === 0) continue;
    if (isBlank && kept[kept.length - 1].trim() === "") continue;
    kept.push(lines[i]);
  }
  while (kept.length > 0 && kept[kept.length - 1].trim() === "") {
    kept.pop();
  }
  if (kept.length === 0) return "";
  return kept.join(eol) + (hasTrailingNewline ? eol : "");
}

function parsePluginStatesFromToml(toml: string): { pluginId: string; enabled: boolean }[] {
  const states = new Map<string, boolean>();
  const lines = toml.split(/\r?\n/u);
  let currentPluginId: string | null = null;
  for (const line of lines) {
    if (/^\s*\[\[/u.test(line)) {
      currentPluginId = null;
      continue;
    }
    const pluginId = parsePluginSectionHeader(line);
    if (pluginId) {
      currentPluginId = pluginId;
      if (!states.has(currentPluginId)) states.set(currentPluginId, true);
      continue;
    }
    if (parseTomlTableHeader(line)) {
      currentPluginId = null;
      continue;
    }
    if (!currentPluginId) continue;
    const assignment = parseKeyAssignment(line);
    if (assignment && assignment.keys.length === 1 && assignment.keys[0] === "enabled") {
      const value = parseTomlBooleanValue(assignment.value);
      if (value !== null) states.set(currentPluginId, value);
    }
  }
  return [...states.entries()].map(([pluginId, enabled]) => ({ pluginId, enabled }));
}

function collectPluginMcpServers(codexHome: string, configToml: string): McpServerEntry[] {
  if (!configToml.trim()) return [];
  const entries: McpServerEntry[] = [];
  const plugins = parsePluginStatesFromToml(configToml);
  if (plugins.length === 0) return entries;

  const needsOverride = !samePath(codexHome, resolveCodexHome());
  const previousCodexHome = process.env.CODEX_HOME;
  if (needsOverride) process.env.CODEX_HOME = codexHome;
  try {
    for (const { pluginId, enabled } of plugins) {
      const bundle = inspectPluginBundle(pluginId, null);
      if (bundle.status !== "available" || bundle.servers.length === 0) continue;
      for (const serverName of bundle.servers) {
        entries.push({
          name: serverName,
          origin: "plugin",
          pluginId,
          transport: "unknown",
          enabled,
          envKeys: [],
        });
      }
    }
  } finally {
    if (needsOverride) {
      if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previousCodexHome;
    }
  }
  return entries;
}

function parseCliMcpServer(nameHint: string | undefined, raw: Record<string, unknown>): McpServerEntry | null {
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : nameHint;
  if (!name) return null;

  const transportObj = record(raw.transport) ? raw.transport : undefined;
  const source = transportObj ?? raw;

  const command = typeof source.command === "string" ? source.command : undefined;
  const args = Array.isArray(source.args)
    ? source.args.filter((item): item is string => typeof item === "string")
    : undefined;
  const url = typeof source.url === "string" ? source.url : undefined;
  const enabled = typeof raw.enabled === "boolean" ? raw.enabled : true;

  const envKeys = new Set<string>();
  const addObjectKeys = (value: unknown) => {
    if (record(value)) {
      for (const key of Object.keys(value)) envKeys.add(key);
    }
  };
  addObjectKeys(source.env);
  addObjectKeys(source.headers);
  addObjectKeys(source.http_headers);
  addObjectKeys(source.env_http_headers);
  if (source !== raw) {
    addObjectKeys(raw.env);
    addObjectKeys(raw.headers);
    addObjectKeys(raw.http_headers);
    addObjectKeys(raw.env_http_headers);
  }
  if (Array.isArray(source.env_vars)) {
    for (const item of source.env_vars) {
      if (typeof item === "string" && item.trim()) envKeys.add(item.trim());
    }
  }
  const bearerVar = typeof source.bearer_token_env_var === "string"
    ? source.bearer_token_env_var
    : typeof raw.bearer_token_env_var === "string"
      ? raw.bearer_token_env_var
      : undefined;
  if (bearerVar?.trim()) envKeys.add(bearerVar.trim());

  const transportType = typeof transportObj?.type === "string" ? transportObj.type.toLowerCase() : "";
  const transport: McpServerEntry["transport"] =
    url || transportType.includes("http") || transportType === "sse"
      ? "http"
      : command || transportType === "stdio"
        ? "stdio"
        : "unknown";

  const authStatus = typeof raw.authStatus === "string"
    ? raw.authStatus
    : typeof raw.auth_status === "string"
      ? raw.auth_status
      : undefined;

  return {
    name,
    origin: "codex-config",
    transport,
    enabled,
    ...(command !== undefined ? { command } : {}),
    ...(args !== undefined ? { args } : {}),
    ...(url !== undefined ? { url } : {}),
    envKeys: [...envKeys],
    ...(authStatus ? { authStatus } : {}),
  };
}

function parseCliMcpListJson(rawJson: unknown): McpServerEntry[] | null {
  if (Array.isArray(rawJson)) {
    const entries: McpServerEntry[] = [];
    for (const item of rawJson) {
      if (!record(item)) continue;
      const parsed = parseCliMcpServer(undefined, item);
      if (parsed) entries.push(parsed);
    }
    return entries;
  }
  if (record(rawJson)) {
    const listCandidate = Array.isArray(rawJson.servers)
      ? rawJson.servers
      : Array.isArray(rawJson.data)
        ? rawJson.data
        : null;
    if (listCandidate) {
      return parseCliMcpListJson(listCandidate);
    }
    const mapCandidate = record(rawJson.mcp_servers) ? rawJson.mcp_servers : rawJson;
    const entries: McpServerEntry[] = [];
    for (const [key, value] of Object.entries(mapCandidate)) {
      if (!record(value)) continue;
      const parsed = parseCliMcpServer(key, value);
      if (parsed) entries.push(parsed);
    }
    return entries;
  }
  return null;
}

function mergeServers(configServers: McpServerEntry[], pluginServers: McpServerEntry[]): McpServerEntry[] {
  const seen = new Set<string>();
  const merged: McpServerEntry[] = [];
  for (const server of configServers) {
    const key = server.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(server);
  }
  for (const server of pluginServers) {
    const key = `${server.pluginId ?? ""}:${server.name}`.toLowerCase();
    if (seen.has(server.name.toLowerCase()) || seen.has(key)) continue;
    seen.add(key);
    merged.push(server);
  }
  return merged.sort((a, b) => a.name.localeCompare(b.name) || a.origin.localeCompare(b.origin));
}

export async function listMcpServers(codexHome = resolveCodexHome()): Promise<McpInventory> {
  const home = resolve(codexHome);
  const configPath = join(home, "config.toml");
  const configToml = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  const pluginServers = collectPluginMcpServers(home, configToml);

  try {
    const executable = await findCodex();
    const { stdout } = await execute(
      executable,
      ["mcp", "list", "--json", "--disable", "hooks", "-c", "analytics.enabled=false"],
      {
        cwd: homedir(),
        timeout: 10_000,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, CODEX_HOME: home },
      },
    );
    const parsedJson: unknown = JSON.parse(stdout);
    const cliServers = parseCliMcpListJson(parsedJson);
    if (cliServers) {
      return {
        servers: mergeServers(cliServers, pluginServers),
        source: "codex-cli",
      };
    }
  } catch {
    // Fall back to reading config.toml directly when Codex CLI is unavailable or unreadable.
  }

  const fallbackServers = configToml ? parseMcpServersFromToml(configToml) : [];
  return {
    servers: mergeServers(fallbackServers, pluginServers),
    source: "config-fallback",
    note: existsSync(configPath)
      ? "Codex CLI was unavailable; loaded MCP server entries directly from config.toml."
      : "Codex CLI was unavailable and no config.toml was found.",
  };
}

export async function inspectMcpTools(
  serverName: string,
): Promise<{ authStatus?: string; tools: McpToolSummary[]; detail: string }> {
  const trimmed = typeof serverName === "string" ? serverName.trim() : "";
  if (!trimmed || controlCharsPattern.test(trimmed)) {
    throw new Error("Invalid MCP server name.");
  }

  const response = await requestInventory(
    await findCodex(),
    homedir(),
    "mcpServerStatus/list",
    { cursor: null, limit: 100, detail: "toolsAndAuthOnly" },
  );
  if (!record(response) || !Array.isArray(response.data)) {
    throw new Error("Codex returned an unsupported MCP server status response.");
  }

  const match = response.data.find(item => record(item) && item.name === trimmed);
  if (!record(match)) {
    return {
      tools: [],
      detail: `Codex did not report live status for "${trimmed}". It may be disabled or not yet initialized.`,
    };
  }

  const authStatus = typeof match.authStatus === "string"
    ? match.authStatus
    : typeof match.auth_status === "string"
      ? match.auth_status
      : undefined;

  const tools: McpToolSummary[] = [];
  if (Array.isArray(match.tools)) {
    for (const item of match.tools) {
      if (!record(item) || typeof item.name !== "string") continue;
      tools.push({
        name: item.name,
        title: typeof item.title === "string" && item.title.trim() ? item.title : item.name,
        description: typeof item.description === "string" ? item.description : "",
      });
    }
  } else if (record(match.tools)) {
    for (const [key, item] of Object.entries(match.tools)) {
      if (!record(item)) continue;
      const name = typeof item.name === "string" && item.name.trim() ? item.name : key;
      tools.push({
        name,
        title: typeof item.title === "string" && item.title.trim() ? item.title : name,
        description: typeof item.description === "string" ? item.description : "",
      });
    }
  }
  tools.sort((a, b) => a.name.localeCompare(b.name));

  const detail = tools.length > 0
    ? `Found ${tools.length} tool${tools.length === 1 ? "" : "s"}${authStatus ? ` (${authStatus})` : ""}.`
    : authStatus
      ? `No tools reported (${authStatus}).`
      : `Connected to Codex, but no tools were reported for "${trimmed}".`;

  return {
    ...(authStatus ? { authStatus } : {}),
    tools,
    detail,
  };
}

function toggleMcpFallback(name: string, enabled: boolean, codexHome: string): { name: string; enabled: boolean; detail: string } {
  const configPath = join(codexHome, "config.toml");
  const existing = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  const updated = setMcpEnabledInToml(existing, name, enabled);
  writeTextAtomic(configPath, updated);
  return {
    name,
    enabled,
    detail: (enabled ? "Enabled" : "Disabled") + " in Codex config.toml. Restart or open a new Codex chat to apply.",
  };
}

export async function setMcpServerEnabled(
  name: string,
  enabled: boolean,
  codexHome = resolveCodexHome(),
): Promise<{ name: string; enabled: boolean; detail: string }> {
  validateMcpName(name);
  const home = resolve(codexHome);
  const keySegment = bareTomlKeyPattern.test(name) ? name : formatTomlString(name);
  const env = samePath(home, resolveCodexHome()) ? undefined : { ...process.env, CODEX_HOME: home };

  let executable: string;
  try {
    executable = await findCodex();
  } catch (error) {
    if (error instanceof CodexUnavailableError) {
      return toggleMcpFallback(name, enabled, home);
    }
    throw error;
  }

  try {
    await requestInventory(
      executable,
      homedir(),
      "config/value/write",
      { keyPath: `mcp_servers.${keySegment}.enabled`, value: enabled, mergeStrategy: "upsert" },
      false,
      env,
    );
    return {
      name,
      enabled,
      detail: enabled
        ? "Enabled in Codex. Start a new Codex chat to pick up the change."
        : "Disabled in Codex. Start a new Codex chat to apply the change.",
    };
  } catch (error) {
    if (error instanceof CodexUnavailableError) {
      return toggleMcpFallback(name, enabled, home);
    }
    throw error;
  }
}

function addMcpFallback(input: NewMcpServerInput, codexHome: string): { name: string; detail: string } {
  const configPath = join(codexHome, "config.toml");
  const existing = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  const updated = addMcpServerToToml(existing, input);
  writeTextAtomic(configPath, updated);
  return {
    name: input.name,
    detail: `Added MCP server "${input.name}" to Codex config.toml.`,
  };
}

export async function addMcpServer(
  input: NewMcpServerInput,
  codexHome = resolveCodexHome(),
): Promise<{ name: string; detail: string }> {
  const validated = validateNewMcpServerInput(input);
  const home = resolve(codexHome);

  if (validated.transport === "http" && validated.env && validated.env.length > 0) {
    return addMcpFallback(input, home);
  }

  let executable: string;
  try {
    executable = await findCodex();
  } catch (error) {
    if (error instanceof CodexUnavailableError) {
      return addMcpFallback(input, home);
    }
    throw error;
  }

  const cliArgs = validated.transport === "http"
    ? [
        "mcp",
        "add",
        validated.name,
        "--url",
        validated.url!,
        ...(validated.bearerTokenEnvVar ? ["--bearer-token-env-var", validated.bearerTokenEnvVar] : []),
      ]
    : [
        "mcp",
        "add",
        validated.name,
        ...(validated.env ?? []).flatMap(([k, v]) => ["--env", `${k}=${v}`]),
        "--",
        validated.command!,
        ...(validated.args ?? []),
      ];

  try {
    await execute(executable, cliArgs, {
      cwd: homedir(),
      timeout: 12_000,
      windowsHide: true,
      env: { ...process.env, CODEX_HOME: home },
    });
    return {
      name: validated.name,
      detail: `Added MCP server "${validated.name}" via Codex CLI.`,
    };
  } catch (error) {
    if (isExecStartFailure(error)) {
      return addMcpFallback(input, home);
    }
    const stderr = record(error) && typeof error.stderr === "string" ? error.stderr.trim() : "";
    throw new Error(stderr || `Codex could not add MCP server "${validated.name}".`);
  }
}

function removeMcpFallback(name: string, codexHome: string): { name: string; detail: string } {
  const configPath = join(codexHome, "config.toml");
  const existing = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  const updated = removeMcpServerFromToml(existing, name);
  writeTextAtomic(configPath, updated);
  return {
    name,
    detail: `Removed MCP server "${name}" from Codex config.toml.`,
  };
}

export async function removeMcpServer(
  name: string,
  codexHome = resolveCodexHome(),
): Promise<{ name: string; detail: string }> {
  validateMcpName(name);
  const home = resolve(codexHome);

  let executable: string;
  try {
    executable = await findCodex();
  } catch (error) {
    if (error instanceof CodexUnavailableError) {
      return removeMcpFallback(name, home);
    }
    throw error;
  }

  try {
    await execute(executable, ["mcp", "remove", name], {
      cwd: homedir(),
      timeout: 12_000,
      windowsHide: true,
      env: { ...process.env, CODEX_HOME: home },
    });
    return {
      name,
      detail: `Removed MCP server "${name}" via Codex CLI.`,
    };
  } catch (error) {
    if (isExecStartFailure(error)) {
      return removeMcpFallback(name, home);
    }
    const stderr = record(error) && typeof error.stderr === "string" ? error.stderr.trim() : "";
    throw new Error(stderr || `Codex could not remove MCP server "${name}".`);
  }
}
