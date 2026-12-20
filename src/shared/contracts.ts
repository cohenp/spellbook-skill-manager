export type Skill = { id: string; name: string; description: string; source: string; files: string[] };
export type Project = { id: string; name: string; root: string };
export type Assignment = { skillId: string; projectId: string };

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

export type Review = Assignment & {
  token: string;
  skillName: string;
  projectName: string;
  destination: string;
  files: string[];
};

export type View = {
  skills: Skill[];
  projects: Project[];
  assignments: Assignment[];
  deployments: Deployment[];
};

export interface SpellbookApi {
  view(): Promise<View>;
  importSkill(): Promise<Skill | null>;
  addProject(): Promise<Project | null>;
  assign(skillId: string, projectId: string): Promise<void>;
  unassign(skillId: string, projectId: string): Promise<void>;
  preview(skillId: string, projectId: string): Promise<Review>;
  apply(token: string): Promise<Deployment>;
  undo(id: string): Promise<Deployment>;
}
