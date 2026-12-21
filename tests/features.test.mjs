import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spellbook } from "../dist/main/spellbook.js";
import { openInCodex, setPluginEnabled, updatePluginEnabledInToml } from "../dist/main/codex.js";
import { previewLocalSkill, scanCustomFolder, scanKnownSkills } from "../dist/main/discovery.js";
import {
  downloadMarketplaceSkillToTemp,
  findSkillDirInTree,
  parseGithubRepo,
  parseSkillsShResponse,
  previewMarketplaceSkill,
  searchMarketplace,
} from "../dist/main/marketplace.js";
import {
  addMcpServer,
  addMcpServerToToml,
  listMcpServers,
  parseMcpServersFromToml,
  removeMcpServer,
  removeMcpServerFromToml,
  setMcpEnabledInToml,
  setMcpServerEnabled,
} from "../dist/main/mcp.js";
import { globalScope } from "../dist/shared/contracts.js";

function makeTempDir(t, prefix = "spellbook-feat-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    cleanup() { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); },
  };
}

function makeSkillFolder(parent, folderName, name, description = "Test skill description.") {
  const dir = join(parent, folderName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\nBody for ${name}.\n`);
  return dir;
}

test("plugin TOML toggle updates existing entries, appends missing entries, and preserves comments", async t => {
  const initial = [
    "# User config comment",
    "[windows]",
    "sandbox = true",
    "",
    '[plugins."alpha@openai-bundled"]',
    "enabled = true # keep comment",
    "",
    "[mcp_servers.demo]",
    'command = "node"',
    "",
  ].join("\n");

  const disabled = updatePluginEnabledInToml(initial, "alpha@openai-bundled", false);
  assert.match(disabled, /# User config comment/);
  assert.match(disabled, /enabled = false # keep comment/);
  assert.match(disabled, /\[mcp_servers\.demo\]/);

  const added = updatePluginEnabledInToml(disabled, "beta@local", true);
  assert.match(added, /\[plugins\."beta@local"\]\r?\nenabled = true/);
  assert.throws(() => updatePluginEnabledInToml(initial, "invalid id with spaces", true), /Invalid plugin/i);

  const { dir: codexHome, cleanup } = makeTempDir(t, "spellbook-codex-home-");
  const prevPath = process.env.SPELLBOOK_CODEX_PATH;
  process.env.SPELLBOOK_CODEX_PATH = join(codexHome, "missing-codex.exe");
  t.after(() => {
    if (prevPath === undefined) delete process.env.SPELLBOOK_CODEX_PATH;
    else process.env.SPELLBOOK_CODEX_PATH = prevPath;
    cleanup();
  });

  const result = await setPluginEnabled("alpha@openai-bundled", false, codexHome);
  assert.equal(result.enabled, false);
  assert.equal(result.verified, false);
  assert.match(readFileSync(join(codexHome, "config.toml"), "utf8"), /\[plugins\."alpha@openai-bundled"\]\r?\nenabled = false/);
});

test("project plugin assignments and loadout preview/apply handle partial apply and plugin enablement", async t => {
  const { dir: root, cleanup } = makeTempDir(t);
  const data = join(root, "data");
  const codexHome = join(root, "codex-home");
  const projectA = join(root, "Project A");
  mkdirSync(projectA, { recursive: true });
  const s1Dir = makeSkillFolder(root, "s1", "alpha-skill");
  const s2Dir = makeSkillFolder(root, "s2", "beta-skill");
  const s3Dir = makeSkillFolder(root, "s3", "gamma-skill");

  const observe = async (_root, path) => ({ status: existsSync(path) ? "verified" : "absent", detail: "Test discovery" });
  let app = new Spellbook(data, observe, codexHome);
  t.after(() => { app.close(); cleanup(); });

  const s1 = app.importSkill(s1Dir);
  const s2 = app.importSkill(s2Dir);
  const s3 = app.importSkill(s3Dir);
  const proj = app.addProject(projectA);

  // Deploy s3 globally so loadout detects inherited-global.
  await app.apply(app.preview(s3.id, globalScope).token);

  // Create an external folder blocking s2 to verify conflict + partial apply.
  mkdirSync(join(projectA, ".agents", "skills", "beta-skill"), { recursive: true });
  writeFileSync(join(projectA, ".agents", "skills", "beta-skill", "SKILL.md"), "External");

  const loadoutId = app.createLoadout("Frontend stack");
  app.addToLoadout(s1.id, loadoutId, "");
  app.addToLoadout(s2.id, loadoutId, "");
  app.addToLoadout(s3.id, loadoutId, "");
  app.addPluginToLoadout(loadoutId, { id: "helper@local", name: "Helper" });
  app.addPluginToLoadout(loadoutId, { id: "missing@local", name: "Missing" });

  const review = app.previewLoadout(loadoutId, proj.id, [
    { id: "helper@local", name: "Helper", marketplace: "local", version: "1.0.0", enabled: false },
  ]);

  assert.equal(review.skills.find(s => s.skillId === s1.id)?.status, "ready");
  assert.equal(review.skills.find(s => s.skillId === s2.id)?.status, "conflict");
  assert.equal(review.skills.find(s => s.skillId === s3.id)?.status, "inherited-global");
  assert.equal(review.plugins.find(p => p.pluginId === "helper@local")?.status, "disabled");
  assert.equal(review.plugins.find(p => p.pluginId === "missing@local")?.status, "missing");

  const toggled = [];
  const applied = await app.applyLoadout(review.token, true, async (pluginId, enabled) => {
    toggled.push({ pluginId, enabled });
    return { pluginId, enabled, verified: true, detail: "Enabled" };
  });

  assert.equal(applied.deployed.length, 1);
  assert.equal(applied.deployed[0].skillId, s1.id);
  assert.deepEqual(toggled, [{ pluginId: "helper@local", enabled: true }]);
  assert.deepEqual(applied.pluginsEnabled, ["helper@local"]);
  assert.equal(applied.pluginsAssigned.length, 2);
  assert.equal(existsSync(join(projectA, ".agents", "skills", "alpha-skill", "SKILL.md")), true);
  assert.equal(readFileSync(join(projectA, ".agents", "skills", "beta-skill", "SKILL.md"), "utf8"), "External");

  // Verify project plugin assignments persist across restart.
  app.close();
  app = new Spellbook(data, observe, codexHome);
  assert.equal(app.view().projectPlugins.length, 2);
  app.removePluginFromProject(proj.id, "missing@local");
  assert.equal(app.view().projectPlugins.length, 1);
});

test("openInCodex builds safe codex:// deep links and copies prompt", async () => {
  const opened = [];
  const copied = [];
  const deps = {
    openExternal: async url => { opened.push(url); },
    copyToClipboard: text => { copied.push(text); },
  };

  const threadRes = await openInCodex({ prompt: "Use $alpha-skill to review my code." }, deps);
  assert.equal(threadRes.launched, true);
  assert.equal(threadRes.method, "codex-uri");
  assert.equal(threadRes.promptCopied, true);
  assert.equal(copied[0], "Use $alpha-skill to review my code.");
  assert.match(opened[0], /^codex:\/\/threads\/new\?prompt=/);

  const pluginRes = await openInCodex({ pluginId: "helper@local" }, deps);
  assert.equal(pluginRes.method, "codex-uri");
  assert.equal(opened[1], "codex://plugins/helper%40local");

  const launchRes = await openInCodex({}, deps);
  assert.equal(launchRes.method, "codex-uri");
  assert.equal(opened[2], "codex://launch");

  await assert.rejects(() => openInCodex({ projectRoot: "C:\\definitely-missing-spellbook-folder-99999" }, deps));
});

test("local skill discovery skips Spellbook deployments, flags duplicates/invalid, and supports bulk import", async t => {
  const { dir: root, cleanup } = makeTempDir(t);
  const data = join(root, "data");
  const codexHome = join(root, "codex-home");
  const projectA = join(root, "Project A");
  const customScan = join(root, "pc-skills");
  mkdirSync(join(codexHome, "skills"), { recursive: true });
  mkdirSync(projectA, { recursive: true });
  mkdirSync(customScan, { recursive: true });

  const observe = async (_root, path) => ({ status: existsSync(path) ? "verified" : "absent", detail: "Test discovery" });
  const app = new Spellbook(data, observe, codexHome);
  t.after(() => { app.close(); cleanup(); });

  const existingDir = makeSkillFolder(customScan, "existing", "existing-skill");
  const existing = app.importSkill(existingDir);
  const proj = app.addProject(projectA);

  // Deploy existing skill into projectA — known scan must NOT suggest re-importing this owned deployment.
  await app.apply(app.preview(existing.id, proj.id).token);

  // Create a ready skill in codexHome, a name-conflict skill, and an invalid skill in customScan.
  const readyDir = makeSkillFolder(join(codexHome, "skills"), "ready-one", "ready-skill");
  makeSkillFolder(customScan, "conflict-copy", "existing-skill");
  const invalidDir = join(customScan, "broken-skill");
  mkdirSync(invalidDir, { recursive: true });
  writeFileSync(join(invalidDir, "SKILL.md"), "# No YAML frontmatter\n");

  const known = scanKnownSkills(codexHome, [proj], app.getSkills());
  const fixtureSkills = known.skills.filter(skill => skill.source.startsWith(root));
  assert.equal(fixtureSkills.length, 1);
  assert.equal(fixtureSkills[0].name, "ready-skill");
  assert.equal(fixtureSkills[0].status, "ready");
  assert.equal(fixtureSkills.some(skill => skill.name === "existing-skill"), false);
  assert.match(previewLocalSkill(readyDir), /Body for ready-skill/);

  const custom = scanCustomFolder(customScan, app.getSkills());
  assert.equal(custom.skills.find(s => s.name === "existing-skill" && s.status === "imported")?.status, "imported");
  assert.equal(custom.skills.find(s => s.name === "existing-skill" && s.status === "name-conflict")?.status, "name-conflict");
  assert.equal(custom.skills.find(s => s.status === "invalid")?.name, "broken-skill");

  // Bulk import ready + invalid: ready imports cleanly, invalid is reported in failed.
  const bulk = app.bulkImportSkills([readyDir, invalidDir]);
  assert.equal(bulk.imported.length, 1);
  assert.equal(bulk.imported[0].name, "ready-skill");
  assert.equal(bulk.failed.length, 1);
});

test("skills.sh and GitHub marketplace parsing, preview, and staged library-only import work", async t => {
  assert.deepEqual(parseGithubRepo("vercel-labs/agent-skills"), { owner: "vercel-labs", repo: "agent-skills" });
  assert.deepEqual(parseGithubRepo("https://github.com/vercel-labs/agent-skills/tree/main"), { owner: "vercel-labs", repo: "agent-skills" });
  assert.equal(parseGithubRepo("open.feishu.cn"), null);
  assert.equal(parseGithubRepo("../escape/repo"), null);

  const parsed = parseSkillsShResponse({
    skills: [
      { id: "acme/skills/react-audit", source: "acme/skills", skillId: "react-audit", name: "react-audit", installs: 4200 },
      { id: "external.example/foo", source: "external.example", skillId: "foo", name: "foo", installs: 10 },
    ],
  });
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].githubRepo, "acme/skills");
  assert.equal(parsed[1].githubRepo, null);

  assert.equal(findSkillDirInTree(["README.md", "skills/react-audit/SKILL.md", "skills/react-audit/ref.md"], "react-audit"), "skills/react-audit");
  assert.equal(findSkillDirInTree(["SKILL.md"], "anything"), "");

  const mockSkillMd = "---\nname: react-audit\ndescription: Audit React apps.\n---\n\nCheck hooks.\n";
  const mockFetch = async url => {
    const u = String(url);
    if (u.startsWith("https://skills.sh/api/search")) {
      return new Response(JSON.stringify({
        skills: [{ id: "acme/skills/react-audit", source: "acme/skills", skillId: "react-audit", name: "react-audit", installs: 500 }],
      }), { status: 200 });
    }
    if (u === "https://api.github.com/repos/acme/skills") {
      return new Response(JSON.stringify({ default_branch: "main" }), { status: 200 });
    }
    if (u.includes("/git/trees/")) {
      return new Response(JSON.stringify({
        tree: [
          { path: "skills/react-audit/SKILL.md", type: "blob", size: mockSkillMd.length },
          { path: "skills/react-audit/notes.md", type: "blob", size: 12 },
        ],
      }), { status: 200 });
    }
    if (u.endsWith("/skills/react-audit/SKILL.md")) return new Response(mockSkillMd, { status: 200 });
    if (u.endsWith("/skills/react-audit/notes.md")) return new Response("Extra notes.", { status: 200 });
    return new Response("Not found", { status: 404 });
  };

  const results = await searchMarketplace("react", mockFetch);
  assert.equal(results.length, 1);
  assert.equal(results[0].name, "react-audit");

  const repoResults = await searchMarketplace("acme/skills", mockFetch);
  assert.equal(repoResults.length, 1);

  const preview = await previewMarketplaceSkill(results[0], [], mockFetch);
  assert.equal(preview.alreadyInLibrary, false);
  assert.deepEqual(preview.files, ["notes.md", "SKILL.md"]);
  assert.match(preview.markdown, /Audit React apps/);

  const { dir: root, cleanup } = makeTempDir(t);
  const app = new Spellbook(join(root, "data"), async () => ({ status: "absent", detail: "" }), join(root, "codex-home"));
  t.after(() => { app.close(); cleanup(); });

  const dl = await downloadMarketplaceSkillToTemp(results[0], mockFetch);
  try {
    const installed = app.importStagedSkill(dl.skillDir, `marketplace:${results[0].id}`, dl.sourceUrl);
    assert.equal(installed.name, "react-audit");
    assert.equal(installed.source, "marketplace:acme/skills/react-audit");
    assert.equal(installed.sourceUrl, "https://github.com/acme/skills/tree/main/skills/react-audit");
    assert.equal(app.view().deployments.length, 0);
  } finally {
    dl.cleanup();
  }
  assert.equal(existsSync(dl.tempRoot), false);
});

test("MCP TOML parser redacts secrets and CRUD operations preserve unrelated config", async t => {
  const sampleToml = [
    "# Top comment",
    "[windows]",
    "sandbox = true",
    "",
    "[mcp_servers.node_repl]",
    'command = "node"',
    'args = ["server.js", "--stdio"]',
    "enabled = true",
    "",
    "[mcp_servers.node_repl.env]",
    'SECRET_TOKEN = "super-secret-value-do-not-leak"',
    'NODE_ENV = "production"',
    "",
    '[mcp_servers."remote.api"]',
    'url = "https://mcp.example.com/sse"',
    'bearer_token_env_var = "API_BEARER_TOKEN"',
    "enabled = false",
    "",
  ].join("\n");

  const servers = parseMcpServersFromToml(sampleToml);
  assert.equal(servers.length, 2);
  const nodeRepl = servers.find(s => s.name === "node_repl");
  assert.equal(nodeRepl?.transport, "stdio");
  assert.equal(nodeRepl?.enabled, true);
  assert.deepEqual(nodeRepl?.args, ["server.js", "--stdio"]);
  assert.deepEqual(nodeRepl?.envKeys.sort(), ["NODE_ENV", "SECRET_TOKEN"]);
  // Verify secret value is NEVER leaked in parsed output.
  assert.equal(JSON.stringify(servers).includes("super-secret-value-do-not-leak"), false);

  const remote = servers.find(s => s.name === "remote.api");
  assert.equal(remote?.transport, "http");
  assert.equal(remote?.enabled, false);
  assert.deepEqual(remote?.envKeys, ["API_BEARER_TOKEN"]);

  const toggledToml = setMcpEnabledInToml(sampleToml, "node_repl", false);
  assert.equal(parseMcpServersFromToml(toggledToml).find(s => s.name === "node_repl")?.enabled, false);

  const addedToml = addMcpServerToToml(toggledToml, {
    name: "docs",
    transport: "http",
    url: "https://docs.example.com/mcp",
    bearerTokenEnvVar: "DOCS_TOKEN",
  });
  assert.equal(parseMcpServersFromToml(addedToml).length, 3);
  assert.throws(() => addMcpServerToToml(addedToml, { name: "docs", transport: "http", url: "https://dup.example.com" }), /already exists/i);

  const removedToml = removeMcpServerFromToml(addedToml, "node_repl");
  assert.equal(parseMcpServersFromToml(removedToml).find(s => s.name === "node_repl"), undefined);
  assert.match(removedToml, /# Top comment/);
  assert.match(removedToml, /\[windows\]/);

  // End-to-end fallback CRUD against disposable CODEX_HOME
  const { dir: codexHome, cleanup } = makeTempDir(t, "spellbook-mcp-home-");
  const prevPath = process.env.SPELLBOOK_CODEX_PATH;
  process.env.SPELLBOOK_CODEX_PATH = join(codexHome, "missing-codex.exe");
  t.after(() => {
    if (prevPath === undefined) delete process.env.SPELLBOOK_CODEX_PATH;
    else process.env.SPELLBOOK_CODEX_PATH = prevPath;
    cleanup();
  });

  await addMcpServer({ name: "local-fs", transport: "stdio", command: "npx", args: ["-y", "mcp-fs"], env: { TOKEN: "shh" } }, codexHome);
  const inv1 = await listMcpServers(codexHome);
  assert.equal(inv1.source, "config-fallback");
  assert.equal(inv1.servers.length, 1);
  assert.equal(inv1.servers[0].name, "local-fs");
  assert.equal(inv1.servers[0].enabled, true);
  assert.deepEqual(inv1.servers[0].envKeys, ["TOKEN"]);

  await setMcpServerEnabled("local-fs", false, codexHome);
  const inv2 = await listMcpServers(codexHome);
  assert.equal(inv2.servers[0].enabled, false);

  await removeMcpServer("local-fs", codexHome);
  const inv3 = await listMcpServers(codexHome);
  assert.equal(inv3.servers.length, 0);
});
