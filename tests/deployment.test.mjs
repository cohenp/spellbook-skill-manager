import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Spellbook } from "../dist/main/spellbook.js";
import { observeSkill } from "../dist/main/codex.js";
import { globalScope } from "../dist/shared/contracts.js";

const skillText = "---\nname: review-checklist\ndescription: Review a sample change.\n---\n\nSample instructions.\n";

function fixture(t, observe = async (_root, path) => ({ status: existsSync(path) ? "verified" : "absent", detail: "Test discovery" })) {
  const root = mkdtempSync(join(tmpdir(), "spellbook-slice-"));
  const data = join(root, "spellbook");
  const codexHome = join(root, "codex-home");
  const source = join(root, "source");
  const projectA = join(root, "Project A");
  const projectB = join(root, "Project B");
  for (const folder of [join(source, "references"), join(source, "commands"), projectA, projectB]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(source, "SKILL.md"), skillText);
  writeFileSync(join(source, "README.md"), "Background.");
  writeFileSync(join(source, "commands", "review.md"), "Review command.");
  writeFileSync(join(source, "references", "checklist.md"), "Inert reference.\n");
  let app = new Spellbook(data, observe, codexHome);
  t.after(() => { app.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });
  const skill = app.importSkill(source);
  const a = app.addProject(projectA);
  const b = app.addProject(projectB);
  return {
    get app() { return app; },
    restart() { app.close(); app = new Spellbook(data, observe, codexHome); },
    skill, a, b, source, data, root, codexHome,
    target: project => join(project.root, ".agents", "skills", skill.name),
    deploy: projectId => app.apply(app.preview(skill.id, projectId).token),
  };
}

test("review leaves the project untouched, and deployment and removal persist across restart", async t => {
  const f = fixture(t);
  const review = f.app.preview(f.skill.id, f.a.id);
  assert.equal(existsSync(f.target(f.a)), false);
  const applied = await f.app.apply(review.token);
  assert.equal(applied.observation.status, "verified");
  assert.equal(readFileSync(join(f.target(f.a), "references", "checklist.md"), "utf8"), "Inert reference.\n");
  assert.equal(existsSync(f.target(f.b)), false);
  f.restart();
  assert.equal(f.app.view().deployments[0].id, applied.id);
  assert.equal((await f.app.remove(applied.id)).observation.status, "absent");
  f.restart();
  assert.equal(existsSync(f.target(f.a)), false);
  assert.deepEqual(f.app.view().deployments, []);
  assert.equal(f.app.view().skills.length, 1);
  const db = new DatabaseSync(join(f.data, "spellbook.sqlite"), { readOnly: true });
  assert.equal(db.prepare("SELECT count(*) AS count FROM assignments").get().count, 0);
  db.close();
});

test("external destinations are protected at review and when a review goes stale", async t => {
  const f = fixture(t);
  const review = f.app.preview(f.skill.id, f.a.id);
  mkdirSync(f.target(f.a), { recursive: true });
  writeFileSync(join(f.target(f.a), "SKILL.md"), "External files");
  await assert.rejects(f.app.apply(review.token), /already exists/i);
  assert.throws(() => f.app.preview(f.skill.id, f.a.id), /already exists/i);
  assert.equal(readFileSync(join(f.target(f.a), "SKILL.md"), "utf8"), "External files");
});

test("removal preserves outside edits and refuses a missing ownership marker", async t => {
  for (const tamper of ["edit", "marker"]) await t.test(tamper, async t => {
    const f = fixture(t);
    const deployed = await f.deploy(f.a.id);
    if (tamper === "edit") writeFileSync(join(f.target(f.a), "SKILL.md"), "External edit");
    else unlinkSync(join(f.target(f.a), ".spellbook-deployment.json"));
    assert.equal(f.app.inspect(deployed.id).conflict, true);
    await assert.rejects(f.app.remove(deployed.id), /ownership|changed/i);
    assert(existsSync(join(f.target(f.a), "SKILL.md")));
  });
});

test("unavailable native verification is reported without losing deployment ownership", async t => {
  const f = fixture(t, async () => { throw new Error("Codex unavailable"); });
  const deployment = await f.deploy(f.a.id);
  assert.equal(deployment.observation.status, "unknown");
  await f.app.remove(deployment.id);
  assert.equal(existsSync(f.target(f.a)), false);
});

test("library metadata, documentation, editing, and loadouts survive restart", async t => {
  const f = fixture(t);
  assert.deepEqual(f.app.documents(f.skill.id), { skill: skillText, readme: "Background.", commands: ["commands/review.md"] });
  f.app.saveMetadata(f.skill.id, { category: "Development", rating: 4, tags: ["review", "review"], sourceUrl: "https://github.com/example/skills" });
  f.app.addToLoadout(f.skill.id, null, "Release prep");
  const review = f.app.preview(f.skill.id, f.a.id);
  assert.throws(() => f.app.saveSkill(f.skill.id, "# Missing front matter"), /front matter/i);
  const edited = skillText.replace("Review a sample change.", "Review with a checklist.");
  f.app.saveSkill(f.skill.id, edited);
  await assert.rejects(f.app.apply(review.token), /library copy changed/i);
  f.restart();
  assert.equal(f.app.view().skills[0].rating, 4);
  assert.deepEqual(f.app.view().skills[0].tags, ["review"]);
  assert.equal(f.app.view().skills[0].description, "Review with a checklist.");
  assert.equal(readFileSync(join(f.source, "SKILL.md"), "utf8"), skillText);
  assert.deepEqual(f.app.view().loadouts[0].skillIds, [f.skill.id]);
  const applied = await f.deploy(f.a.id);
  assert.throws(() => f.app.uninstall(f.skill.id), /remove the skill/i);
  await f.app.remove(applied.id);
  f.app.uninstall(f.skill.id);
  assert.deepEqual(f.app.view().skills, []);
  assert.deepEqual(f.app.view().loadouts[0].skillIds, []);
  assert.equal(readFileSync(join(f.source, "SKILL.md"), "utf8"), skillText);
});

test("global deployment uses the Codex home, protects duplicates, and removes only its copy", async t => {
  const f = fixture(t);
  const review = f.app.preview(f.skill.id, globalScope);
  assert.equal(existsSync(f.codexHome), false);
  const global = await f.app.apply(review.token);
  assert.equal(global.destination, join(f.codexHome, "skills", f.skill.name));
  assert.equal(existsSync(f.target(f.a)), false);
  assert.throws(() => f.app.preview(f.skill.id, f.a.id), /switching/i);
  assert.equal(f.app.view().projects.length, 2);
  await f.app.remove(global.id);
  assert.equal(existsSync(global.destination), false);
  assert.equal(existsSync(join(f.source, "SKILL.md")), true);
});

test("installed Codex discovers project and global deployments, then stops listing removed copies", {
  skip: process.env.SPELLBOOK_TEST_NATIVE !== "1", timeout: 90_000,
}, async t => {
  const f = fixture(t, observeSkill);
  const previousHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = f.codexHome;
  mkdirSync(f.codexHome);
  t.after(() => {
    if (previousHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousHome;
  });
  const target = join(f.target(f.a), "SKILL.md");
  assert.equal((await observeSkill(f.a.root, target)).status, "absent");
  const project = await f.deploy(f.a.id);
  assert.equal(project.observation.status, "verified", project.observation.detail);
  assert.equal((await observeSkill(f.b.root, target)).status, "absent");
  assert.equal((await f.app.remove(project.id)).observation.status, "absent");
  const worldwide = await f.deploy(globalScope);
  const globalFile = join(worldwide.destination, "SKILL.md");
  assert.equal((await observeSkill(f.a.root, globalFile)).status, "verified");
  assert.equal((await observeSkill(f.b.root, globalFile)).status, "verified");
  await f.app.remove(worldwide.id);
  assert.equal((await observeSkill(f.b.root, globalFile)).status, "absent");
});
