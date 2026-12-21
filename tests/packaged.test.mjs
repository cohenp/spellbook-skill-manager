import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { _electron, chromium } from "playwright-core";
import { listInstalledPlugins, observeSkill } from "../dist/main/codex.js";
import { inspectPluginBundle, readBundledSkill } from "../dist/main/plugin-bundle.js";
import { Spellbook } from "../dist/main/spellbook.js";

const browserPath = process.env.SPELLBOOK_TEST_CHROME;
test(`${browserPath ? "Browser renderer and real deployment service" : "Windows package"} edit the library and deploy or remove in one workflow`, { timeout: 170_000 }, async () => {
  const executablePath = resolve("release/Spellbook-win32-x64/Spellbook.exe");
  if (!browserPath) assert.ok(existsSync(executablePath), "Build the Windows package first with npm run package:win");
  const sandbox = mkdtempSync(join(tmpdir(), "spellbook-acceptance-"));
  let close;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    const root = realpathSync(sandbox);
    const source = join(root, "source");
    const a = join(root, "Project A");
    const b = join(root, "Project B");
    const home = join(root, "codex-home");
    for (const directory of [source, a, b, home]) mkdirSync(directory);
    mkdirSync(join(source, "references"));
    mkdirSync(join(source, "commands"));
    const name = "spellbook-isolation-fixture";
    const sourceText = "---\nname: " + name + "\ndescription: Inert Spellbook test skill.\n---\nAcceptance fixture only.\n";
    writeFileSync(join(source, "SKILL.md"), sourceText);
    writeFileSync(join(source, "references", "example.txt"), "Supporting file");
    writeFileSync(join(source, "commands", "brief.md"), "Sample brief command.");
    writeFileSync(join(source, "commands", "review.md"), "Sample review command.");
    process.env.CODEX_HOME = home;
    const market = join(root, "fixture-marketplace");
    const catalog = join(market, ".agents", "plugins");
    const manifest = join(market, "plugin", ".codex-plugin");
    mkdirSync(catalog, { recursive: true });
    mkdirSync(manifest, { recursive: true });
    writeFileSync(join(catalog, "marketplace.json"), JSON.stringify({
      name: "spellbook-test", plugins: [{ name: "fixture-helper", source: { source: "local", path: "./plugin" } }],
    }));
    writeFileSync(join(manifest, "plugin.json"), JSON.stringify({
      name: "fixture-helper", version: "1.0.0", description: "Test fixture",
      interface: { displayName: "Fixture helper", shortDescription: "Test fixture" },
      skills: "./skills/", mcpServers: "./.mcp.json",
    }));
    writeFileSync(join(market, "plugin", ".mcp.json"), JSON.stringify({ mcpServers: { "fixture-docs": { url: "http://127.0.0.1:1/mcp" } } }));
    for (const skill of ["brief-fixture", "review-fixture"]) {
      const folder = join(market, "plugin", "skills", skill);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "SKILL.md"), "---\nname: " + skill + "\ndescription: Inert bundled skill.\n---\nBundled skill test content.\n");
    }
    const native = (...args) => execFileSync(process.env.SPELLBOOK_CODEX_PATH || "codex.exe", args, {
      cwd: market, timeout: 15_000, windowsHide: true,
    });
    native("plugin", "marketplace", "add", ".");
    native("plugin", "add", "fixture-helper@spellbook-test");
    const target = join(a, ".agents", "skills", name, "SKILL.md");
    const other = join(b, ".agents", "skills", name, "SKILL.md");
    const dataRoot = join(root, "app-data");
    const folders = [source, a, b];
    const launch = async () => {
      let page;
      if (browserPath) {
        // Standard browser test for the built renderer, with the real service in the test process.
        // The bridge is injected only in this isolated browser context.
        const browser = await chromium.launch({ executablePath: browserPath, headless: true });
        const service = new Spellbook(dataRoot, observeSkill, home);
        const server = createServer((request, response) => {
          const path = request.url === "/" ? "index.html" : request.url?.slice(1);
          if (!path || !/^(?:index\.html|assets\/[\w-]+\.(?:js|css))$/.test(path)) {
            response.writeHead(404).end();
            return;
          }
          const type = path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : "text/html";
          response.writeHead(200, { "Content-Type": type }).end(readFileSync(join("dist", "renderer", path)));
        });
        close = async () => {
          await browser.close();
          await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
          service.close();
        };
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
        const actions = {
          view: () => service.view(),
          prepareDemo: () => service.prepareDemo(readFileSync("demo/spellbook-demo-check/SKILL.md")),
          importSkill: () => service.importSkill(folders.shift()),
          addProject: () => service.addProject(folders.shift()),
          listPlugins: () => listInstalledPlugins(),
          inspectPlugin: (...args) => inspectPluginBundle(...args),
          readPluginSkill: (...args) => readBundledSkill(...args),
          setPluginEnabled: async (pluginId, enabled) => ({
            pluginId, enabled, verified: false, detail: "Browser test stub.",
          }),
          previewLoadout: async (loadoutId, projectId) => {
            const installed = await listInstalledPlugins().then(inv => inv.plugins).catch(() => undefined);
            return service.previewLoadout(loadoutId, projectId, installed);
          },
          applyLoadout: (token, enablePlugins) => service.applyLoadout(token, enablePlugins),
          openInCodex: async request => ({
            launched: false, method: "clipboard", promptCopied: Boolean(request?.prompt), detail: "Browser test stub.",
          }),
          scanKnownSkills: async () => ({ roots: [], skills: [] }),
          scanFolderForSkills: async () => null,
          previewDiscoveredSkill: async () => "",
          bulkImportSkills: folders => service.bulkImportSkills(folders),
          searchMarketplace: async () => [],
          previewMarketplaceSkill: async () => { throw new Error("Marketplace preview is unavailable in this test."); },
          installMarketplaceSkill: async () => { throw new Error("Marketplace install is unavailable in this test."); },
          listMcpServers: async () => ({ servers: [], source: "config-fallback" }),
          inspectMcpTools: async () => ({ tools: [], detail: "Browser test stub." }),
          setMcpServerEnabled: async (name, enabled) => ({ name, enabled, detail: "Browser test stub." }),
          addMcpServer: async () => { throw new Error("MCP add is unavailable in this test."); },
          removeMcpServer: async name => ({ name, detail: "Browser test stub." }),
        };
        for (const key of ["documents", "saveMetadata", "saveSkill", "uninstall", "addToLoadout",
          "removeFromLoadout", "createLoadout", "addPluginToLoadout", "removePluginFromLoadout",
          "assignPluginToProject", "removePluginFromProject", "preview", "apply", "remove", "inspect"]) {
          actions[key] = service[key].bind(service);
        }
        page = await browser.newPage();
        await page.exposeBinding("spellbookTestAction", (_source, key, args) => actions[key](...args));
        await page.addInitScript(keys => {
          window.spellbook = Object.fromEntries(keys.map(key => [key, (...args) => window.spellbookTestAction(key, args)]));
        }, Object.keys(actions));
        await page.goto(`http://127.0.0.1:${server.address().port}/`);
      } else {
        const desktop = await _electron.launch({
          executablePath,
          env: { ...process.env, SPELLBOOK_DATA_DIR: dataRoot },
          timeout: 30_000,
        });
        close = () => desktop.close();
        page = await desktop.firstWindow();
        await desktop.evaluate(({ dialog }, paths) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.shift()] });
        }, folders);
      }
      page.setDefaultTimeout(27_000);
      await page.getByRole("heading", { name: "Skill library" }).waitFor();
      return page;
    };
    let page = await launch();
    const button = name => page.getByRole("button", { name, exact: true });
    const text = value => page.getByText(value, { exact: true });
    const projects = () => button("Projects").click();
    const library = () => button("Skill library").click();
    const project = async label => {
      await projects();
      await page.getByRole("button", { name: new RegExp(label) }).click();
    };

    await button("Set up demo").click();
    await text("Library only").waitFor();
    await text("spellbook-demo-check").first().waitFor();
    assert.equal(await page.getByLabel("Deployment project").locator("option:checked").textContent(), "Spellbook Test Project");
    assert.equal(existsSync(join(root, "app-data", "demo", "Spellbook Test Project", ".agents")), false);
    await library();

    await button("Import skill folder").click();
    await page.getByRole("heading", { name }).waitFor();
    await page.getByLabel("Category", { exact: true }).selectOption("Testing");
    await page.getByLabel("Tags, separated by commas").fill("fixture, local test");
    await page.getByLabel("Rating", { exact: true }).selectOption("4");
    await page.getByLabel("Source URL").fill("https://github.com/example/checklist");
    await button("Save details").click();
    await text("Skill details saved.").waitFor();
    await button("Add to loadout").click();
    await page.getByLabel("New loadout name").fill("Acceptance");
    await button("Add skill").click();
    await text("Acceptance").waitFor();
    await button("Plugins").click();
    await page.getByRole("button", { name: /Fixture helper/ }).click();
    await page.getByRole("heading", { name: "Fixture helper", exact: true }).waitFor();
    await text("Enabled in Codex").waitFor();
    await text("Test fixture").waitFor();
    await button("brief-fixture").click();
    await page.getByRole("dialog", { name: "brief-fixture" }).getByText(/Bundled skill test content/).waitFor();
    await button("Close").click();
    await button("review-fixture").waitFor();
    await text("fixture-docs").waitFor();
    await button("Add to loadout").click();
    await page.getByLabel("Choose loadout").selectOption({ label: "Acceptance" });
    await button("Add plugin").click();
    await button("Acceptance").click();
    await text("Fixture helper").waitFor();
    await page.getByRole("button", { name, exact: true }).click();
    await button("Edit SKILL.md").click();
    await page.getByLabel("SKILL.md", { exact: true }).fill(sourceText + "Edited in the app.\n");
    await button("Save skill").click();
    await text("Library copy saved.").waitFor();
    await text("Package commands").click();
    await text("commands/brief.md").waitFor();
    await text("commands/review.md").waitFor();
    assert.equal(readFileSync(join(source, "SKILL.md"), "utf8"), sourceText);
    await projects();
    await button("Add project").click();
    await page.getByRole("heading", { name: "Project A" }).waitFor();
    await projects();
    await button("Add project").click();
    await page.getByRole("heading", { name: "Project B" }).waitFor();
    await project("Project A");
    await page.getByLabel("Skill to deploy").selectOption({ label: name });
    assert.equal(existsSync(target), false);
    assert.equal((await observeSkill(a, target)).status, "absent");
    await button("Deploy skill").click();
    await page.getByRole("dialog", { name: "Confirm deployment" }).waitFor();
    assert.equal(existsSync(target), false);
    await button("Deploy").click();
    await text("✓ Deployed").waitFor();
    assert.equal(readFileSync(target, "utf8"), sourceText + "Edited in the app.\n");
    assert.equal(readFileSync(join(a, ".agents", "skills", name, "references", "example.txt"), "utf8"), "Supporting file");
    assert.equal(existsSync(other), false);
    assert.equal((await observeSkill(a, target)).status, "verified");
    assert.equal((await observeSkill(b, target)).status, "absent");
    assert.equal((await observeSkill(b, other)).status, "absent");
    await project("Project B");
    await text("No skills deployed through Spellbook.").waitFor();

    await close();
    close = undefined;
    page = await launch();
    await button("Loadouts").click();
    await page.getByRole("button", { name: /Acceptance/ }).click();
    await text("Fixture helper").waitFor();
    native("plugin", "remove", "fixture-helper@spellbook-test");
    await button("Refresh plugins").click();
    await text("Missing in Codex").waitFor();
    await project("Project A");
    await text("✓ Deployed").waitFor();
    await button("Remove").click();
    await text("No skills deployed through Spellbook.").waitFor();
    assert.equal(existsSync(target), false);
    assert.equal((await observeSkill(a, target)).status, "absent");
    assert.equal(readFileSync(join(source, "SKILL.md"), "utf8"), sourceText);

    mkdirSync(join(a, ".agents", "skills", name));
    const outsideText = "External copy. Leave in place.";
    writeFileSync(target, outsideText);
    await page.getByLabel("Skill to deploy").selectOption({ label: name });
    await button("Deploy skill").click();
    await page.getByRole("alert").filter({ hasText: "A skill folder already exists" }).waitFor();
    assert.equal(readFileSync(target, "utf8"), outsideText);
    rmSync(target);
    rmSync(join(a, ".agents", "skills", name), { recursive: true });
    await button("Deploy skill").click();
    await button("Deploy").click();
    await text("✓ Deployed").waitFor();
    writeFileSync(target, outsideText);
    await button("Remove").click();
    await page.getByRole("alert").filter({ hasText: "ownership" }).waitFor();
    await text("Files changed").waitFor();
    assert.equal(readFileSync(target, "utf8"), outsideText);

    await project("Project B");
    await page.getByLabel("Skill to deploy").selectOption({ label: "spellbook-demo-check" });
    await button("Deploy skill").click();
    await button("Deploy").click();
    await text("✓ Deployed").waitFor();
    const demoProjectCopy = join(b, ".agents", "skills", "spellbook-demo-check", "SKILL.md");
    assert.equal(existsSync(demoProjectCopy), true);
    await library();
    await page.locator(".eyeline").getByText("Testing", { exact: true }).waitFor();
    const toggle = page.getByRole("switch", { name: "Global deployment for spellbook-demo-check" });
    await toggle.click();
    await page.getByRole("dialog").getByText(/replace the project copies/).waitFor();
    await button("Deploy").click();
    await page.getByRole("status").filter({ hasText: "The project copies were replaced" }).waitFor();
    assert.equal(existsSync(demoProjectCopy), false);
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    await project("Project B");
    await text("Inherited globally").waitFor();
    await library();
    await toggle.click();
    await button("Remove globally").click();
    await page.getByRole("status").filter({ hasText: "Deployment removed." }).waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
  } finally {
    if (close) await close();
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousCodexHome;
    rmSync(sandbox, { recursive: true, force: true, maxRetries: 5 });
  }
});
