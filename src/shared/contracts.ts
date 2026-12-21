export const globalScope = "00000000-0000-0000-0000-000000000001";
export const skillCategories = ["Development", "Testing", "Machine learning", "Research", "Learning", "Design", "Writing", "Career", "Productivity", "Other"] as const;
export type SkillMetadata = { category: string; tags: string[]; rating: number; sourceUrl: string };
export type Skill = SkillMetadata & { id: string; name: string; description: string; source: string; files: string[] };
export type SkillDocuments = { skill: string; readme: string | null; commands: string[] };
export type Project = { id: string; name: string; root: string };
export type InstalledPlugin = { id: string; name: string; marketplace: string; version: string | null; enabled: boolean; description?: string };
export type PluginInventory = { plugins: InstalledPlugin[]; coverage: "installed" | "partial" | "local-only" };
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

export type View = {
  skills: Skill[];
  projects: Project[];
  deployments: Deployment[];
  loadouts: Loadout[];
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
  inspectPlugin(pluginId: string, version: string | null): Promise<PluginBundle>;
  readPluginSkill(pluginId: string, version: string | null, path: string): Promise<string>;
  readPluginTools(pluginId: string, version: string | null): Promise<PluginTools>;
  createLoadout(name: string): Promise<string>;
  addPluginToLoadout(loadoutId: string | null, plugin: LoadoutPlugin, newName?: string): Promise<void>;
  removePluginFromLoadout(loadoutId: string, pluginId: string): Promise<void>;
  preview(skillId: string, projectId: string): Promise<Review>;
  apply(token: string): Promise<Deployment>;
  remove(id: string): Promise<Deployment>;
  inspect(id: string): Promise<Deployment>;
}
