export const globalScope = "00000000-0000-0000-0000-000000000001";
export type SkillMetadata = { category: string; tags: string[]; rating: number; sourceUrl: string };
export type Skill = SkillMetadata & { id: string; name: string; description: string; source: string; files: string[] };
export type SkillDocuments = { skill: string; readme: string | null; commands: string[] };
export type Project = { id: string; name: string; root: string };
export type Loadout = { id: string; name: string; skillIds: string[] };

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
  preview(skillId: string, projectId: string): Promise<Review>;
  apply(token: string): Promise<Deployment>;
  remove(id: string): Promise<Deployment>;
  inspect(id: string): Promise<Deployment>;
}
