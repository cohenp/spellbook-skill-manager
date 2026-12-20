import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { observeSkill } from "./codex.js";
import { Spellbook } from "./spellbook.js";

const page = fileURLToPath(new URL("../renderer/index.html", import.meta.url));
const localPage = pathToFileURL(page).href;
let window: BrowserWindow | undefined;
let store: Spellbook;
let work: Promise<unknown> = Promise.resolve();

function id(value: unknown) {
  if (typeof value !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value)) {
    throw new Error("Invalid Spellbook record.");
  }
  return value;
}

function action(name: string, handler: (...args: unknown[]) => unknown) {
  ipcMain.handle("spellbook:" + name, (event, ...args) => {
    if (event.sender !== window?.webContents || event.senderFrame?.url !== localPage ||
        event.senderFrame !== event.sender.mainFrame) {
      throw new Error("This action is only available inside Spellbook.");
    }
    const next = work.then(() => handler(...args));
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
  store = new Spellbook(app.getPath("userData"), observeSkill);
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
  action("view", () => store.view());
  action("import", async () => { const folder = await chooseFolder("Choose a local skill folder"); return folder ? store.importSkill(folder) : null; });
  action("add-project", async () => { const folder = await chooseFolder("Choose a project folder"); return folder ? store.addProject(folder) : null; });
  action("assign", (skill, project) => store.assign(id(skill), id(project)));
  action("unassign", (skill, project) => store.unassign(id(skill), id(project)));
  action("preview", (skill, project) => store.preview(id(skill), id(project)));
  action("apply", token => store.apply(id(token)));
  action("undo", deployment => store.undo(id(deployment)));
  await window.loadFile(page);
}

void app.whenReady().then(open).catch(error => {
  dialog.showErrorBox("Spellbook could not start", error instanceof Error ? error.message : String(error));
  app.quit();
});
app.on("window-all-closed", () => app.quit());
app.on("will-quit", () => store?.close());
