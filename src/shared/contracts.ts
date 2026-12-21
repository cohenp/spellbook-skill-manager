export const globalScope = "00000000-0000-0000-0000-000000000001";
export const skillCategories = ["Development", "Testing", "Machine learning", "Research", "Learning", "Design", "Writing", "Career", "Productivity", "Other"] as const;
export type SkillMetadata = { category: string; tags: string[]; rating: number; sourceUrl: string };
export type Skill = SkillMetadata & { id: string; name: string; description: string; source: string; files: string[] };
export type SkillDocuments = { skill: string; readme: string | null; commands: string[] };
export type Project = { id: string; name: string; root: string };
export type ProjectPlugin = { projectId: string; pluginId: string; name: string };
export type InstalledPlugin = { id: string; name: string; marketplace: string; version: string | null; enabled: boolean; description?: string };
export type PluginInventory = { plugins: InstalledPlugin[]; coverage: "installed" | "partial" | "local-only" };
export type PluginToggleResult = { pluginId: string; enabled: boolean; verified: boolean; detail: string };
export type BundledSkill = { path: string; name: string; description: string };
export type PluginBundle = {
  status: "available" | "unavailable";
  skills: BundledSkill[];
  servers: string[];
  connectors: { id: string | null; name: string }[];
};
export type PluginTools = { name: string; tools: { name: string; title: string; description: string }[] | null }[];
export type LoadoutPlugin = Pick<InstalledPlugin, "id" | "name">;
export type Loadout = { id: string; name: string; skillIds: string[]; plugins: LoadoutPlugin[] };

export type Observation = {
  status: "verified" | "absent" | "disabled" | "unknown";
  detail: string;
};

export type Deployment = {
  id: string;
  skillId: string;
  projectId: string;
  destination: string;
  state: "applying" | "applied" | "undoing" | "undone" | "failed";
  observation: Observation;
  conflict: boolean;
};

export type Review = {
  skillId: string;
  projectId: string;
  token: string;
  skillName: string;
  projectName: string;
  destination: string;
  files: string[];
  replaces: { id: string; projectName: string }[];
};

export type LoadoutSkillItem = {
  skillId: string;
  skillName: string;
  status: "ready" | "already-deployed" | "inherited-global" | "conflict";
  destination: string;
  detail: string;
};

export type LoadoutPluginItem = {
  pluginId: string;
  name: string;
  status: "enabled" | "disabled" | "missing" | "unknown";
  assignedToProject: boolean;
};

export type LoadoutReview = {
  token: string;
  loadoutId: string;
  loadoutName: string;
  projectId: string;
  projectName: string;
  skills: LoadoutSkillItem[];
  plugins: LoadoutPluginItem[];
};

export type LoadoutApplyResult = {
  deployed: Deployment[];
  skipped: { skillName: string; reason: string }[];
  pluginsEnabled: string[];
  pluginsFailed: { pluginId: string; reason: string }[];
  pluginsAssigned: string[];
};

export type CodexHandoffRequest = {
  projectRoot?: string;
  prompt?: string;
  pluginId?: string;
};

export type CodexHandoffResult = {
  launched: boolean;
  method: "chatgpt-desktop" | "codex-uri" | "codex-cli" | "clipboard";
  promptCopied: boolean;
  detail: string;
};

export type DiscoveredSkill = {
  source: string;
  rootLabel: string;
  name: string;
  description: string;
  fileCount: number;
  status: "ready" | "imported" | "name-conflict" | "invalid";
  detail: string;
};

export type DiscoveryRoot = {
  label: string;
  path: string;
  exists: boolean;
  count: number;
};

export type DiscoveryScan = {
  roots: DiscoveryRoot[];
  skills: DiscoveredSkill[];
};

export type BulkImportResult = {
  imported: Skill[];
  failed: { source: string; name: string; reason: string }[];
};

export type MarketplaceSkill = {
  id: string;
  name: string;
  source: string;
  skillId: string;
  installs: number | null;
  description?: string;
  url: string;
  githubRepo: string | null;
};

export type MarketplacePreview = {
  skill: MarketplaceSkill;
  markdown: string;
  files: string[];
  repoPath: string;
  branch: string;
  alreadyInLibrary: boolean;
};

export type McpToolSummary = {
  name: string;
  title: string;
  description: string;
};

export type McpServerEntry = {
  name: string;
  origin: "codex-config" | "plugin";
  pluginId?: string;
  transport: "stdio" | "http" | "unknown";
  enabled: boolean;
  command?: string;
  args?: string[];
  url?: string;
  envKeys: string[];
  authStatus?: string;
  tools?: McpToolSummary[];
  statusDetail?: string;
};

export type McpInventory = {
  servers: McpServerEntry[];
  source: "codex-cli" | "config-fallback";
  note?: string;
};

export type NewMcpServerInput = {
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  bearerTokenEnvVar?: string;
};

export type View = {
  skills: Skill[];
  projects: Project[];
  deployments: Deployment[];
  loadouts: Loadout[];
  projectPlugins: ProjectPlugin[];
};

export interface SpellbookApi {
  view(): Promise<View>;
  prepareDemo(): Promise<{ skill: Skill; project: Project }>;
  importSkill(): Promise<Skill | null>;
  addProject(): Promise<Project | null>;
  documents(skillId: string): Promise<SkillDocuments>;
  saveMetadata(skillId: string, metadata: SkillMetadata): Promise<void>;
  saveSkill(skillId: string, text: string): Promise<void>;
  uninstall(skillId: string): Promise<void>;
  addToLoadout(skillId: string, loadoutId: string | null, newName: string): Promise<void>;
  removeFromLoadout(skillId: string, loadoutId: string): Promise<void>;
  listPlugins(): Promise<PluginInventory>;
  setPluginEnabled(pluginId: string, enabled: boolean): Promise<PluginToggleResult>;
  inspectPlugin(pluginId: string, version: string | null): Promise<PluginBundle>;
  readPluginSkill(pluginId: string, version: string | null, path: string): Promise<string>;
  readPluginTools(pluginId: string, version: string | null): Promise<PluginTools>;
  createLoadout(name: string): Promise<string>;
  addPluginToLoadout(loadoutId: string | null, plugin: LoadoutPlugin, newName?: string): Promise<void>;
  removePluginFromLoadout(loadoutId: string, pluginId: string): Promise<void>;
  assignPluginToProject(projectId: string, plugin: LoadoutPlugin): Promise<void>;
  removePluginFromProject(projectId: string, pluginId: string): Promise<void>;
  previewLoadout(loadoutId: string, projectId: string): Promise<LoadoutReview>;
  applyLoadout(token: string, enablePlugins: boolean): Promise<LoadoutApplyResult>;
  preview(skillId: string, projectId: string): Promise<Review>;
  apply(token: string): Promise<Deployment>;
  remove(id: string): Promise<Deployment>;
  inspect(id: string): Promise<Deployment>;
  openInCodex(request: CodexHandoffRequest): Promise<CodexHandoffResult>;
  scanKnownSkills(): Promise<DiscoveryScan>;
  scanFolderForSkills(): Promise<DiscoveryScan | null>;
  previewDiscoveredSkill(folder: string): Promise<string>;
  bulkImportSkills(folders: string[]): Promise<BulkImportResult>;
  searchMarketplace(query: string): Promise<MarketplaceSkill[]>;
  previewMarketplaceSkill(skill: MarketplaceSkill): Promise<MarketplacePreview>;
  installMarketplaceSkill(skill: MarketplaceSkill): Promise<Skill>;
  listMcpServers(): Promise<McpInventory>;
  inspectMcpTools(serverName: string): Promise<{ authStatus?: string; tools: McpToolSummary[]; detail: string }>;
  setMcpServerEnabled(name: string, enabled: boolean): Promise<{ name: string; enabled: boolean; detail: string }>;
  addMcpServer(input: NewMcpServerInput): Promise<{ name: string; detail: string }>;
  removeMcpServer(name: string): Promise<{ name: string; detail: string }>;
}
