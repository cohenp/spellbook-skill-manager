import { randomUUID } from "node:crypto";
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Assignment, Deployment, Observation, Project, Review, Skill, View } from "../shared/contracts.js";
import { entryAt, fileNames, ownershipFile, plainDirectory, readPackage, samePath, writePackage } from "./packages.js";

export type Observe = (projectRoot: string, skillPath: string) => Promise<Observation>;
type SkillRow = Omit<Skill, "files"> & { files: string };
type DeploymentRow = Omit<Deployment, "observation" | "conflict"> & { observation: string; digest: string };
type ApprovedReview = Review & { digest: string };

const schema = (
  "PRAGMA foreign_keys = ON;" +
  "CREATE TABLE IF NOT EXISTS skills (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, source TEXT NOT NULL UNIQUE, files TEXT NOT NULL);" +
  "CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, root TEXT NOT NULL UNIQUE COLLATE NOCASE);" +
  "CREATE TABLE IF NOT EXISTS assignments (skillId TEXT NOT NULL REFERENCES skills(id), projectId TEXT NOT NULL REFERENCES projects(id), PRIMARY KEY(skillId, projectId));" +
  "CREATE TABLE IF NOT EXISTS deployments (id TEXT PRIMARY KEY, skillId TEXT NOT NULL REFERENCES skills(id), projectId TEXT NOT NULL REFERENCES projects(id)," +
  "destination TEXT NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL, observation TEXT NOT NULL);" +
  "CREATE UNIQUE INDEX IF NOT EXISTS active_deployment ON deployments(skillId, projectId) WHERE state IN ('applying','applied','undoing');"
);

const unknown = (detail: string): Observation => ({ status: "unknown", detail });
const rowOrder = " ORDER BY rowid DESC";

export class Spellbook {
  private readonly db: DatabaseSync;
  private readonly library: string;
  private readonly reviews = new Map<string, ApprovedReview>();

  constructor(dataDir: string, private readonly observe: Observe) {
    mkdirSync(dataDir, { recursive: true });
    const dataRoot = realpathSync(dataDir);
    this.library = join(dataRoot, "library");
    if (!entryAt(this.library)) mkdirSync(this.library);
    plainDirectory(this.library);
    this.db = new DatabaseSync(join(dataRoot, "spellbook.sqlite"));
    this.db.exec(schema);
    this.recoverInterruptedActions();
  }

  close() { this.db.close(); }

  private skill(id: string): Skill {
    const row = this.db.prepare("SELECT * FROM skills WHERE id = ?").get(id) as SkillRow | undefined;
    if (!row) throw new Error("The skill is no longer in the library.");
    return { ...row, files: JSON.parse(row.files) as string[] };
  }

  private project(id: string): Project {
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
    const existing = this.db.prepare("SELECT * FROM projects WHERE root = ?").get(root) as Project | undefined;
    if (existing) return existing;
    const project = { id: randomUUID(), name: basename(root) || root, root };
    this.db.prepare("INSERT INTO projects VALUES (?, ?, ?)").run(project.id, project.name, root);
    return project;
  }

  assign(skillId: string, projectId: string) {
    this.skill(skillId);
    this.project(projectId);
    this.db.prepare("INSERT OR IGNORE INTO assignments VALUES (?, ?)").run(skillId, projectId);
  }

  unassign(skillId: string, projectId: string) {
    this.db.prepare("DELETE FROM assignments WHERE skillId = ? AND projectId = ?").run(skillId, projectId);
    for (const [token, review] of this.reviews) {
      if (review.skillId === skillId && review.projectId === projectId) this.reviews.delete(token);
    }
  }

  private requireAssignment(skillId: string, projectId: string) {
    if (!this.db.prepare("SELECT 1 FROM assignments WHERE skillId = ? AND projectId = ?").get(skillId, projectId)) {
      throw new Error("Save the project assignment before applying a deployment.");
    }
  }

  private target(project: Project, name: string, create: boolean) {
    plainDirectory(project.root);
    let root = project.root;
    for (const part of [".agents", "skills"]) {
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
    this.requireAssignment(skillId, projectId);
    const skill = this.skill(skillId);
    const project = this.project(projectId);
    const pack = readPackage(join(this.library, skillId));
    if (pack.name !== skill.name) throw new Error("The library package name has changed. Import it again before deployment.");
    const destination = this.target(project, skill.name, false);
    this.requireEmptyTarget(destination);
    const review = { token: randomUUID(), skillId, projectId, skillName: skill.name,
      projectName: project.name, destination, files: fileNames(pack) };
    this.reviews.set(review.token, { ...review, digest: pack.digest });
    return review;
  }

  async apply(token: string): Promise<Deployment> {
    const review = this.reviews.get(token);
    if (!review) throw new Error("The review or assignment has changed. Review the deployment again.");
    this.reviews.delete(token);
    this.requireAssignment(review.skillId, review.projectId);
    const project = this.project(review.projectId);
    const pack = readPackage(join(this.library, review.skillId));
    if (pack.digest !== review.digest) throw new Error("The library copy changed. Review the updated package before applying.");
    const target = this.target(project, review.skillName, false);
    if (!samePath(target, review.destination)) throw new Error("The project destination changed. Review again.");
    this.requireEmptyTarget(target);
    const id = randomUUID();
    this.db.prepare("INSERT INTO deployments VALUES (?, ?, ?, ?, ?, 'applying', ?)").run(
      id, review.skillId, review.projectId, target, pack.digest, JSON.stringify(unknown("Verification pending.")),
    );

    let staging: string | undefined;
    let installed = false;
    try {
      // At the project root, this directory is on the destination volume and outside skill discovery.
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
    const result = await this.observeSafely(project, target);
    this.setState(id, "applied", result);
    return this.publicDeployment(this.deployment(id));
  }

  async undo(id: string): Promise<Deployment> {
    const deployment = this.deployment(id);
    if (deployment.state !== "applied") throw new Error("This action is not an active Spellbook deployment.");
    const project = this.project(deployment.projectId);
    this.requireOwned(deployment);
    this.setState(id, "undoing", unknown("Undo in progress."));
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
      this.setState(id, "applied", unknown("Undo did not complete."));
      if (staging && isolated) {
        try {
          const target = this.target(project, this.skill(deployment.skillId).name, false);
          this.requireEmptyTarget(target);
          renameSync(join(staging, "package"), target);
        } catch {
          throw new Error(`Undo found changed files and could not move them back. The files are preserved in ${staging}.`);
        }
      }
      if (staging) this.cleanStage(staging);
      throw error;
    }
    this.setState(id, "undone", unknown("Copy removed. Verification pending."));
    this.cleanStage(staging);
    const result = await this.observeSafely(project, deployment.destination);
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

  private requireOwned(deployment: DeploymentRow) {
    const project = this.project(deployment.projectId);
    const path = this.target(project, this.skill(deployment.skillId).name, false);
    if (!samePath(path, deployment.destination)) throw new Error("The project destination has changed.");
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

  private publicDeployment(row: DeploymentRow): Deployment {
    let conflict = false;
    if (row.state === "applied") {
      try { this.requireOwned(row); } catch { conflict = true; }
    }
    const { digest: _privateDigest, ...rest } = row;
    return { ...rest, observation: JSON.parse(row.observation) as Observation, conflict };
  }

  view(): View {
    const rows = this.db.prepare("SELECT * FROM skills" + rowOrder).all() as SkillRow[];
    return {
      skills: rows.map(row => ({ ...row, files: JSON.parse(row.files) as string[] })),
      projects: this.db.prepare("SELECT * FROM projects" + rowOrder).all() as Project[],
      assignments: this.db.prepare("SELECT * FROM assignments" + rowOrder).all() as Assignment[],
      deployments: (this.db.prepare("SELECT * FROM deployments" + rowOrder).all() as DeploymentRow[])
        .map(row => this.publicDeployment(row)),
    };
  }
}
