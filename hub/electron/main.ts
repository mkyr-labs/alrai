import { app, BrowserWindow, Menu, nativeTheme } from "electron";
import { join } from "node:path";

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
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });

  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  window.once("ready-to-show", () => window.show());
  void window.loadFile(join(import.meta.dirname, "../dist/index.html"));
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  openWindow();
  app.on("activate", () => {
    if (!BrowserWindow.getAllWindows().length) openWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
