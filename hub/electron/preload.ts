import type { Bridge, Calls } from "../shared.ts";
import { contextBridge, ipcRenderer } from "electron";

// Only these methods cross the isolated world boundary. No IPC handle or path API.
function invoke<K extends keyof Calls>(key: K): Calls[K] {
  return (async (...args: unknown[]) => {
    const reply = await ipcRenderer.invoke("alrai:" + key, ...args);
    if (reply.error) throw new Error(reply.error);
    return reply.result;
  }) as Calls[K];
}

// In the isolated world, only allow shell actions during a real click.
let click: MouseEvent | undefined;
window.addEventListener("click", event => { click = event; }, true);
function requireClick() {
  if (!click?.isTrusted || !click.eventPhase) throw new Error("Click the link or button to open it.");
  click = undefined;
}

let claimed = false;
const bridge: Bridge = {
  overview: invoke("overview"),
  // Only the shell claims this once, before importing any plugin screen.
  // Each screen then receives its own bound run(command, args) closure.
  takePluginRunner() {
    if (claimed) throw new Error("The plugin bridge is already in use.");
    claimed = true;
    return {
      run: invoke("run"),
      async openLink(url: string) { requireClick(); await invoke("openLink")(url); },
      async reveal(id: string, path: string) { requireClick(); await invoke("reveal")(id, path); },
    };
  },
  chat: invoke("chat"),
  stop: invoke("stop"),
  providerStatus: invoke("providerStatus"),
  openInstall: invoke("openInstall"),
  setup: invoke("setup"),
  add: invoke("add"),
  edit: invoke("edit"),
  rename: invoke("rename"),
  remove: invoke("remove"),
  search: invoke("search"),
  accept: invoke("accept"),
  dismiss: invoke("dismiss"),
  dismissReminder: invoke("dismissReminder"),
  forget: invoke("forget"),
  login: invoke("login"),
  loginRedirect: invoke("loginRedirect"),
  copyLoginLink: invoke("copyLoginLink"),
  logout: invoke("logout"),
  planModels: invoke("planModels"),
  manageUsage: invoke("manageUsage"),
  configure: invoke("configure"),
  forgetKey: invoke("forgetKey"),
};
contextBridge.exposeInMainWorld("alrai", bridge);
ipcRenderer.on("alrai:notice", (_event, detail) =>
  window.dispatchEvent(new CustomEvent("alrai-notice", { detail })));
ipcRenderer.on("alrai:reminder", (_event, detail) =>
  window.dispatchEvent(new CustomEvent("alrai-reminder", { detail })));
ipcRenderer.on("alrai:refresh", () => window.dispatchEvent(new Event("alrai-refresh")));
ipcRenderer.on("alrai:chat-update", (_event, detail) =>
  window.dispatchEvent(new CustomEvent("alrai-chat-update", { detail })));
