import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, Notification, screen, session, shell } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { dataHome, id, localDay, now, pathIn, save } from "@alrai/kit";
import { clockStyle, displayTime, setClockStyle } from "@alrai/kit/day";
import { bundled } from "./bundled.ts";
import type { CalendarItem } from "../shared.ts";
import { Memory } from "@alrai/memory";
import { isApi, apiProviders, type ApiId } from "@alrai/ai/catalog";
import { actions } from "./service.ts";

if (process.platform === "win32") app.setAppUserModelId("Alrai");

const dist = join(import.meta.dirname, "../dist");
const index = join(dist, "index.html");

function localFile(base: string, url: string) {
  try { return relative(base, fileURLToPath(url)); }
  catch { return undefined; }
}

// Neither the renderer nor model output can supply a URL.
async function openInstall(provider: "claude" | "codex" | ApiId) {
  if (isApi(provider)) return shell.openExternal(apiProviders[provider].keys);
  if (provider !== "claude" && provider !== "codex") throw new Error("Choose Claude Code or Codex.");
  const url = provider === "claude" ? "https://code.claude.com/docs/en/quickstart" : "https://learn.chatgpt.com/docs/codex/cli";
  await shell.openExternal(url);
}

// Windows lets the member override the regional 12/24-hour default.
async function readClockStyle() {
  const root = process.env.SystemRoot;
  if (process.platform !== "win32" || !root || !isAbsolute(root)) return;
  try {
    const { stdout } = await promisify(execFile)(join(root, "System32", "reg.exe"),
      ["query", "HKCU\\Control Panel\\International", "/v", "iTime"], { windowsHide: true, timeout: 1500 });
    const mode = stdout.match(/^\s*iTime\s+REG_SZ\s+([01])\s*$/im)?.[1];
    if (mode) setClockStyle({ ...clockStyle(), hour12: mode === "0" });
  } catch { /* Use the system locale if the registry is unavailable. */ }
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
  const plugins = bundled(memory.home);
  const calendar = plugins.list.find(p => p.calendar && p.screen);
  const service = actions(memory, plugins, update => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send("alrai:chat-update", update);
  });
  const alertsById = new Map<string, string[]>();
  const dismissed = new Set<string>();
  const dismissalFile = () => pathIn(memory.home, "hub/reminders.json");
  try {
    if (existsSync(dismissalFile())) {
      const keys = JSON.parse(readFileSync(dismissalFile(), "utf8"));
      if (Array.isArray(keys)) for (const key of keys) if (typeof key === "string") dismissed.add(key);
    }
  } catch { console.warn("Could not read dismissed reminders."); }
  function dismissReminder(token: string) {
    const keys = alertsById.get(token);
    if (!keys) return;
    const today = localDay(now(memory.home));
    for (const key of dismissed) if (key.slice(0, 10) < today) dismissed.delete(key);
    for (const key of keys) dismissed.add(key);
    save(dismissalFile(), JSON.stringify([...dismissed]));
    alertsById.delete(token);
  }
  for (const [name, run] of Object.entries({ ...service, openInstall, dismissReminder })) {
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
  function refreshWindows() {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send("alrai:refresh");
  }
  // The stdio connector can add or resolve requests while the hub stays in focus.
  let pending = "";
  const approvals = setInterval(async () => {
    try {
      const ids = JSON.stringify((await plugins.pending()).map(({ plugin, item }) => [plugin, item.id, item.stale]));
      if (ids !== pending) { pending = ids; refreshWindows(); }
    } catch { console.warn("Could not check approvals. Will retry."); }
  }, 3000);
  // Memory.refresh owns the once-per-local-day check, including missed nights.
  let day = localDay(now(memory.home));
  const timer = setInterval(() => {
    try {
      const today = localDay(now(memory.home));
      if (today !== day) {
        memory.refresh();
        day = today;
        refreshWindows();
      }
    } catch { console.warn("Could not refresh memory. Will retry."); }
  }, 60_000);
  let since: string | undefined;
  let previous = new Set<string>();
  async function remind() {
    if (!calendar) return;
    try {
      const through = now(memory.home);
      // Include new reminders created during this minute, even with a paused clock.
      const minute = Math.floor(Date.parse(through) / 60_000) * 60_000;
      const after = since && Date.parse(since) < minute ? since : undefined;
      const due = await plugins.bind(calendar.id)("reminders", {
        ...(after && { since: after }), catchUp: !since,
      }) as CalendarItem[];
      const key = (item: typeof due[number]) => [item.day, item.id, item.time, item.reminder].join("/");
      const reminders = due.filter(item => !previous.has(key(item)) && !dismissed.has(key(item)));
      previous = new Set(due.map(key));
      since = through;
      if (!reminders.length) return;
      const body = reminders.map(item => displayTime(item.time) + " · " + item.title).join("\n");
      const token = id("alert");
      alertsById.set(token, reminders.map(key));
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send("alrai:reminder", { token, body });
      if (Notification.isSupported()) new Notification({ title: calendar.name, body }).show();
    } catch { console.warn("Could not check reminders. Will retry."); }
  }
  app.once("browser-window-created", (_, win) => win.webContents.once("did-finish-load", remind));
  if (plugins.schedules.length) app.once("browser-window-created", (_, win) => {
    win.once("ready-to-show", () => {
      // Start once after the first paint, independent of subsequent windows.
      try {
        const worker = new Worker(join(import.meta.dirname, "schedule.js"), { workerData: { home: memory.home } });
        worker.on("message", (notice: string) => {
          for (const window of BrowserWindow.getAllWindows()) window.webContents.send("alrai:notice", notice);
          refreshWindows();
        });
        worker.on("error", () => console.warn("Plugin schedules stopped."));
        app.once("will-quit", () => { void worker.terminate(); });
      } catch { console.warn("Couldn’t start plugin schedules."); }
    });
  });
  const alerts = setInterval(remind, 15_000);
  app.once("will-quit", () => { clearInterval(approvals); clearInterval(alerts); clearInterval(timer); memory.close(); });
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

app.whenReady().then(async () => {
  await readClockStyle();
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
