import type { Bridge } from "../shared.ts";
import { contextBridge, ipcRenderer } from "electron";

// Only these methods cross the isolated world boundary. No IPC handle or path API.
function invoke<K extends keyof Bridge>(key: K): Bridge[K] {
  return (async (...args: unknown[]) => {
    const reply = await ipcRenderer.invoke("alrai:" + key, ...args);
    if (reply.error) throw new Error(reply.error);
    return reply.result;
  }) as Bridge[K];
}

const bridge: Bridge = {
  overview: invoke("overview"),
  plan: invoke("plan"),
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
ipcRenderer.on("alrai:reminder", (_event, detail) =>
  window.dispatchEvent(new CustomEvent("alrai-reminder", { detail })));
ipcRenderer.on("alrai:refresh", () => window.dispatchEvent(new Event("alrai-refresh")));
ipcRenderer.on("alrai:chat-update", (_event, detail) =>
  window.dispatchEvent(new CustomEvent("alrai-chat-update", { detail })));
