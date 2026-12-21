import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { MarketplacePreview, MarketplaceSkill, Skill } from "../shared/contracts.js";
import { ownershipFile, parseSkillMetadata, readPackage } from "./packages.js";

const githubOwnerSegment = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/u;
const githubSegment = /^[a-zA-Z0-9_.-]+$/u;
const maxSkillMarkdownBytes = 1024 * 1024;
const maxPackageBytes = 32 * 1024 * 1024;
const maxPackageEntries = 1000;
const maxApiJsonBytes = 8 * 1024 * 1024;
const maxFallbackInspections = 15;
const downloadConcurrency = 6;
const requestTimeoutMs = 15_000;
const downloadTimeoutMs = 20_000;
const requestHeaders = {
  "User-Agent": "Spellbook-Skill-Manager",
};

type TreeBlob = { path: string; size?: number };
type ResolvedSkill = {
  owner: string;
  repo: string;
  branch: string;
  repoPath: string;
  blobs: TreeBlob[];
  cachedMarkdown?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidGithubSegment(value: string): boolean {
  return Boolean(
    value &&
    value.length <= 100 &&
    value !== "." &&
    value !== ".." &&
    !value.includes("..") &&
    githubSegment.test(value),
  );
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/u, "").toLowerCase();
}

function validateWindowsFilename(name: string): void {
  if (
    /[<>:"/\\|?*\x00-\x1f]/u.test(name) ||
    /[. ]$/u.test(name) ||
    /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name)
  ) {
    throw new Error("The skill contains a file name that cannot be safely deployed on Windows.");
  }
}

function validateRelativeSkillPath(relativePath: string): string[] {
  if (!relativePath || relativePath.startsWith("/") || relativePath.endsWith("/") || relativePath.includes("\\")) {
    throw new Error("The skill contains an invalid file path.");
  }
  const segments = relativePath.split("/");
  if (segments.length > 33) {
    throw new Error("The skill has too many nested folders.");
  }
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") {
      throw new Error("The skill contains a path outside its package.");
    }
    if (segment.toLowerCase() === ownershipFile) {
      throw new Error("The skill contains a reserved Spellbook ownership file.");
    }
    validateWindowsFilename(segment);
  }
  return segments;
}

async function fetchWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { headers, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("The marketplace request timed out. Check your connection and try again.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function readBoundedBytes(response: Response, maxBytes: number, limitMessage: string): Promise<Buffer> {
  const contentLengthHeader = response.headers?.get?.("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(limitMessage);
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(limitMessage);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, total);
  }

  if (typeof response.arrayBuffer === "function") {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new Error(limitMessage);
    return buffer;
  }

  if (typeof response.text === "function") {
    const buffer = Buffer.from(await response.text(), "utf8");
    if (buffer.length > maxBytes) throw new Error(limitMessage);
    return buffer;
  }

  throw new Error("The marketplace response could not be read.");
}

async function fetchJson(
  url: string,
  fetchImpl: typeof fetch,
  accept: string,
  context: string,
): Promise<unknown> {
  const response = await fetchWithTimeout(
    url,
    fetchImpl,
    { ...requestHeaders, Accept: accept },
    requestTimeoutMs,
  );
  if (!response.ok) {
    if (response.status === 404) throw new Error(`${context} was not found.`);
    if (response.status === 403 || response.status === 429) {
      throw new Error(`${context} is temporarily rate-limited. Try again later.`);
    }
    throw new Error(`${context} failed with status ${response.status}.`);
  }

  if (response.body && typeof response.body.getReader === "function") {
    const bytes = await readBoundedBytes(response, maxApiJsonBytes, `${context} returned a response that is too large.`);
    return JSON.parse(bytes.toString("utf8")) as unknown;
  }
  if (typeof response.json === "function") {
    return (await response.json()) as unknown;
  }
  const bytes = await readBoundedBytes(response, maxApiJsonBytes, `${context} returned a response that is too large.`);
  return JSON.parse(bytes.toString("utf8")) as unknown;
}

function rawFileUrl(owner: string, repo: string, branch: string, repoFilePath: string): string {
  return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodePath(branch)}/${encodePath(repoFilePath)}`;
}

async function fetchRawFile(
  owner: string,
  repo: string,
  branch: string,
  repoFilePath: string,
  maxBytes: number,
  limitMessage: string,
  fetchImpl: typeof fetch,
): Promise<Buffer> {
  const response = await fetchWithTimeout(
    rawFileUrl(owner, repo, branch, repoFilePath),
    fetchImpl,
    requestHeaders,
    downloadTimeoutMs,
  );
  if (!response.ok) {
    throw new Error(`Could not download ${repoFilePath} (status ${response.status}).`);
  }
  return readBoundedBytes(response, maxBytes, limitMessage);
}

function extractTreeBlobs(data: unknown): TreeBlob[] {
  if (!isRecord(data) || !Array.isArray(data.tree)) {
    throw new Error("GitHub returned an unsupported repository tree.");
  }
  const blobs: TreeBlob[] = [];
  for (const item of data.tree) {
    if (!isRecord(item) || typeof item.path !== "string" || !item.path) continue;
    if (item.type !== undefined && item.type !== "blob") continue;
    const size = typeof item.size === "number" && Number.isFinite(item.size) ? item.size : undefined;
    blobs.push({ path: item.path, size });
  }
  return blobs;
}

function skillDirFromMarkdownPath(path: string): string | null {
  if (path === "SKILL.md") return "";
  if (path.endsWith("/SKILL.md")) return path.slice(0, -"/SKILL.md".length);
  return null;
}

export function parseGithubRepo(input: string): { owner: string; repo: string } | null {
  const trimmed = input.trim();
  if (!trimmed || /\s/u.test(trimmed)) return null;

  let owner = "";
  let rawRepo = "";

  if (/^https?:\/\//iu.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return null;
    }
    if (url.protocol !== "https:") return null;
    const host = url.hostname.toLowerCase();
    if (host !== "github.com" && host !== "www.github.com") return null;

    const segments = url.pathname.replace(/^\/+|\/+$/gu, "").split("/").filter(Boolean);
    if (segments.length < 2) return null;
    if (segments.length > 2 && segments[2].toLowerCase() !== "tree") return null;
    owner = segments[0];
    rawRepo = segments[1];
  } else {
    const cleaned = trimmed.replace(/\/+$/u, "");
    const segments = cleaned.split("/");
    if (segments.length !== 2) return null;
    owner = segments[0];
    rawRepo = segments[1];
  }

  const repo = rawRepo.replace(/\.git$/iu, "");
  if (!githubOwnerSegment.test(owner) || !isValidGithubSegment(repo)) return null;
  return { owner, repo };
}

export function parseSkillsShResponse(json: unknown): MarketplaceSkill[] {
  if (!isRecord(json) || !Array.isArray(json.skills)) return [];

  const results: MarketplaceSkill[] = [];
  const seen = new Set<string>();

  for (const item of json.skills) {
    if (!isRecord(item)) continue;

    const rawId = typeof item.id === "string" ? item.id.trim().replace(/^\/+/u, "") : "";
    const rawSource = typeof item.source === "string" ? item.source.trim() : "";
    const rawSkillId = typeof item.skillId === "string" ? item.skillId.trim() : "";
    const rawName = typeof item.name === "string" ? item.name.trim() : "";

    const id = rawId || (rawSource && rawSkillId ? `${rawSource}/${rawSkillId}` : "");
    if (!id || seen.has(id)) continue;

    const idSegments = id.split("/").filter(Boolean);
    const skillId = rawSkillId || idSegments[idSegments.length - 1] || rawName || id;
    const name = rawName || skillId;
    const source = rawSource || (idSegments.length >= 2 ? `${idSegments[0]}/${idSegments[1]}` : "");

    const parsedRepo = rawSource
      ? parseGithubRepo(rawSource)
      : (idSegments.length >= 2 ? parseGithubRepo(`${idSegments[0]}/${idSegments[1]}`) : null);
    const githubRepo = parsedRepo ? `${parsedRepo.owner}/${parsedRepo.repo}` : null;

    const installs =
      typeof item.installs === "number" && Number.isFinite(item.installs) && item.installs >= 0
        ? Math.trunc(item.installs)
        : null;
    const description =
      typeof item.description === "string" && item.description.trim()
        ? item.description.trim()
        : undefined;

    seen.add(id);
    results.push({
      id,
      name,
      source,
      skillId,
      installs,
      ...(description !== undefined ? { description } : {}),
      url: `https://skills.sh/${encodeURI(id)}`,
      githubRepo,
    });
  }

  return results;
}

export function findSkillDirInTree(treePaths: string[], skillId: string): string | null {
  const dirs: string[] = [];
  const seen = new Set<string>();
  for (const path of treePaths) {
    const dir = skillDirFromMarkdownPath(path);
    if (dir !== null && !seen.has(dir)) {
      seen.add(dir);
      dirs.push(dir);
    }
  }
  if (!dirs.length) return null;

  const trimmed = skillId.trim();
  const target = trimmed.toLowerCase();

  if (trimmed) {
    const exactOrInsensitive = (expected: string): string | undefined =>
      dirs.find(dir => dir === expected) ??
      dirs.find(dir => dir.toLowerCase() === expected.toLowerCase());

    const preferred =
      exactOrInsensitive(`skills/${trimmed}`) ??
      exactOrInsensitive(`.agents/skills/${trimmed}`) ??
      exactOrInsensitive(trimmed);
    if (preferred !== undefined) return preferred;

    const matchingBasename = dirs.filter(dir => {
      if (!dir) return false;
      const base = dir.includes("/") ? dir.slice(dir.lastIndexOf("/") + 1) : dir;
      return base.toLowerCase() === target;
    });
    if (matchingBasename.length) {
      matchingBasename.sort((a, b) => {
        const aExact = (a.includes("/") ? a.slice(a.lastIndexOf("/") + 1) : a) === trimmed ? 0 : 1;
        const bExact = (b.includes("/") ? b.slice(b.lastIndexOf("/") + 1) : b) === trimmed ? 0 : 1;
        return aExact - bExact || a.length - b.length || a.localeCompare(b, "en");
      });
      return matchingBasename[0];
    }
  }

  if (dirs.length === 1 && dirs[0] === "") {
    return "";
  }

  return null;
}

export async function searchMarketplace(
  query: string,
  fetchImpl = fetch,
): Promise<MarketplaceSkill[]> {
  const trimmed = query.trim();
  const parsed = parseGithubRepo(trimmed);
  if (parsed) {
    const { owner, repo } = parsed;
    const githubRepo = `${owner}/${repo}`;
    const data = await fetchJson(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/HEAD?recursive=1`,
      fetchImpl,
      "application/vnd.github+json",
      `GitHub repository ${githubRepo}`,
    );
    const blobs = extractTreeBlobs(data);
    const skills: MarketplaceSkill[] = [];
    const seen = new Set<string>();

    for (const blob of blobs) {
      const dir = skillDirFromMarkdownPath(blob.path);
      if (dir === null || seen.has(dir)) continue;
      seen.add(dir);

      const skillId = dir ? (dir.includes("/") ? dir.slice(dir.lastIndexOf("/") + 1) : dir) : repo;
      const id = dir ? `${githubRepo}/${dir}` : `${githubRepo}/${skillId}`;
      const url = dir
        ? `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tree/HEAD/${encodePath(dir)}`
        : `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

      skills.push({
        id,
        name: skillId,
        source: githubRepo,
        skillId,
        installs: null,
        description: dir ? `Package at ${dir} in ${githubRepo}` : `Root package in ${githubRepo}`,
        url,
        githubRepo,
      });
    }

    return skills.sort((a, b) => a.name.localeCompare(b.name, "en") || a.id.localeCompare(b.id, "en"));
  }

  const searchTerm = trimmed || "agent";
  const data = await fetchJson(
    `https://skills.sh/api/search?q=${encodeURIComponent(searchTerm)}&limit=24`,
    fetchImpl,
    "application/json",
    "Marketplace search",
  );
  return parseSkillsShResponse(data);
}

async function resolveSkillInGithub(
  skill: MarketplaceSkill,
  fetchImpl: typeof fetch,
): Promise<ResolvedSkill> {
  const parsed =
    parseGithubRepo(skill.githubRepo ?? "") ??
    parseGithubRepo(skill.source) ??
    parseGithubRepo(skill.url);
  if (!parsed) {
    throw new Error("This marketplace skill does not reference a valid GitHub repository.");
  }

  const { owner, repo } = parsed;
  const repoMeta = await fetchJson(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    fetchImpl,
    "application/vnd.github+json",
    `GitHub repository ${owner}/${repo}`,
  );
  const defaultBranch =
    isRecord(repoMeta) && typeof repoMeta.default_branch === "string" && repoMeta.default_branch.trim()
      ? repoMeta.default_branch.trim()
      : "main";
  if (defaultBranch.includes("..") || /[\x00-\x1f\s]/u.test(defaultBranch)) {
    throw new Error("GitHub returned an invalid default branch name.");
  }

  const treeData = await fetchJson(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodePath(defaultBranch)}?recursive=1`,
    fetchImpl,
    "application/vnd.github+json",
    `GitHub repository tree for ${owner}/${repo}`,
  );
  const blobs = extractTreeBlobs(treeData);
  const blobPaths = blobs.map(blob => blob.path);

  let repoPath: string | null = null;
  let cachedMarkdown: string | undefined;

  const repoPrefix = `${owner}/${repo}/`.toLowerCase();
  if (skill.id.toLowerCase().startsWith(repoPrefix)) {
    const suffix = skill.id.slice(repoPrefix.length).replace(/^\/+|\/+$/u, "");
    if (suffix && blobPaths.includes(`${suffix}/SKILL.md`)) {
      repoPath = suffix;
    }
  }

  if (repoPath === null) {
    repoPath = findSkillDirInTree(blobPaths, skill.skillId);
  }
  if (repoPath === null && skill.name && skill.name.toLowerCase() !== skill.skillId.toLowerCase()) {
    repoPath = findSkillDirInTree(blobPaths, skill.name);
  }

  if (repoPath === null) {
    const wantedNames = new Set(
      [skill.skillId, skill.name].map(item => item.trim().toLowerCase()).filter(Boolean),
    );
    const skillMarkdownPaths = blobPaths
      .filter(path => skillDirFromMarkdownPath(path) !== null)
      .slice(0, maxFallbackInspections);

    for (const candidatePath of skillMarkdownPaths) {
      try {
        const bytes = await fetchRawFile(
          owner,
          repo,
          defaultBranch,
          candidatePath,
          maxSkillMarkdownBytes,
          "SKILL.md exceeds the 1 MB limit.",
          fetchImpl,
        );
        const markdown = bytes.toString("utf8");
        const meta = parseSkillMetadata(markdown);
        if (wantedNames.has(meta.name.toLowerCase())) {
          repoPath = skillDirFromMarkdownPath(candidatePath);
          cachedMarkdown = markdown;
          break;
        }
      } catch {
        // Continue checking remaining SKILL.md candidates.
      }
    }
  }

  if (repoPath === null) {
    throw new Error(`Could not locate SKILL.md for "${skill.name}" in ${owner}/${repo}.`);
  }

  return { owner, repo, branch: defaultBranch, repoPath, blobs, cachedMarkdown };
}

function skillFilesFromBlobs(blobs: TreeBlob[], repoPath: string): { repoFilePath: string; relativePath: string; size?: number }[] {
  const prefix = repoPath ? `${repoPath}/` : "";
  const files: { repoFilePath: string; relativePath: string; size?: number }[] = [];
  for (const blob of blobs) {
    if (prefix) {
      if (!blob.path.startsWith(prefix)) continue;
      const relativePath = blob.path.slice(prefix.length);
      if (relativePath) files.push({ repoFilePath: blob.path, relativePath, size: blob.size });
    } else if (blob.path) {
      files.push({ repoFilePath: blob.path, relativePath: blob.path, size: blob.size });
    }
  }
  return files.sort((a, b) => a.relativePath.localeCompare(b.relativePath, "en"));
}

export async function previewMarketplaceSkill(
  skill: MarketplaceSkill,
  existingSkills: Pick<Skill, "name" | "sourceUrl">[],
  fetchImpl = fetch,
): Promise<MarketplacePreview> {
  const resolved = await resolveSkillInGithub(skill, fetchImpl);
  const { owner, repo, branch, repoPath, blobs } = resolved;

  const skillMdPath = repoPath ? `${repoPath}/SKILL.md` : "SKILL.md";
  const markdown =
    resolved.cachedMarkdown ??
    (
      await fetchRawFile(
        owner,
        repo,
        branch,
        skillMdPath,
        maxSkillMarkdownBytes,
        "SKILL.md exceeds the 1 MB limit.",
        fetchImpl,
      )
    ).toString("utf8");

  const files = skillFilesFromBlobs(blobs, repoPath).map(item => item.relativePath);

  let parsedName: string | undefined;
  try {
    parsedName = parseSkillMetadata(markdown).name;
  } catch {
    // Allow previewing skills with non-standard frontmatter.
  }

  const candidateNames = new Set(
    [parsedName, skill.skillId, skill.name]
      .filter((value): value is string => typeof value === "string" && Boolean(value.trim()))
      .map(value => value.trim().toLowerCase()),
  );
  const githubUrl = repoPath
    ? `https://github.com/${owner}/${repo}/tree/${branch}/${repoPath}`
    : `https://github.com/${owner}/${repo}`;
  const candidateUrls = new Set(
    [skill.url, githubUrl].map(normalizeUrl).filter(Boolean),
  );

  const alreadyInLibrary = existingSkills.some(existing => {
    if (candidateNames.has(existing.name.trim().toLowerCase())) return true;
    const existingUrl = normalizeUrl(existing.sourceUrl);
    return Boolean(existingUrl && candidateUrls.has(existingUrl));
  });

  return {
    skill,
    markdown,
    files,
    repoPath,
    branch,
    alreadyInLibrary,
  };
}

export async function downloadMarketplaceSkillToTemp(
  skill: MarketplaceSkill,
  fetchImpl = fetch,
): Promise<{ tempRoot: string; skillDir: string; sourceUrl: string; cleanup: () => void }> {
  const resolved = await resolveSkillInGithub(skill, fetchImpl);
  const { owner, repo, branch, repoPath, blobs } = resolved;
  const entries = skillFilesFromBlobs(blobs, repoPath);

  if (!entries.some(entry => entry.relativePath === "SKILL.md")) {
    throw new Error("The selected marketplace skill does not contain a SKILL.md file.");
  }
  if (entries.length > maxPackageEntries) {
    throw new Error("The skill contains more than 1,000 files and folders.");
  }

  const directories = new Set<string>();
  const seenLowerPaths = new Set<string>();
  let declaredBytes = 0;

  const validatedEntries = entries.map(entry => {
    const segments = validateRelativeSkillPath(entry.relativePath);
    const lowerPath = entry.relativePath.toLowerCase();
    if (seenLowerPaths.has(lowerPath)) {
      throw new Error("The skill contains file names that differ only in case.");
    }
    seenLowerPaths.add(lowerPath);

    let dirKey = "";
    for (let i = 0; i < segments.length - 1; i += 1) {
      dirKey = dirKey ? `${dirKey}/${segments[i]}` : segments[i];
      directories.add(dirKey);
    }

    if (entry.size !== undefined) {
      declaredBytes += entry.size;
      if (declaredBytes > maxPackageBytes) {
        throw new Error("The skill exceeds the 32 MB import limit.");
      }
    }

    return { ...entry, segments };
  });

  if (validatedEntries.length + directories.size > maxPackageEntries) {
    throw new Error("The skill contains more than 1,000 files and folders.");
  }

  const tempRoot = mkdtempSync(join(tmpdir(), "spellbook-market-"));
  const cleanup = () => {
    try {
      rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // Best-effort temporary folder cleanup.
    }
  };

  try {
    const skillDir = join(tempRoot, "skill");
    mkdirSync(skillDir);

    let totalBytes = 0;
    let nextIndex = 0;

    const worker = async () => {
      while (true) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= validatedEntries.length) return;

        const entry = validatedEntries[index];
        const remaining = maxPackageBytes - totalBytes;
        if (remaining < 0) {
          throw new Error("The skill exceeds the 32 MB import limit.");
        }

        const bytes =
          entry.relativePath === "SKILL.md" && resolved.cachedMarkdown !== undefined
            ? Buffer.from(resolved.cachedMarkdown, "utf8")
            : await fetchRawFile(
                owner,
                repo,
                branch,
                entry.repoFilePath,
                remaining,
                "The skill exceeds the 32 MB import limit.",
                fetchImpl,
              );

        totalBytes += bytes.length;
        if (totalBytes > maxPackageBytes) {
          throw new Error("The skill exceeds the 32 MB import limit.");
        }

        const destination = resolve(skillDir, ...entry.segments);
        const rel = relative(skillDir, destination);
        if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)) {
          throw new Error("The skill contains a path outside its package.");
        }

        mkdirSync(dirname(destination), { recursive: true });
        writeFileSync(destination, bytes, { flag: "wx" });
      }
    };

    const workers = Array.from(
      { length: Math.min(downloadConcurrency, validatedEntries.length) },
      () => worker(),
    );
    await Promise.all(workers);

    readPackage(skillDir);

    const fallbackUrl = repoPath
      ? `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tree/${encodePath(branch)}/${encodePath(repoPath)}`
      : `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const cleanSkillUrl = skill.url.trim();
    const sourceUrl =
      /^https:\/\/github\.com\//iu.test(cleanSkillUrl) && cleanSkillUrl.length <= 2_000
        ? cleanSkillUrl
        : fallbackUrl;

    return { tempRoot, skillDir, sourceUrl, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}
