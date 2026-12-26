import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, screen, session } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { dataHome, localDay, now } from "@alrai/kit";
import { Memory } from "@alrai/memory";
import { actions } from "./service.ts";

const index = join(import.meta.dirname, "../dist/index.html");
let busy = false;

function connect() {
  // The renderer only loads files from its own build. All other I/O belongs to the engine.
  const allowed = pathToFileURL(join(import.meta.dirname, "../dist")).href + "/";
  session.defaultSession.webRequest.onBeforeRequest((request, done) => {
    done({ cancel: !request.url.startsWith(allowed) });
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const memory = new Memory(dataHome());
  for (const [name, run] of Object.entries(actions(memory))) {
    ipcMain.handle("alrai:" + name, async (event, ...args) => {
      if (event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== pathToFileURL(index).href) {
        throw new Error("Open Alrai to do this.");
      }
      const read = name === "search" || name === "overview";
      if (busy && !read) throw new Error("Wait for the current reply to finish.");
      if (!read) busy = true;
      try {
        return { result: await Reflect.apply(run, undefined, args) };
      } catch (error) {
        // Electron logs rejected handlers, including user-entered names and file paths.
        return { error: error instanceof Error ? error.message : "Couldn’t finish that change." };
      } finally {
        if (!read) busy = false;
      }
    });
  }
  // Memory.refresh owns the once-per-local-day check, including missed nights.
  let day = localDay(now(memory.home));
  const timer = setInterval(() => {
    try {
      const today = localDay(now(memory.home));
      if (!busy && today !== day) {
        memory.refresh();
        day = today;
        for (const win of BrowserWindow.getAllWindows()) win.webContents.send("alrai:day");
      }
    } catch { console.warn("Could not refresh memory. Will retry."); }
  }, 60_000);
  app.once("will-quit", () => { clearInterval(timer); memory.close(); });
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
