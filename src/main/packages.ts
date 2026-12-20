import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseDocument } from "yaml";

export const ownershipFile = ".spellbook-deployment.json";
const packageLimit = 32 * 1024 * 1024;
const entryLimit = 1000;

type FileEntry = { name: string; bytes: Buffer };
export type SkillPackage = {
  name: string;
  description: string;
  digest: string;
  files: FileEntry[];
  directories: string[];
};

export function entryAt(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

export function samePath(a: string, b: string) {
  const normalize = (path: string) => {
    let resolved = resolve(path);
    if (process.platform === "win32") {
      resolved = resolved.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "").toLowerCase();
    }
    return resolved;
  };
  return normalize(a) === normalize(b);
}

export function plainDirectory(path: string) {
  const entry = entryAt(path);
  if (!entry?.isDirectory() || entry.isSymbolicLink() || !samePath(realpathSync(path), path)) {
    throw new Error("Choose an existing folder that is not redirected by a filesystem link.");
  }
}

function validateFilename(name: string) {
  if (/[<>:"/\\|?*\x00-\x1f]/u.test(name) || /[. ]$/u.test(name) ||
      /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name)) {
    throw new Error("The skill contains a file name that cannot be safely deployed on Windows.");
  }
}

export function readPackage(root: string, owned = false): SkillPackage {
  plainDirectory(root);
  let bytes = 0;
  let entries = 0;
  const files: FileEntry[] = [];
  const directories: string[] = [];
  const walk = (relative: string, depth: number) => {
    if (depth > 32) throw new Error("The skill has too many nested folders.");
    const names = readdirSync(join(root, relative));
    if (new Set(names.map(name => name.toLowerCase())).size !== names.length) {
      throw new Error("The skill contains file names that differ only in case.");
    }
    for (const name of names.sort()) {
      validateFilename(name);
      if (++entries > entryLimit) throw new Error("The skill contains more than 1,000 files and folders.");
      const next = relative ? relative + "/" + name : name;
      const path = join(root, next);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink() || !samePath(realpathSync(path), path)) {
        throw new Error("The skill contains a linked or redirected file or folder.");
      }
      if (name.toLowerCase() === ownershipFile) {
        if (owned && !relative && name === ownershipFile && stat.isFile()) continue;
        throw new Error("The skill contains a reserved Spellbook ownership file.");
      }
      if (stat.isDirectory()) {
        directories.push(next);
        walk(next, depth + 1);
      } else {
        if (!stat.isFile()) throw new Error("The skill contains an unsupported file type.");
        if (bytes + stat.size > packageLimit) throw new Error("The skill exceeds the 32 MB import limit.");
        const content = readFileSync(path);
        bytes += content.length;
        if (bytes > packageLimit) throw new Error("The skill exceeds the 32 MB import limit.");
        files.push({ name: next, bytes: content });
      }
    }
  };
  walk("", 0);
  const skillFile = files.find(file => file.name === "SKILL.md");
  const metadata = parseSkillMetadata(skillFile?.bytes.toString("utf8") ?? "");
  const hash = createHash("sha256");
  for (const directory of directories) hash.update(JSON.stringify(["directory", directory]));
  for (const file of files) {
    hash.update(JSON.stringify(["file", file.name, file.bytes.length]));
    hash.update(file.bytes);
  }
  return { ...metadata, digest: hash.digest("hex"), files, directories };
}

export function parseSkillMetadata(text: string) {
  const frontmatter = text.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u);
  if (!frontmatter) throw new Error("Add a SKILL.md file with YAML front matter.");
  const document = parseDocument(frontmatter[1]);
  if (document.errors.length) throw new Error("The SKILL.md front matter is not valid YAML.");
  const metadata: unknown = document.toJS({ maxAliasCount: 0 });
  if (!metadata || typeof metadata !== "object" || !("name" in metadata) || !("description" in metadata)) {
    throw new Error("SKILL.md needs a name and a description.");
  }
  if (typeof metadata.name !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(metadata.name) ||
      metadata.name.length > 64 || typeof metadata.description !== "string" ||
      !metadata.description.trim() || metadata.description.length > 1024) {
    throw new Error("Use a lower-case skill name up to 64 characters and a description up to 1,024 characters.");
  }
  validateFilename(metadata.name);
  return { name: metadata.name, description: metadata.description.trim() };
}

export function writePackage(root: string, pack: SkillPackage) {
  mkdirSync(root);
  for (const directory of pack.directories) mkdirSync(join(root, directory));
  for (const file of pack.files) writeFileSync(join(root, file.name), file.bytes, { flag: "wx" });
}

export function fileNames(pack: SkillPackage) {
  return pack.files.map(file => file.name).sort((a, b) => a.localeCompare(b, "en"));
}
