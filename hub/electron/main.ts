import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, Notification, screen, session, shell } from "electron";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { dataHome, localDay, now } from "@alrai/kit";
import { planner } from "@alrai/planner";
import { Memory } from "@alrai/memory";
import { actions } from "./service.ts";

if (process.platform === "win32") app.setAppUserModelId("Alrai");

const dist = join(import.meta.dirname, "../dist");
const index = join(dist, "index.html");

function localFile(base: string, url: string) {
  try { return relative(base, fileURLToPath(url)); }
  catch { return undefined; }
}

// Neither the renderer nor model output can supply a URL.
async function openInstall(provider: "claude" | "codex") {
  if (provider !== "claude" && provider !== "codex") throw new Error("Choose Claude Code or Codex.");
  const url = provider === "claude" ? "https://code.claude.com/docs/en/quickstart" : "https://learn.chatgpt.com/docs/codex/cli";
  await shell.openExternal(url);
}

function connect() {
  // The renderer only loads files from its own build. All other I/O belongs to the engine.
  session.defaultSession.webRequest.onBeforeRequest((request, done) => {
    const file = localFile(dist, request.url);
    done({ cancel: !file || file.startsWith("..") || isAbsolute(file) });
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const memory = new Memory(dataHome());
  const service = actions(memory, update => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send("alrai:chat-update", update);
  });
  for (const [name, run] of Object.entries({ ...service, openInstall })) {
    ipcMain.handle("alrai:" + name, async (event, ...args) => {
      if (event.senderFrame !== event.sender.mainFrame || localFile(index, event.senderFrame.url) !== "") {
        throw new Error("Open Alrai to do this.");
      }
      try {
        return { result: await Reflect.apply(run, undefined, args) };
      } catch (error) {
        // Electron logs rejected handlers, including user-entered names and file paths.
        return { error: error instanceof Error ? error.message : "Couldn’t finish that change." };
      }
    });
  }
  // Memory.refresh owns the once-per-local-day check, including missed nights.
  let day = localDay(now(memory.home));
  const timer = setInterval(() => {
    try {
      const today = localDay(now(memory.home));
      if (today !== day) {
        memory.refresh();
        day = today;
        for (const win of BrowserWindow.getAllWindows()) win.webContents.send("alrai:day");
      }
    } catch { console.warn("Could not refresh memory. Will retry."); }
  }, 60_000);
  let since: string | undefined;
  let previous = new Set<string>();
  function remind() {
    try {
      const through = now(memory.home);
      // Include new reminders created during this minute, even with a paused clock.
      const minute = Math.floor(Date.parse(through) / 60_000) * 60_000;
      const after = since && Date.parse(since) < minute ? since : undefined;
      const due = planner(memory.home, { command: "reminders", since: after });
      const key = (item: typeof due[number]) => [item.id, item.day, item.time, item.reminder].join("/");
      const reminders = due.filter(item => !previous.has(key(item)));
      previous = new Set(due.map(key));
      since = through;
      if (!reminders.length) return;
      const body = reminders.map(item => item.time + " · " + item.title).join("\n");
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send("alrai:reminder", body);
      if (Notification.isSupported()) new Notification({ title: "Planner", body }).show();
    } catch { console.warn("Could not check Planner reminders. Will retry."); }
  }
  app.once("browser-window-created", (_, win) => win.webContents.once("did-finish-load", remind));
  const alerts = setInterval(remind, 15_000);
  app.once("will-quit", () => { clearInterval(alerts); clearInterval(timer); memory.close(); });
}

function openWindow() {
  const window = new BrowserWindow({
    title: "Alrai",
    width: 1440,
    height: 900,
    minWidth: 720,
    minHeight: 520,
    useContentSize: true,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0A0A09" : "#E3DFCF",
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: join(import.meta.dirname, "preload.cjs"),
    },
  });

  const { width, height } = screen.getDisplayMatching(window.getBounds()).workAreaSize;
  const [outerWidth, outerHeight] = window.getSize();
  if (outerWidth > width || outerHeight > height) {
    window.setSize(Math.min(width, outerWidth), Math.min(height, outerHeight));
    window.center();
  }

  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  window.once("ready-to-show", () => window.show());
  void window.loadFile(index);
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  connect();
  openWindow();
  app.on("activate", () => {
    if (!BrowserWindow.getAllWindows().length) openWindow();
  });
}).catch(error => {
  dialog.showErrorBox("Couldn’t open Alrai", "Check your data folder and try again.\n" + error.message);
  app.quit();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
