import { contextBridge, ipcRenderer } from "electron";
import type { SpellbookApi } from "../shared/contracts.js";

const api: SpellbookApi = {
  view: () => ipcRenderer.invoke("spellbook:view"),
  importSkill: () => ipcRenderer.invoke("spellbook:import"),
  addProject: () => ipcRenderer.invoke("spellbook:add-project"),
  assign: (skillId, projectId) => ipcRenderer.invoke("spellbook:assign", skillId, projectId),
  unassign: (skillId, projectId) => ipcRenderer.invoke("spellbook:unassign", skillId, projectId),
  preview: (skillId, projectId) => ipcRenderer.invoke("spellbook:preview", skillId, projectId),
  apply: token => ipcRenderer.invoke("spellbook:apply", token),
  undo: id => ipcRenderer.invoke("spellbook:undo", id),
};

contextBridge.exposeInMainWorld("spellbook", api);
