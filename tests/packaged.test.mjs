import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { _electron } from "playwright-core";
import { observeSkill } from "../dist/main/codex.js";

test("Windows package deploys to one Codex project, persists, undoes and protects external changes", { timeout: 150_000 }, async () => {
  const executablePath = resolve("release/Spellbook-win32-x64/Spellbook.exe");
  assert.ok(existsSync(executablePath), "Build the Windows package first with npm run package:win");
  const sandbox = mkdtempSync(join(tmpdir(), "spellbook-acceptance-"));
  let desktop;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    const root = realpathSync(sandbox);
    const source = join(root, "source");
    const a = join(root, "Project A");
    const b = join(root, "Project B");
    const home = join(root, "codex-home");
    for (const directory of [source, a, b, home]) mkdirSync(directory);
    mkdirSync(join(source, "references"));
    const name = "spellbook-isolation-fixture";
    const sourceText = "---\nname: " + name + "\ndescription: Inert Spellbook test skill.\n---\nAcceptance fixture only.\n";
    writeFileSync(join(source, "SKILL.md"), sourceText);
    writeFileSync(join(source, "references", "example.txt"), "Supporting file");
    process.env.CODEX_HOME = home;
    const target = join(a, ".agents", "skills", name, "SKILL.md");
    const other = join(b, ".agents", "skills", name, "SKILL.md");
    const launch = async () => {
      desktop = await _electron.launch({
        executablePath,
        env: { ...process.env, SPELLBOOK_DATA_DIR: join(root, "app-data") },
        timeout: 30_000,
      });
      const page = await desktop.firstWindow();
      page.setDefaultTimeout(27_000);
      await page.getByRole("heading", { name: "Skill library" }).waitFor();
      return page;
    };
    let page = await launch();
    const button = name => page.getByRole("button", { name, exact: true });
    const text = value => page.getByText(value, { exact: true });
    const choose = label => page.getByLabel("Project", { exact: true }).selectOption({ label });

    // Supply isolated folder choices to the native chooser while exercising the real UI and IPC.
    await desktop.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.shift()] });
    }, [source, a, b]);
    await button("Import skill folder").click();
    await text(name).first().waitFor();
    await button("Add project").click();
    await page.getByRole("option", { name: "Project A" }).waitFor({ state: "attached" });
    await button("Add project").click();
    await page.getByRole("option", { name: "Project B" }).waitFor({ state: "attached" });
    await choose("Project A");
    await button("Assign skill").click();
    await text("Assigned").waitFor();
    assert.equal(existsSync(target), false);
    assert.equal((await observeSkill(a, target)).status, "absent");
    await button("Review deployment").click();
    await text("references/example.txt").waitFor();
    assert.equal(existsSync(target), false);
    await button("Apply deployment").click();
    await text("Verified").waitFor();
    assert.equal(readFileSync(target, "utf8"), sourceText);
    assert.equal(readFileSync(join(a, ".agents", "skills", name, "references", "example.txt"), "utf8"), "Supporting file");
    assert.equal(existsSync(other), false);
    assert.equal((await observeSkill(a, target)).status, "verified");
    assert.equal((await observeSkill(b, target)).status, "absent");
    assert.equal((await observeSkill(b, other)).status, "absent");
    await choose("Project B");
    await text("Library only").waitFor();

    await desktop.close();
    desktop = undefined;
    page = await launch();
    await choose("Project A");
    await text("Assigned").waitFor();
    await text("Verified").waitFor();
    await button("Undo deployment").click();
    await text("Undone").waitFor();
    await text("Assigned").waitFor();
    assert.equal(existsSync(target), false);
    assert.equal((await observeSkill(a, target)).status, "absent");
    assert.equal(readFileSync(join(source, "SKILL.md"), "utf8"), sourceText);

    mkdirSync(join(a, ".agents", "skills", name));
    const outsideText = "External copy. Leave in place.";
    writeFileSync(target, outsideText);
    await button("Review deployment").click();
    await page.getByRole("alert").filter({ hasText: "A skill folder already exists" }).waitFor();
    assert.equal(readFileSync(target, "utf8"), outsideText);
    rmSync(target);
    rmSync(join(a, ".agents", "skills", name), { recursive: true });
    await button("Review deployment").click();
    await button("Apply deployment").click();
    await text("Verified").waitFor();
    writeFileSync(target, outsideText);
    await button("Refresh status").click();
    await text("Conflict").waitFor();
    assert.equal(await button("Undo deployment").isDisabled(), true);
    assert.equal(readFileSync(target, "utf8"), outsideText);
    await button("Unassign skill").click();
    await text("Not assigned").waitFor();
    assert.equal(readFileSync(target, "utf8"), outsideText);
  } finally {
    if (desktop) await desktop.close();
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousCodexHome;
    rmSync(sandbox, { recursive: true, force: true, maxRetries: 5 });
  }
});
