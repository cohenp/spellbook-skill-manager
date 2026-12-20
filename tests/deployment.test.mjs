import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spellbook } from "../dist/main/spellbook.js";
import { observeSkill } from "../dist/main/codex.js";

function fixture(t, observe = async (_root, path) => ({ status: existsSync(path) ? "verified" : "absent", detail: "Test discovery" })) {
  const root = mkdtempSync(join(tmpdir(), "spellbook-slice-"));
  const data = join(root, "spellbook");
  const source = join(root, "source");
  const projectA = join(root, "Project A");
  const projectB = join(root, "Project B");
  for (const folder of [join(source, "references"), projectA, projectB]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(source, "SKILL.md"), "---\nname: review-checklist\ndescription: Review a sample change.\n---\n\nSample instructions.\n");
  writeFileSync(join(source, "references", "checklist.md"), "Inert reference.\n");
  let app = new Spellbook(data, observe);
  t.after(() => { app.close(); rmSync(root, { recursive: true, force: true }); });
  const skill = app.importSkill(source);
  const a = app.addProject(projectA);
  const b = app.addProject(projectB);
  const target = project => join(project.root, ".agents", "skills", skill.name);
  return {
    get app() { return app; },
    restart() { app.close(); app = new Spellbook(data, observe); },
    skill, a, b, target, source, data, root,
  };
}

test("library, assignment, review, apply and undo are distinct and survive restart", async t => {
  const f = fixture(t);
  assert.equal(existsSync(f.target(f.a)), false);
  assert.deepEqual(f.skill.files, ["references/checklist.md", "SKILL.md"]);
  f.app.assign(f.skill.id, f.a.id);
  const review = f.app.preview(f.skill.id, f.a.id);
  assert.equal(existsSync(f.target(f.a)), false);
  const applied = await f.app.apply(review.token);
  assert.equal(applied.observation.status, "verified");
  assert.equal(readFileSync(join(f.target(f.a), "references", "checklist.md"), "utf8"), "Inert reference.\n");
  assert.equal(existsSync(f.target(f.b)), false);
  f.restart();
  assert.equal(f.app.view().deployments[0].id, applied.id);
  assert.equal(f.app.view().assignments.length, 1);
  await f.app.undo(applied.id);
  assert.equal(existsSync(f.target(f.a)), false);
  assert.equal(existsSync(f.target(f.b)), false);
  assert.equal(f.app.view().assignments.length, 1);
  assert.equal(f.app.view().skills.length, 1);
  f.restart();
  assert.equal(f.app.view().deployments[0].state, "undone");
});

test("unassign changes intent only and invalidates an outstanding review", async t => {
  const f = fixture(t);
  f.app.assign(f.skill.id, f.a.id);
  const stale = f.app.preview(f.skill.id, f.a.id);
  f.app.unassign(f.skill.id, f.a.id);
  await assert.rejects(f.app.apply(stale.token), /assignment/i);
  assert.equal(existsSync(f.target(f.a)), false);
  f.app.assign(f.skill.id, f.a.id);
  await f.app.apply(f.app.preview(f.skill.id, f.a.id).token);
  f.app.unassign(f.skill.id, f.a.id);
  assert.equal(f.app.view().assignments.length, 0);
  assert(existsSync(f.target(f.a)));
});

test("external destinations are protected before review and after a review goes stale", async t => {
  const f = fixture(t);
  f.app.assign(f.skill.id, f.a.id);
  const review = f.app.preview(f.skill.id, f.a.id);
  mkdirSync(f.target(f.a), { recursive: true });
  writeFileSync(join(f.target(f.a), "SKILL.md"), "External files");
  await assert.rejects(f.app.apply(review.token), /already exists/i);
  assert.throws(() => f.app.preview(f.skill.id, f.a.id), /already exists/i);
  assert.equal(readFileSync(join(f.target(f.a), "SKILL.md"), "utf8"), "External files");
  assert.equal(f.app.view().deployments.length, 0);
});

test("undo preserves outside edits and refuses a deployment with a missing ownership marker", async t => {
  for (const tamper of ["edit", "marker"]) await t.test(tamper, async t => {
    const f = fixture(t);
    f.app.assign(f.skill.id, f.a.id);
    const deployed = await f.app.apply(f.app.preview(f.skill.id, f.a.id).token);
    if (tamper === "edit") writeFileSync(join(f.target(f.a), "SKILL.md"), "External edit");
    else unlinkSync(join(f.target(f.a), ".spellbook-deployment.json"));
    assert.equal(f.app.view().deployments[0].conflict, true);
    await assert.rejects(f.app.undo(deployed.id), /ownership|changed/i);
    assert(existsSync(join(f.target(f.a), "SKILL.md")));
  });
});

test("native verification failure is reported as unknown and preserves a reversible deployment", async t => {
  const f = fixture(t, async () => { throw new Error("Codex unavailable"); });
  f.app.assign(f.skill.id, f.a.id);
  const deployment = await f.app.apply(f.app.preview(f.skill.id, f.a.id).token);
  assert.equal(deployment.observation.status, "unknown");
  assert(existsSync(f.target(f.a)));
  await f.app.undo(deployment.id);
  assert.equal(existsSync(f.target(f.a)), false);
});

test("installed Codex discovers only the deployed project and detects undo", {
  skip: process.env.SPELLBOOK_TEST_NATIVE !== "1",
  timeout: 90_000,
}, async t => {
  const f = fixture(t, observeSkill);
  const previousHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(f.root, "codex-home");
  mkdirSync(process.env.CODEX_HOME);
  t.after(() => {
    if (previousHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousHome;
  });
  const target = join(f.target(f.a), "SKILL.md");
  assert.equal((await observeSkill(f.a.root, target)).status, "absent");
  f.app.assign(f.skill.id, f.a.id);
  const deployment = await f.app.apply(f.app.preview(f.skill.id, f.a.id).token);
  assert.equal(deployment.observation.status, "verified", deployment.observation.detail);
  assert.equal((await observeSkill(f.b.root, target)).status, "absent");
  assert.equal((await observeSkill(f.b.root, join(f.target(f.b), "SKILL.md"))).status, "absent");
  f.restart();
  assert.equal(f.app.view().deployments[0].observation.status, "verified");
  const undone = await f.app.undo(deployment.id);
  assert.equal(undone.observation.status, "absent", undone.observation.detail);
  assert.equal(f.app.view().assignments.length, 1);
});
