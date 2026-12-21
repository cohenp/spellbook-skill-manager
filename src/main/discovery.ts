import { closeSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { DiscoveredSkill, DiscoveryRoot, DiscoveryScan, Skill } from "../shared/contracts.js";
import { entryAt, ownershipFile, parseSkillMetadata, plainDirectory, samePath } from "./packages.js";

export type KnownSkillRoot = {
  label: string;
  path: string;
  optional?: boolean;
  skipOwnedDeployments?: boolean;
};

const maxSkillMarkdownBytes = 1024 * 1024;
const maxFileCount = 1001;
const defaultMaxDepth = 6;
const defaultMaxDirs = 2000;

const skippedDirectories = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "release",
  "target",
  ".venv",
  "venv",
  "__pycache__",
  ".hg",
  ".svn",
  ".vscode",
  ".idea",
  ".cache",
]);

const statusPriority: Record<DiscoveredSkill["status"], number> = {
  ready: 0,
  "name-conflict": 1,
  imported: 2,
  invalid: 3,
};

function isPlainDirectory(path: string): boolean {
  try {
    const stat = entryAt(path);
    return Boolean(stat?.isDirectory() && !stat.isSymbolicLink() && samePath(realpathSync(path), path));
  } catch {
    return false;
  }
}

function readSkillMarkdown(file: string): string {
  const stat = entryAt(file);
  if (!stat?.isFile() || stat.isSymbolicLink() || !samePath(realpathSync(file), file)) {
    throw new Error("SKILL.md is unavailable or redirected by a filesystem link.");
  }
  if (stat.size > maxSkillMarkdownBytes) {
    throw new Error("SKILL.md exceeds the 1 MB limit.");
  }
  const descriptor = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(Math.min(stat.size + 1, maxSkillMarkdownBytes + 1));
    let total = 0;
    while (total < buffer.length) {
      const read = readSync(descriptor, buffer, total, buffer.length - total, total);
      if (read === 0) break;
      total += read;
    }
    if (total > maxSkillMarkdownBytes) {
      throw new Error("SKILL.md exceeds the 1 MB limit.");
    }
    return buffer.toString("utf8", 0, total);
  } finally {
    closeSync(descriptor);
  }
}

function regularSkillFile(dir: string): string | null {
  const file = join(dir, "SKILL.md");
  try {
    const stat = entryAt(file);
    if (!stat?.isFile() || stat.isSymbolicLink() || !samePath(realpathSync(file), file)) return null;
    return file;
  } catch {
    return null;
  }
}

function countRegularFiles(dir: string): number {
  let count = 0;
  const walk = (current: string, depth: number) => {
    if (depth > 32 || count >= maxFileCount) return;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (count >= maxFileCount) return;
      if (entry.isSymbolicLink()) continue;
      const fullPath = join(current, entry.name);
      try {
        const stat = entryAt(fullPath);
        if (!stat || stat.isSymbolicLink() || !samePath(realpathSync(fullPath), fullPath)) continue;
        if (stat.isDirectory()) {
          walk(fullPath, depth + 1);
        } else if (stat.isFile()) {
          count += 1;
        }
      } catch {
        // Ignore unreadable entries while counting files.
      }
    }
  };
  walk(dir, 0);
  return count;
}

function sortDiscoveredSkills(skills: DiscoveredSkill[]): DiscoveredSkill[] {
  return skills.sort(
    (a, b) => statusPriority[a.status] - statusPriority[b.status] || a.name.localeCompare(b.name, "en"),
  );
}

export function knownSkillRoots(
  codexHome: string,
  projectRoots: { name: string; root: string }[],
): KnownSkillRoot[] {
  const home = homedir();
  const candidates: KnownSkillRoot[] = [
    { label: "Codex home skills", path: join(codexHome, "skills") },
    { label: "User .agents skills", path: join(home, ".agents", "skills") },
    { label: "Claude skills", path: join(home, ".claude", "skills"), optional: true },
    { label: "Cursor skills", path: join(home, ".cursor", "skills"), optional: true },
    { label: "Cursor built-in skills", path: join(home, ".cursor", "skills-cursor"), optional: true },
    ...projectRoots.map(project => ({
      label: `Project: ${project.name}`,
      path: join(project.root, ".agents", "skills"),
      skipOwnedDeployments: true,
    })),
  ];

  const unique: KnownSkillRoot[] = [];
  for (const candidate of candidates) {
    if (!unique.some(item => samePath(item.path, candidate.path))) {
      unique.push(candidate);
    }
  }
  return unique;
}

export function scanSkillDirectory(
  rootPath: string,
  rootLabel: string,
  existingSkills: Pick<Skill, "name" | "source">[],
  options?: { skipOwnedDeployments?: boolean; maxDepth?: number; maxDirs?: number },
): DiscoveredSkill[] {
  if (!isPlainDirectory(rootPath)) return [];

  const canonicalRoot = realpathSync(rootPath);
  const maxDepth = options?.maxDepth ?? defaultMaxDepth;
  const maxDirs = options?.maxDirs ?? defaultMaxDirs;
  const skipOwnedDeployments = options?.skipOwnedDeployments ?? false;

  const discovered: DiscoveredSkill[] = [];
  let visitedDirs = 0;

  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || visitedDirs >= maxDirs) return;
    visitedDirs += 1;

    const skillFile = regularSkillFile(dir);
    if (skillFile) {
      if (skipOwnedDeployments && entryAt(join(dir, ownershipFile))) {
        return;
      }

      const fileCount = countRegularFiles(dir);
      const existingBySource = existingSkills.find(skill => samePath(skill.source, dir));
      if (existingBySource) {
        let name = existingBySource.name;
        let description = "";
        try {
          const meta = parseSkillMetadata(readSkillMarkdown(skillFile));
          name = meta.name;
          description = meta.description;
        } catch {
          // Keep the recorded library name if the source folder changed after import.
        }
        discovered.push({
          source: dir,
          rootLabel,
          name,
          description,
          fileCount,
          status: "imported",
          detail: "Already in your Spellbook library.",
        });
        return;
      }

      try {
        const text = readSkillMarkdown(skillFile);
        const meta = parseSkillMetadata(text);
        const hasConflict = existingSkills.some(
          skill => skill.name.toLowerCase() === meta.name.toLowerCase(),
        );
        if (hasConflict) {
          discovered.push({
            source: dir,
            rootLabel,
            name: meta.name,
            description: meta.description,
            fileCount,
            status: "name-conflict",
            detail: `A skill named ${meta.name} is already in the library from another folder.`,
          });
        } else {
          discovered.push({
            source: dir,
            rootLabel,
            name: meta.name,
            description: meta.description,
            fileCount,
            status: "ready",
            detail: "Ready to import as a library copy.",
          });
        }
      } catch (error) {
        discovered.push({
          source: dir,
          rootLabel,
          name: basename(dir) || dir,
          description: "",
          fileCount,
          status: "invalid",
          detail: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    if (depth === maxDepth) return;

    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (visitedDirs >= maxDirs) return;
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (skippedDirectories.has(entry.name.toLowerCase())) continue;

      const nextDir = join(dir, entry.name);
      if (!isPlainDirectory(nextDir)) continue;
      walk(nextDir, depth + 1);
    }
  };

  walk(canonicalRoot, 0);
  return sortDiscoveredSkills(discovered);
}

export function scanKnownSkills(
  codexHome: string,
  projectRoots: { name: string; root: string }[],
  existingSkills: Pick<Skill, "name" | "source">[],
): DiscoveryScan {
  const roots: DiscoveryRoot[] = [];
  const skills: DiscoveredSkill[] = [];

  for (const candidate of knownSkillRoots(codexHome, projectRoots)) {
    const exists = isPlainDirectory(candidate.path);
    if (candidate.optional && !exists) {
      continue;
    }

    let added = 0;
    const resolvedPath = exists ? realpathSync(candidate.path) : candidate.path;
    if (exists) {
      const found = scanSkillDirectory(resolvedPath, candidate.label, existingSkills, {
        skipOwnedDeployments: candidate.skipOwnedDeployments,
      });
      for (const item of found) {
        if (!skills.some(existing => samePath(existing.source, item.source))) {
          skills.push(item);
          added += 1;
        }
      }
    }

    roots.push({
      label: candidate.label,
      path: resolvedPath,
      exists,
      count: added,
    });
  }

  return { roots, skills: sortDiscoveredSkills(skills) };
}

export function scanCustomFolder(
  folder: string,
  existingSkills: Pick<Skill, "name" | "source">[],
): DiscoveryScan {
  plainDirectory(folder);
  const canonical = realpathSync(folder);
  const rootLabel = basename(folder) || folder;
  const skills = scanSkillDirectory(canonical, rootLabel, existingSkills);
  return {
    roots: [{ label: rootLabel, path: canonical, exists: true, count: skills.length }],
    skills,
  };
}

export function previewLocalSkill(folder: string): string {
  plainDirectory(folder);
  return readSkillMarkdown(join(realpathSync(folder), "SKILL.md"));
}
