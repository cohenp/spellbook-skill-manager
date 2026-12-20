import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Observation } from "../shared/contracts.js";
import { samePath } from "./packages.js";

const execute = promisify(execFile);
type SkillEntry = { path?: string; enabled?: boolean };
type ListGroup = { cwd?: string; skills?: SkillEntry[]; errors?: unknown[] };
type Reply = { id?: number; result?: { data?: ListGroup[] }; error?: { message?: string } };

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

function listSkills(executable: string, cwd: string): Promise<ListGroup[]> {
  return new Promise((resolve, reject) => {
    // This probe inventories standalone skills. It opens no thread and runs no model.
    const child = spawn(executable, ["app-server", "--disable", "apps", "--disable", "plugins", "--disable", "hooks",
      "-c", "analytics.enabled=false"], { cwd, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    const lines = createInterface({ input: child.stdout });
    let done = false;
    const finish = (error?: Error, data?: ListGroup[]) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      child.kill();
      if (error) reject(error);
      else resolve(data ?? []);
    };
    const timer = setTimeout(() => finish(new Error("Codex didn't finish verifying the project in time.")), 15_000);
    child.once("error", () => finish(new Error("Spellbook could not start the Codex inventory command.")));
    child.once("close", () => finish(new Error("Codex closed before providing a project inventory.")));
    child.stdin.on("error", () => finish(new Error("Spellbook could not send the inventory request to Codex.")));
    const send = (message: object) => child.stdin.write(JSON.stringify(message) + "\n");
    lines.on("line", line => {
      let reply: Reply;
      try { reply = JSON.parse(line) as Reply; } catch { return; }
      if (reply.id !== 1 && reply.id !== 2) return;
      if (reply.error) {
        finish(new Error("Codex could not list skills for this project."));
      } else if (reply.id === 1 && reply.result) {
        send({ method: "initialized" });
        send({ id: 2, method: "skills/list", params: { cwds: [cwd], forceReload: true } });
      } else if (reply.id === 2) {
        if (Array.isArray(reply.result?.data)) finish(undefined, reply.result.data);
        else finish(new Error("Codex returned an unsupported inventory response."));
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "spellbook", version: "0.1.0" } } });
  });
}

function nativePath(path: string) {
  try { return path.startsWith("file:") ? fileURLToPath(path) : path; } catch { return ""; }
}

export async function observeSkill(projectRoot: string, skillPath: string): Promise<Observation> {
  const groups = await listSkills(await findCodex(), projectRoot);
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
