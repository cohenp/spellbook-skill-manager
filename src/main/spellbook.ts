import { randomUUID } from "node:crypto";
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { globalScope, skillCategories } from "../shared/contracts.js";
import type { Deployment, Loadout, LoadoutPlugin, Observation, Project, Review, Skill, SkillMetadata, View } from "../shared/contracts.js";
import { entryAt, fileNames, ownershipFile, parseSkillMetadata, plainDirectory, readPackage, samePath, writePackage } from "./packages.js";

export type Observe = (projectRoot: string, skillPath: string) => Promise<Observation>;
type SkillRow = Omit<Skill, keyof SkillMetadata | "files"> & { files: string; metadata: string | null };
type DeploymentRow = Omit<Deployment, "observation" | "conflict"> & { observation: string; digest: string };
type ApprovedReview = Review & { digest: string };

const schema = (
  "PRAGMA foreign_keys = ON;" +
  "CREATE TABLE IF NOT EXISTS skills (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, source TEXT NOT NULL UNIQUE, files TEXT NOT NULL);" +
  "CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, root TEXT NOT NULL UNIQUE COLLATE NOCASE);" +
  "CREATE TABLE IF NOT EXISTS assignments (skillId TEXT NOT NULL REFERENCES skills(id), projectId TEXT NOT NULL REFERENCES projects(id), PRIMARY KEY(skillId, projectId));" +
  "CREATE TABLE IF NOT EXISTS deployments (id TEXT PRIMARY KEY, skillId TEXT NOT NULL REFERENCES skills(id), projectId TEXT NOT NULL REFERENCES projects(id)," +
  "destination TEXT NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL, observation TEXT NOT NULL);" +
  "CREATE UNIQUE INDEX IF NOT EXISTS active_deployment ON deployments(skillId, projectId) WHERE state IN ('applying','applied','undoing');" +
  "CREATE TABLE IF NOT EXISTS skill_metadata (skillId TEXT PRIMARY KEY REFERENCES skills(id) ON DELETE CASCADE, data TEXT NOT NULL);" +
  "CREATE TABLE IF NOT EXISTS loadouts (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE);" +
  "CREATE TABLE IF NOT EXISTS loadout_skills (loadoutId TEXT NOT NULL REFERENCES loadouts(id), skillId TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE, PRIMARY KEY(loadoutId, skillId));" +
  "CREATE TABLE IF NOT EXISTS loadout_plugins (loadoutId TEXT NOT NULL REFERENCES loadouts(id) ON DELETE CASCADE, pluginId TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY(loadoutId, pluginId));"
);

const unknown = (detail: string): Observation => ({ status: "unknown", detail });
const rowOrder = " ORDER BY rowid DESC";
const skillQuery = "SELECT s.*, m.data AS metadata FROM skills s LEFT JOIN skill_metadata m ON m.skillId = s.id";
const defaultMetadata: SkillMetadata = { category: "", tags: [], rating: 0, sourceUrl: "" };

function unpackSkill({ files, metadata, ...row }: SkillRow): Skill {
  return { ...row, ...defaultMetadata, ...(metadata ? JSON.parse(metadata) as SkillMetadata : {}), files: JSON.parse(files) as string[] };
}

export class Spellbook {
  private readonly db: DatabaseSync;
  private readonly library: string;
  private readonly dataRoot: string;
  private readonly reviews = new Map<string, ApprovedReview>();

  constructor(dataDir: string, private readonly observe: Observe,
    private readonly codexHome = resolve(process.env.CODEX_HOME || join(homedir(), ".codex"))) {
    mkdirSync(dataDir, { recursive: true });
    const dataRoot = realpathSync(dataDir);
    this.dataRoot = dataRoot;
    this.library = join(dataRoot, "library");
    if (!entryAt(this.library)) mkdirSync(this.library);
    plainDirectory(this.library);
    this.db = new DatabaseSync(join(dataRoot, "spellbook.sqlite"));
    this.db.exec(schema);
    this.recoverInterruptedActions();
  }

  close() { this.db.close(); }

  prepareDemo(contents: Buffer) {
    const demo = join(this.dataRoot, "demo");
    const source = join(demo, "spellbook-demo-check");
    const projectFolder = join(demo, "Spellbook Test Project");
    for (const folder of [demo, source, projectFolder]) {
      if (!entryAt(folder)) mkdirSync(folder);
      plainDirectory(folder);
    }
    const skillFile = join(source, "SKILL.md");
    if (!entryAt(skillFile)) writeFileSync(skillFile, contents, { flag: "wx" });
    const existing = this.db.prepare("SELECT id FROM skills WHERE source = ? COLLATE NOCASE").get(source) as { id: string } | undefined;
    return { skill: existing ? this.skill(existing.id) : this.importSkill(source), project: this.addProject(projectFolder) };
  }

  private skill(id: string): Skill {
    const row = this.db.prepare(skillQuery + " WHERE s.id = ?").get(id) as SkillRow | undefined;
    if (!row) throw new Error("The skill is no longer in the library.");
    return unpackSkill(row);
  }

  private project(id: string): Project {
    if (id === globalScope) return { id, name: "All projects", root: this.codexHome };
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as Project | undefined;
    if (!row) throw new Error("The project is no longer in Spellbook.");
    return row;
  }

  private deployment(id: string): DeploymentRow {
    const row = this.db.prepare("SELECT * FROM deployments WHERE id = ?").get(id) as DeploymentRow | undefined;
    if (!row) throw new Error("No Spellbook deployment matches this action.");
    return row;
  }

  importSkill(folder: string): Skill {
    if (lstatSync(folder).isSymbolicLink()) throw new Error("Import the skill folder itself instead of a filesystem link.");
    const source = realpathSync(folder);
    const duplicate = this.db.prepare("SELECT id FROM skills WHERE source = ? COLLATE NOCASE").get(source);
    if (duplicate) throw new Error("This folder is already in the library.");
    const pack = readPackage(source);
    const id = randomUUID();
    const files = fileNames(pack);
    const target = join(this.library, id);
    try {
      writePackage(target, pack);
      this.db.prepare("INSERT INTO skills VALUES (?, ?, ?, ?, ?)").run(id, pack.name, pack.description, source, JSON.stringify(files));
    } catch (error) {
      rmSync(target, { recursive: true, force: true });
      throw error;
    }
    return this.skill(id);
  }

  addProject(folder: string): Project {
    if (lstatSync(folder).isSymbolicLink()) throw new Error("Choose the actual project folder instead of a filesystem link.");
    const root = realpathSync(folder);
    plainDirectory(root);
    if (samePath(root, this.codexHome)) throw new Error("Choose a project folder. The Codex home is reserved for global deployment.");
    const existing = this.db.prepare("SELECT * FROM projects WHERE root = ?").get(root) as Project | undefined;
    if (existing) return existing;
    const project = { id: randomUUID(), name: basename(root) || root, root };
    this.db.prepare("INSERT INTO projects VALUES (?, ?, ?)").run(project.id, project.name, root);
    return project;
  }

  documents(skillId: string) {
    this.skill(skillId);
    const { files } = readPackage(join(this.library, skillId));
    return {
      skill: files.find(file => file.name === "SKILL.md")!.bytes.toString("utf8"),
      readme: files.find(file => /^readme(?:\.md|\.txt)?$/iu.test(file.name))?.bytes.toString("utf8") ?? null,
      commands: files.filter(file => /^commands\/.+\.md$/iu.test(file.name)).map(file => file.name),
    };
  }

  saveMetadata(skillId: string, input: SkillMetadata) {
    const current = this.skill(skillId);
    if (!input || typeof input.category !== "string" || input.category.length > 60 ||
        typeof input.sourceUrl !== "string" || input.sourceUrl.length > 2_000 ||
        !Number.isInteger(input.rating) || input.rating < 0 || input.rating > 5 ||
        !Array.isArray(input.tags) || input.tags.length > 24 ||
        input.tags.some(tag => typeof tag !== "string" || tag.length > 40)) {
      throw new Error("Use a category up to 60 characters, up to 24 short tags, and a rating from zero to five.");
    }
    if (input.category && input.category !== current.category && !skillCategories.some(category => category === input.category)) {
      throw new Error("Choose a category from the preset list. Use tags for your own labels.");
    }
    const sourceUrl = input.sourceUrl.trim();
    if (sourceUrl && !/^https:\/\//iu.test(sourceUrl)) throw new Error("Enter a source URL starting with https://.");
    const clean = { category: input.category.trim(), rating: input.rating, sourceUrl,
      tags: [...new Set(input.tags.map(tag => tag.trim()).filter(Boolean))] };
    this.db.prepare("INSERT OR REPLACE INTO skill_metadata VALUES (?, ?)").run(skillId, JSON.stringify(clean));
  }

  saveSkill(skillId: string, text: string) {
    const skill = this.skill(skillId);
    const metadata = parseSkillMetadata(text);
    if (metadata.name !== skill.name) throw new Error("Keep the skill name when editing an existing library entry.");
    const root = join(this.library, skillId);
    const { files } = readPackage(root);
    const total = files.filter(file => file.name !== "SKILL.md").reduce((sum, file) => sum + file.bytes.length, Buffer.byteLength(text));
    if (total > 32 * 1024 * 1024) throw new Error("The skill exceeds the 32 MB package limit.");
    const stage = mkdtempSync(join(this.library, ".edit-"));
    try {
      const staged = join(stage, "SKILL.md");
      writeFileSync(staged, text, { flag: "wx" });
      renameSync(staged, join(root, "SKILL.md"));
      this.db.prepare("UPDATE skills SET description = ? WHERE id = ?").run(metadata.description, skillId);
    } finally {
      this.cleanStage(stage);
    }
  }

  addToLoadout(skillId: string, loadoutId: string | null, newName: string) {
    this.skill(skillId);
    this.saveLoadoutMember(loadoutId, newName, id => {
      this.db.prepare("INSERT OR IGNORE INTO loadout_skills VALUES (?, ?)").run(id, skillId);
    });
  }

  private saveLoadoutMember(loadoutId: string | null, newName: string, add: (id: string) => void) {
    if (loadoutId) {
      if (!this.db.prepare("SELECT id FROM loadouts WHERE id = ?").get(loadoutId)) throw new Error("That loadout no longer exists.");
      add(loadoutId);
      return;
    }
    this.db.exec("BEGIN");
    try {
      add(this.createLoadout(newName));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  createLoadout(newName: string) {
    const name = newName.trim();
    if (!name || name.length > 80) throw new Error("Enter a loadout name up to 80 characters.");
    if (this.db.prepare("SELECT id FROM loadouts WHERE name = ?").get(name)) throw new Error("A loadout already uses that name.");
    const id = randomUUID();
    this.db.prepare("INSERT INTO loadouts VALUES (?, ?)").run(id, name);
    return id;
  }

  addPluginToLoadout(loadoutId: string | null, plugin: LoadoutPlugin, newName = "") {
    if (!plugin || typeof plugin.id !== "string" || !plugin.id || plugin.id.length > 512 ||
        typeof plugin.name !== "string" || !plugin.name || plugin.name.length > 256) {
      throw new Error("Choose an installed Codex plugin.");
    }
    this.saveLoadoutMember(loadoutId, newName, id => {
      this.db.prepare("INSERT OR IGNORE INTO loadout_plugins VALUES (?, ?, ?)").run(id, plugin.id, plugin.name);
    });
  }

  removePluginFromLoadout(loadoutId: string, pluginId: string) {
    this.db.prepare("DELETE FROM loadout_plugins WHERE loadoutId = ? AND pluginId = ?").run(loadoutId, pluginId);
  }

  removeFromLoadout(skillId: string, loadoutId: string) {
    this.db.prepare("DELETE FROM loadout_skills WHERE skillId = ? AND loadoutId = ?").run(skillId, loadoutId);
  }

  uninstall(skillId: string) {
    this.skill(skillId);
    if (this.db.prepare("SELECT 1 FROM deployments WHERE skillId = ? AND state IN ('applying','applied','undoing')").get(skillId)) {
      throw new Error("Remove the skill from its deployments before uninstalling it.");
    }
    const source = join(this.library, skillId);
    plainDirectory(source);
    const stage = mkdtempSync(join(this.library, ".uninstall-"));
    const moved = join(stage, "package");
    let isolated = false;
    this.db.exec("BEGIN");
    try {
      renameSync(source, moved);
      isolated = true;
      this.db.prepare("DELETE FROM deployments WHERE skillId = ?").run(skillId);
      this.db.prepare("DELETE FROM assignments WHERE skillId = ?").run(skillId);
      this.db.prepare("DELETE FROM skills WHERE id = ?").run(skillId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      if (isolated) renameSync(moved, source);
      throw error;
    } finally {
      if (!entryAt(moved) || !this.db.prepare("SELECT id FROM skills WHERE id = ?").get(skillId)) this.cleanStage(stage);
    }
  }

  private target(project: Project, name: string, create: boolean) {
    if (project.id === globalScope && !entryAt(project.root)) {
      plainDirectory(dirname(project.root));
      if (create) mkdirSync(project.root);
    }
    if (entryAt(project.root) || project.id !== globalScope) plainDirectory(project.root);
    let root = project.root;
    for (const part of project.id === globalScope ? ["skills"] : [".agents", "skills"]) {
      root = join(root, part);
      if (!entryAt(root) && create) mkdirSync(root);
      if (entryAt(root)) plainDirectory(root);
    }
    return join(root, name);
  }

  private requireEmptyTarget(destination: string) {
    if (entryAt(destination)) throw new Error("A skill folder already exists at this destination. Spellbook will leave it in place.");
  }

  preview(skillId: string, projectId: string): Review {
    const skill = this.skill(skillId);
    const project = this.project(projectId);
    const replacements = this.deploymentReplacements(skill, projectId);
    const pack = readPackage(join(this.library, skillId));
    if (pack.name !== skill.name) throw new Error("The library package name has changed. Import it again before deployment.");
    const destination = this.target(project, skill.name, false);
    this.requireEmptyTarget(destination);
    const review = { token: randomUUID(), skillId, projectId, skillName: skill.name,
      projectName: project.name, destination, files: fileNames(pack),
      replaces: replacements.map(row => ({ id: row.id, projectName: this.project(row.projectId).name })) };
    this.reviews.clear();
    this.reviews.set(review.token, { ...review, digest: pack.digest });
    return review;
  }

  async apply(token: string): Promise<Deployment> {
    const review = this.reviews.get(token);
    if (!review) throw new Error("The review expired. Review the deployment again.");
    this.reviews.delete(token);
    const project = this.project(review.projectId);
    const replacements = this.deploymentReplacements(this.skill(review.skillId), review.projectId);
    if (replacements.length !== review.replaces.length || replacements.some((row, index) => row.id !== review.replaces[index].id)) {
      throw new Error("The project's deployments changed. Review the global deployment again.");
    }
    const pack = readPackage(join(this.library, review.skillId));
    if (pack.digest !== review.digest) throw new Error("The library copy changed. Review the updated package before applying.");
    const target = this.target(project, review.skillName, false);
    if (!samePath(target, review.destination)) throw new Error("The project destination changed. Review again.");
    this.requireEmptyTarget(target);
    const id = randomUUID();
    if (project.id === globalScope) {
      this.db.prepare("INSERT OR IGNORE INTO projects VALUES (?, ?, ?)").run(project.id, project.name, project.root);
    }
    this.db.prepare("INSERT INTO deployments VALUES (?, ?, ?, ?, ?, 'applying', ?)").run(
      id, review.skillId, review.projectId, target, pack.digest, JSON.stringify(unknown("Verification pending.")),
    );

    let staging: string | undefined;
    let installed = false;
    try {
      // At the project root, this directory is on the destination volume and outside skill discovery.
      this.target(project, review.skillName, true);
      staging = mkdtempSync(join(project.root, ".spellbook-"));
      const stagedSkill = join(staging, "package");
      writePackage(stagedSkill, pack);
      writeFileSync(join(stagedSkill, ownershipFile), JSON.stringify({ deploymentId: id }), { flag: "wx" });
      this.target(project, review.skillName, true);
      this.requireEmptyTarget(target);
      renameSync(stagedSkill, target);
      installed = true;
    } catch (error) {
      if (!installed) this.setState(id, "failed", unknown("No deployment was verified."));
      throw error;
    } finally {
      if (staging) this.cleanStage(staging);
    }
    this.setState(id, "applied", unknown("Files copied. Verification pending."));
    let result = await this.observeSafely(project, target);
    this.setState(id, "applied", result);
    if (replacements.length) {
      result = await this.finishPromotion(replacements, result);
      this.setState(id, "applied", result);
    }
    return this.publicDeployment(this.deployment(id));
  }

  private deploymentReplacements(skill: Skill, projectId: string) {
    const active = this.db.prepare(
      "SELECT d.* FROM deployments d JOIN skills s ON s.id = d.skillId " +
      "WHERE s.name = ? AND d.state IN ('applying','applied','undoing') ORDER BY d.rowid",
    ).all(skill.name) as DeploymentRow[];
    if (active.some(row => row.projectId === projectId)) throw new Error("A Spellbook deployment already exists for this skill in that scope.");
    if (projectId !== globalScope) {
      if (active.some(row => row.projectId === globalScope)) {
        throw new Error("This project already receives a skill with that name from the global deployment.");
      }
      return [];
    }
    if (active.some(row => row.skillId !== skill.id || row.state !== "applied")) {
      throw new Error("A different or unfinished deployment uses this skill name. Check its deployment before proceeding.");
    }
    for (const row of active) {
      const path = this.deploymentPath(row);
      if (entryAt(path)) this.requireOwnedFiles(row, path);
    }
    return active;
  }

  private async finishPromotion(replacements: DeploymentRow[], observation: Observation): Promise<Observation> {
    if (observation.status !== "verified") {
      return { ...observation, detail: observation.detail + " Existing project deployments were kept." };
    }
    const remaining: string[] = [];
    for (const row of replacements) {
      try {
        await this.withdraw(row, false);
      } catch {
        remaining.push(this.project(row.projectId).name);
      }
    }
    const detail = remaining.length
      ? "Deployed globally. Check the remaining project copies in " + remaining.join(", ") + "."
      : "Deployed globally. The project copies were replaced by the global deployment.";
    return { ...observation, detail };
  }

  async remove(id: string): Promise<Deployment> {
    return this.withdraw(this.deployment(id), true);
  }

  private async withdraw(deployment: DeploymentRow, verify: boolean): Promise<Deployment> {
    const { id } = deployment;
    if (deployment.state !== "applied") throw new Error("This action is not an active Spellbook deployment.");
    const project = this.project(deployment.projectId);
    const check = (path: string) => verify ? this.observeSafely(project, path) : unknown("Project copy replaced by the global deployment.");
    const path = this.deploymentPath(deployment);
    if (!entryAt(path)) {
      this.setState(id, "undone", await check(path));
      return this.publicDeployment(this.deployment(id));
    }
    this.requireOwned(deployment);
    this.setState(id, "undoing", unknown("Removal in progress."));
    let staging: string | undefined;
    let isolated = false;
    try {
      staging = mkdtempSync(join(project.root, ".spellbook-"));
      this.requireOwned(deployment);
      const stagedSkill = join(staging, "package");
      renameSync(deployment.destination, stagedSkill);
      isolated = true;
      this.requireOwnedFiles(deployment, stagedSkill);
    } catch (error) {
      this.setState(id, "applied", unknown("Removal did not complete."));
      if (staging && isolated) {
        try {
          const target = this.target(project, this.skill(deployment.skillId).name, false);
          this.requireEmptyTarget(target);
          renameSync(join(staging, "package"), target);
        } catch {
          throw new Error(`Removal found changed files and could not move them back. The files are preserved in ${staging}.`);
        }
      }
      if (staging) this.cleanStage(staging);
      throw error;
    }
    this.setState(id, "undone", unknown("Copy removed. Verification pending."));
    this.cleanStage(staging);
    const result = await check(deployment.destination);
    this.setState(id, "undone", result);
    return this.publicDeployment(this.deployment(id));
  }

  private cleanStage(staging: string) {
    // Only remove the private temporary directory allocated by this action.
    try {
      plainDirectory(staging);
      rmSync(staging, { recursive: true, force: true });
    } catch {
      // A cleanup failure must not change the recorded outcome of an apply or undo.
    }
  }

  private deploymentPath(deployment: DeploymentRow) {
    const project = this.project(deployment.projectId);
    const path = this.target(project, this.skill(deployment.skillId).name, false);
    if (!samePath(path, deployment.destination)) throw new Error("The deployment destination has changed.");
    return path;
  }

  private requireOwned(deployment: DeploymentRow) {
    const path = this.deploymentPath(deployment);
    this.requireOwnedFiles(deployment, path);
  }

  private requireOwnedFiles(deployment: DeploymentRow, path: string) {
    let matches = false;
    try {
      plainDirectory(path);
      const marker = join(path, ownershipFile);
      const stat = entryAt(marker);
      if (stat?.isFile() && !stat.isSymbolicLink() && stat.size <= 512 &&
          samePath(realpathSync(marker), marker)) {
        const owner = JSON.parse(readFileSync(marker, "utf8")) as { deploymentId?: string };
        matches = owner.deploymentId === deployment.id && readPackage(path, true).digest === deployment.digest;
      }
    } catch {
      // A missing, redirected or unreadable folder is not proof of ownership.
    }
    if (!matches) throw new Error("Deployment ownership could not be verified or the files changed outside Spellbook. The files were left in place.");
  }

  private recoverInterruptedActions() {
    const rows = this.db.prepare("SELECT * FROM deployments WHERE state IN ('applying','undoing')").all() as DeploymentRow[];
    for (const row of rows) {
      let absent = false;
      try {
        const target = this.target(this.project(row.projectId), this.skill(row.skillId).name, false);
        absent = samePath(target, row.destination) && !entryAt(target);
      } catch {
        // A path that no longer resolves safely is an unresolved setup difference.
      }
      const state = absent ? (row.state === "undoing" ? "undone" : "failed") : "applied";
      this.setState(row.id, state, unknown("An interrupted action was found. Check the deployment before applying another change."));
    }
  }

  private async observeSafely(project: Project, target: string): Promise<Observation> {
    try {
      return await this.observe(project.root, join(target, "SKILL.md"));
    } catch (error) {
      return unknown(error instanceof Error ? error.message : "Codex verification was unavailable.");
    }
  }

  private setState(id: string, state: Deployment["state"], observation: Observation) {
    this.db.prepare("UPDATE deployments SET state = ?, observation = ? WHERE id = ?").run(state, JSON.stringify(observation), id);
  }

  private publicDeployment(row: DeploymentRow, checkFiles = false): Deployment {
    let conflict = false;
    if (checkFiles && row.state === "applied") {
      try { this.requireOwned(row); } catch { conflict = true; }
    }
    const { digest: _privateDigest, ...rest } = row;
    return { ...rest, observation: JSON.parse(row.observation) as Observation, conflict };
  }

  inspect(id: string) { return this.publicDeployment(this.deployment(id), true); }

  view(): View {
    const rows = this.db.prepare(skillQuery + " ORDER BY s.rowid DESC").all() as SkillRow[];
    const members = this.db.prepare("SELECT loadoutId, skillId FROM loadout_skills").all() as { loadoutId: string; skillId: string }[];
    const pluginMembers = this.db.prepare("SELECT loadoutId, pluginId AS id, name FROM loadout_plugins ORDER BY name").all() as (LoadoutPlugin & { loadoutId: string })[];
    const loadouts = this.db.prepare("SELECT * FROM loadouts ORDER BY name").all() as Pick<Loadout, "id" | "name">[];
    return {
      skills: rows.map(unpackSkill),
      projects: this.db.prepare("SELECT * FROM projects WHERE id != ?" + rowOrder).all(globalScope) as Project[],
      deployments: (this.db.prepare("SELECT * FROM deployments WHERE state = 'applied'" + rowOrder).all() as DeploymentRow[])
        .map(row => this.publicDeployment(row)),
      loadouts: loadouts.map(loadout => ({
        ...loadout,
        skillIds: members.filter(member => member.loadoutId === loadout.id).map(member => member.skillId),
        plugins: pluginMembers.filter(member => member.loadoutId === loadout.id).map(({ id, name }) => ({ id, name })),
      })),
    };
  }
}
