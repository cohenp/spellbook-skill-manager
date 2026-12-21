import { contextBridge, ipcRenderer } from "electron";
import type { SpellbookApi } from "../shared/contracts.js";

const api: SpellbookApi = {
  view: () => ipcRenderer.invoke("spellbook:view"),
  prepareDemo: () => ipcRenderer.invoke("spellbook:prepare-demo"),
  importSkill: () => ipcRenderer.invoke("spellbook:import"),
  addProject: () => ipcRenderer.invoke("spellbook:add-project"),
  documents: skillId => ipcRenderer.invoke("spellbook:documents", skillId),
  saveMetadata: (skillId, metadata) => ipcRenderer.invoke("spellbook:save-metadata", skillId, metadata),
  saveSkill: (skillId, text) => ipcRenderer.invoke("spellbook:save-skill", skillId, text),
  uninstall: skillId => ipcRenderer.invoke("spellbook:uninstall", skillId),
  addToLoadout: (skillId, loadoutId, name) => ipcRenderer.invoke("spellbook:add-to-loadout", skillId, loadoutId, name),
  removeFromLoadout: (skillId, loadoutId) => ipcRenderer.invoke("spellbook:remove-from-loadout", skillId, loadoutId),
  listPlugins: () => ipcRenderer.invoke("spellbook:list-plugins"),
  inspectPlugin: (pluginId, version) => ipcRenderer.invoke("spellbook:inspect-plugin", pluginId, version),
  readPluginSkill: (pluginId, version, path) => ipcRenderer.invoke("spellbook:read-plugin-skill", pluginId, version, path),
  readPluginTools: (pluginId, version) => ipcRenderer.invoke("spellbook:read-plugin-tools", pluginId, version),
  createLoadout: name => ipcRenderer.invoke("spellbook:create-loadout", name),
  addPluginToLoadout: (loadoutId, plugin, name = "") => ipcRenderer.invoke("spellbook:add-plugin-to-loadout", loadoutId, plugin, name),
  removePluginFromLoadout: (loadoutId, pluginId) => ipcRenderer.invoke("spellbook:remove-plugin-from-loadout", loadoutId, pluginId),
  preview: (skillId, projectId) => ipcRenderer.invoke("spellbook:preview", skillId, projectId),
  apply: token => ipcRenderer.invoke("spellbook:apply", token),
  remove: id => ipcRenderer.invoke("spellbook:remove", id),
  inspect: id => ipcRenderer.invoke("spellbook:inspect", id),
};

contextBridge.exposeInMainWorld("spellbook", api);
