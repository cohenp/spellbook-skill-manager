import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { listInstalledPlugins, observeSkill, readConnectorTools } from "./codex.js";
import { inspectPluginBundle, readBundledSkill } from "./plugin-bundle.js";
import type { LoadoutPlugin, SkillMetadata } from "../shared/contracts.js";
import type { Spellbook } from "./spellbook.js";

const page = fileURLToPath(new URL("../renderer/index.html", import.meta.url));
const localPage = pathToFileURL(page).href;
let window: BrowserWindow | undefined;
let store: Spellbook | undefined;
let loadingStore: Promise<Spellbook> | undefined;
let work: Promise<unknown> = Promise.resolve();

function id(value: unknown) {
  if (typeof value !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value)) {
    throw new Error("Invalid Spellbook record.");
  }
  return value;
}

function text(value: unknown, max: number) {
  if (typeof value !== "string" || value.length > max) throw new Error("The submitted text is too long or invalid.");
  return value;
}

function getStore() {
  loadingStore ??= import("./spellbook.js").then(({ Spellbook }) => {
    store = new Spellbook(app.getPath("userData"), observeSkill);
    return store;
  });
  return loadingStore;
}

function action(name: string, handler: (service: Spellbook, ...args: unknown[]) => unknown, queue = true) {
  ipcMain.handle("spellbook:" + name, (event, ...args) => {
    if (event.sender !== window?.webContents || event.senderFrame?.url !== localPage ||
        event.senderFrame !== event.sender.mainFrame) {
      throw new Error("This action is only available inside Spellbook.");
    }
    const run = async () => handler(await getStore(), ...args);
    if (!queue) return run();
    const next = work.then(run);
    work = next.catch(() => {});
    return next;
  });
}

async function chooseFolder(title: string) {
  if (!window) return null;
  const choice = await dialog.showOpenDialog(window, { title, properties: ["openDirectory"] });
  return choice.canceled ? null : (choice.filePaths[0] ?? null);
}

async function open() {
  app.setName("Spellbook");
  // The override is useful for isolated installations and acceptance fixtures.
  if (process.env.SPELLBOOK_DATA_DIR) app.setPath("userData", resolve(process.env.SPELLBOOK_DATA_DIR));
  window = new BrowserWindow({
    width: 1150, height: 780, minWidth: 640, minHeight: 520,
    title: "Spellbook Skill Manager",
    webPreferences: {
      preload: fileURLToPath(new URL("../preload/index.cjs", import.meta.url)),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  action("view", service => service.view());
  action("prepare-demo", service => service.prepareDemo(readFileSync(new URL("../../demo/spellbook-demo-check/SKILL.md", import.meta.url))));
  action("import", async service => { const folder = await chooseFolder("Choose a local skill folder"); return folder ? service.importSkill(folder) : null; });
  action("add-project", async service => { const folder = await chooseFolder("Choose a project folder"); return folder ? service.addProject(folder) : null; });
  action("documents", (service, skill) => service.documents(id(skill)));
  action("save-metadata", (service, skill, metadata) => service.saveMetadata(id(skill), metadata as SkillMetadata));
  action("save-skill", (service, skill, markdown) => service.saveSkill(id(skill), text(markdown, 1024 * 1024)));
  action("uninstall", (service, skill) => service.uninstall(id(skill)));
  action("add-to-loadout", (service, skill, loadout, name) =>
    service.addToLoadout(id(skill), loadout === null ? null : id(loadout), text(name, 80)));
  action("remove-from-loadout", (service, skill, loadout) => service.removeFromLoadout(id(skill), id(loadout)));
  action("list-plugins", () => listInstalledPlugins(), false);
  action("inspect-plugin", (_service, plugin, version) => inspectPluginBundle(text(plugin, 512), version === null ? null : text(version, 192)), false);
  action("read-plugin-skill", (_service, plugin, version, path) =>
    readBundledSkill(text(plugin, 512), version === null ? null : text(version, 192), text(path, 2048)), false);
  action("read-plugin-tools", (_service, plugin, version) =>
    readConnectorTools(inspectPluginBundle(text(plugin, 512), version === null ? null : text(version, 192)).connectors), false);
  action("create-loadout", (service, name) => service.createLoadout(text(name, 80)));
  action("add-plugin-to-loadout", (service, loadout, plugin, name) =>
    service.addPluginToLoadout(loadout === null ? null : id(loadout), plugin as LoadoutPlugin, text(name, 80)));
  action("remove-plugin-from-loadout", (service, loadout, plugin) => service.removePluginFromLoadout(id(loadout), text(plugin, 512)));
  action("preview", (service, skill, project) => service.preview(id(skill), id(project)));
  action("apply", (service, token) => service.apply(id(token)));
  action("remove", (service, deployment) => service.remove(id(deployment)));
  action("inspect", (service, deployment) => service.inspect(id(deployment)));
  await window.loadFile(page);
}

void app.whenReady().then(open).catch(error => {
  dialog.showErrorBox("Spellbook could not start", error instanceof Error ? error.message : String(error));
  app.quit();
});
app.on("window-all-closed", () => app.quit());
app.on("will-quit", () => store?.close());
