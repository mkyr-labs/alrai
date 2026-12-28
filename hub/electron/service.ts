import { existsSync, readFileSync } from "node:fs";
import { clipboard, shell } from "electron";
import { pluginPath, webLink } from "./links.ts";
import { chatGPT, exchange, type Interaction, type SignIn, apiProvider, checkKey, installed, KeyRejected, localProvider, selectedProvider } from "@alrai/ai";
import { apiProviders, isApi, usageURL, type ApiId } from "@alrai/ai/catalog";
import { protection, requireEncryption, readKey, removeKey, storeKey } from "./keys.ts";
import type { bundled } from "./bundled.ts";
import { chat } from "@alrai/assistant";
import { clockStyle, displayDate, displayTime } from "@alrai/kit/day";
import { headerLinks, id, localDay, mapPath, now, pathIn, readPage, removeLeaf, save, writePage } from "@alrai/kit";
import { Memory, sessions } from "@alrai/memory";
import { available, providers, starters, unavailable, type CalendarItem, type Settings, type Readiness, type Job, type ChatUpdate } from "../shared.ts";

function string(value: unknown) {
  if (typeof value !== "string") throw new Error("Enter text.");
  return value;
}

function name(value: string) {
  const title = string(value).trim();
  if (!title || title.length > 64 || /[\r\n\0]/.test(title)) throw new Error("Use a name with 1 to 64 characters.");
  return title;
}

function branch(title: string, parent?: string) {
  const slug = title.normalize("NFC").replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "");
  const safe = !slug || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(slug) ? id("page-") : slug;
  return mapPath((parent ? parent + "/" : "map:") + safe);
}

function preferences(input: Settings): Settings {
  if (!Object.hasOwn(providers, string(input.provider))) throw new Error("Choose an AI provider.");
  const server = string(input.server).trim();
  const model = string(input.model).trim();
  if (input.provider === "local") {
    localProvider(server, model); // use the engine's loopback-only validation
    if (!model) throw new Error("Enter the name of the loaded model.");
  }
  function names(id: ApiId) {
    const pair = input.models?.[id] ?? apiProviders[id];
    return { chat: string(pair.chat).trim(), memory: string(pair.memory).trim() };
  }
  const models = { openai: names("openai"), anthropic: names("anthropic"), openrouter: names("openrouter") };
  const planModels = input.planModels && {
    chat: string(input.planModels.chat), memory: string(input.planModels.memory),
  };
  return { provider: input.provider, server, model, models, planModels };
}

function select(settings: Settings) {
  process.env.ALRAI_PROVIDER = settings.provider;
  process.env.ALRAI_LOCAL_URL = settings.server;
  process.env.ALRAI_LOCAL_MODEL = settings.model;
  delete process.env.ALRAI_CHAT_MODEL;
  delete process.env.ALRAI_MEMORY_MODEL;
}

async function programStatus(provider: "claude" | "codex" | "local", server: string): Promise<Readiness> {
  if (provider !== "local") return await installed(provider) ? "Found" : "Not found";
  try {
    const response = await fetch(new URL("/health", server), {
      redirect: "error", signal: AbortSignal.timeout(2500),
    });
    const body = response.ok && await response.json();
    if (body?.status === "ok") return "Ready";
  } catch { /* No local server, or not ready yet. */ }
  return "Not running";
}

export function actions(memory: Memory, plugins: ReturnType<typeof bundled>, notify: (event: ChatUpdate) => void = () => {}) {
  const home = memory.home;
  const calendar = plugins.list.find(p => p.calendar && p.screen);
  const config = pathIn(home, "hub/providers.json");
  const plan = chatGPT(home, protection);
  let pending: { controller: AbortController; link?: string; submit?: (redirect: string) => void } | undefined;
  const rejected = new Set<ApiId>();
  let configuring = false;
  let settings: Settings = {
    provider: (process.env.ALRAI_PROVIDER || "claude") as Settings["provider"],
    models: apiProviders,
    server: process.env.ALRAI_LOCAL_URL || "http://127.0.0.1:9931",
    model: process.env.ALRAI_LOCAL_MODEL || "Qwen3.5-4B-Q4_K_M",
  };
  let needsChoice = false;
  const jobs: Job[] = [];
  let active: AbortController | undefined;

  async function providerStatus(input: Settings): Promise<Readiness> {
    const { provider, server } = preferences(input);
    if (provider === "chatgpt") {
      try { return await plan.signedIn() ? "Ready" : "Not set"; }
      catch { return "Sign in again"; }
    }
    if (!isApi(provider)) return programStatus(provider, server);
    if (!await readKey(home, provider)) return "Not set";
    return rejected.has(provider) ? "Key rejected" : "Ready";
  }

  async function chatProvider() {
    const id = settings.provider;
    if (id === "chatgpt") return plan.provider(settings.planModels ?? {});
    if (!isApi(id)) return selectedProvider();
    const key = await readKey(home, id);
    if (!key) throw new Error(unavailable(id));
    return apiProvider(id, settings.models[id], key, () => rejected.add(id));
  }

  function ensureIdle() {
    if (active) throw new Error("Finish or stop the current chat before switching providers.");
    if (configuring) throw new Error("Wait for the provider check to finish.");
  }

  function useProvider(next: Settings) {
    save(pathIn(home, "hub/providers.json"), JSON.stringify(next, null, 2));
    select(next);
    settings = next;
    needsChoice = false;
  }

  // Only provider calls are serialized. Map edits and reads stay available.
  async function processQueue() {
    if (active) return;
    while (jobs.length) {
      const job = jobs[0];
      const controller = new AbortController();
      active = controller;
      const update: ChatUpdate = { jobs, finished: true };
      try {
        // Claude resolves its executable at launch. Codex uses the SDK after member sign-in.
        if (settings.provider === "codex" && !await installed("codex")) throw new Error(unavailable("codex"));
        const ai = await chatProvider();
        controller.signal.throwIfAborted();
        let lastUpdate = 0;
        const result = await chat(memory, job.message, job.session, ai, {
          tools: plugins.tools,
          signal: controller.signal,
          onPartial(text) {
            if (Date.now() - lastUpdate < 50) return;
            lastUpdate = Date.now();
            job.partial = text;
            notify({ jobs });
          },
          onReply(reply) {
            delete job.partial;
            job.reply = reply;
            notify({ jobs });
          },
        });
        if (controller.signal.aborted) update.notice = result.warning;
        else update.error = result.warning;
      } catch (error) {
        delete job.partial;
        if (!job.reply) update.restore = job;
        if (controller.signal.aborted) update.notice = "Stopped. Your message is back in the draft.";
        else update.error = error instanceof Error ? error.message : "Couldn’t reply. Try again.";
      } finally {
        jobs.shift();
        active = undefined;
        notify(update);
      }
    }
  }
  try {
    if (existsSync(config)) {
      settings = preferences(JSON.parse(readFileSync(config, "utf8")));
      select(settings);
    } else settings = preferences(settings);
  } catch {
    // Never fall back to a cloud provider when the saved choice cannot be read.
    needsChoice = true;
    settings.provider = "local";
  }

  function current(address: string, modified: number) {
    const page = readPage(home, string(address));
    if (!page || page.modified !== modified) throw new Error("This page changed. Copy your edits, then reopen it.");
    return page;
  }

  async function overview(session: string, day?: string, itemId?: string) {
    memory.refresh();
    const at = now(home);
    let plan: { today: CalendarItem[]; items: CalendarItem[]; todos: CalendarItem[]; linked?: CalendarItem } = { today: [], items: [], todos: [] };
    let planError = "";
    if (calendar) {
      try {
        const { today, items, todos, linked } = await plugins.bind(calendar.id)("view", itemId ? { itemId } : day ? { day } : {}) as typeof plan;
        plan = { today, items, todos, linked };
      } catch { planError = "Couldn’t open " + calendar.name + ". Check your " + calendar.name + " data folder and try again."; }
    }
    const pending = await plugins.pending();
    const chats = sessions(home, () => {}).map(({ address, title, last }) => ({
      address, title, at: last.at, preview: last.answer.slice(0, 160),
    })).sort((a, b) => b.at.localeCompare(a.at));
    const suggestions = memory.suggestions();
    return {
      at, clock: clockStyle(), plugins: plugins.list, calendar, pending, plan, planError,
      weekStart: localDay(at, -6), settings, needsChoice, chats, jobs,
      turns: session ? memory.visibleTurns(string(session), suggestions) : [],
      pages: memory.mapPages().map(({ address, title, modified, text, header }) => ({
        address, title, modified, text, headerLinks: headerLinks(header).filter(link => link.startsWith("map:")),
        related: memory.index.links(address).map(({ address, missing }) => ({ address, missing })),
      })),
      facts: memory.visibleFacts(), episodes: memory.episodes(), suggestions,
    };
  }

  return {
    overview,
    providerStatus,
    run(plugin: string, command: string, args?: Record<string, unknown>) {
      return plugins.bind(plugin)(command, args);
    },
    async openLink(url: string) {
      await shell.openExternal(webLink(url));
    },
    async reveal(plugin: string, file: string) {
      if (!plugins.list.some(p => p.screen && p.id === plugin)) throw new Error("Plugin not installed.");
      const { path, directory } = pluginPath(home, plugin, file);
      // Show other file types in the file manager, never launch an executable.
      if (!directory && !/\.md$/i.test(path)) return shell.showItemInFolder(path);
      if (await shell.openPath(path)) shell.showItemInFolder(path);
    },
    chat(session: string, message: string) {
      if (configuring) throw new Error("Wait for the provider check to finish.");
      if (needsChoice) throw new Error("Check your AI provider in Settings before sending.");
      if (!string(session)) throw new Error("Start a new chat.");
      if (!string(message).trim()) throw new Error("Enter a message.");
      jobs.push({ id: id("job"), session, message });
      notify({ jobs });
      void processQueue();
    },
    stop(key: string) {
      const index = jobs.findIndex(job => job.id === string(key));
      if (index === 0) active?.abort();
      if (index > 0) {
        const [restore] = jobs.splice(index, 1);
        notify({ jobs, restore, notice: "Removed from queue. Your message is back in the draft." });
      }
    },
    accept(id: string, edited?: string) {
      return memory.decide(string(id), "accept", edited === undefined ? undefined : string(edited));
    },
    dismiss(id: string) { memory.decide(string(id), "reject"); },
    forget(id: string) { return memory.forget(string(id)); },
    setup(starter: keyof typeof starters, title: string) {
      if (!Object.hasOwn(starters, string(starter)) || memory.mapPages().length) throw new Error("Check your current Map.");
      const root = branch(name(title));
      const pages = [root, ...starters[starter].map(child => branch(child, root))];
      if (pages.some(key => readPage(home, key))) throw new Error("That page already exists.");
      for (const key of pages) writePage(home, key, "", undefined, key === root ? name(title) : undefined);
      return root;
    },
    add(parent: string, title: string) {
      if (string(parent) && !readPage(home, parent)) throw new Error("Choose an existing page.");
      const key = branch(name(title), parent);
      if (readPage(home, key)) throw new Error("A page with this name already exists here.");
      return writePage(home, key, "", undefined, name(title)).address;
    },
    rename(address: string, modified: number, title: string) {
      const page = current(address, modified);
      writePage(home, page.address, page.text, undefined, name(title));
    },
    edit(address: string, modified: number, body: string, links?: string[]) {
      const page = current(address, modified);
      if (links && (!Array.isArray(links) || links.some(link => mapPath(string(link)) !== link))) {
        throw new Error("Choose a Map page to link.");
      }
      const other = headerLinks(page.header).filter(link => !link.startsWith("map:"));
      writePage(home, address, string(body), links ? [...other, ...links] : undefined);
    },
    remove(address: string, modified: number) {
      current(address, modified);
      removeLeaf(home, address);
    },
    async search(query: string) {
      const files = memory.index.search(string(query)).map(({ address, title, text }) => ({
        address, title, text: text.slice(0, 120),
      }));
      const results = [...await plugins.search(query), ...files];
      if (!calendar) return results;
      try {
        const today = localDay(now(home));
        const items = await plugins.bind(calendar.id)("search", { query }) as CalendarItem[];
        return [...items.slice(0, 12).map(item => ({
          address: calendar.id + ":" + item.id, title: item.title,
          text: [item.kind === "todo" ? "To-do" : "Event", displayDate(item.day, today), displayTime(item.time), item.detail].filter(Boolean).join(" · "),
          item,
        })), ...results];
      } catch { return results; }
    },
    manageUsage() { return shell.openExternal(usageURL); },
    async planModels(refresh = false) {
      if (!refresh) return plan.options(settings.planModels ?? {});
      ensureIdle();
      configuring = true;
      try { return await plan.options(settings.planModels ?? {}, true); }
      finally { configuring = false; }
    },
    async login(id: SignIn) {
      ensureIdle();
      if (id !== "chatgpt" && id !== "openrouter") throw new Error("Choose a sign-in provider.");
      configuring = true;
      const controller = new AbortController();
      pending = { controller };
      const input: Interaction = {
        signal: controller.signal,
        open(url) {
          if (!pending) return;
          pending.link = url;
          void shell.openExternal(url).catch(() => {}); // The copy button still works.
        },
        paste: () => new Promise(resolve => { if (pending) pending.submit = resolve; }),
      };
      try {
        await requireEncryption();
        const next = preferences({ ...settings, provider: id });
        if (id === "chatgpt") {
          const result = await plan.login(input);
          next.planModels = result.names;
        } else {
          const credential = await exchange(home, id, input);
          controller.signal.throwIfAborted();
          await storeKey(home, id, credential.access);
          rejected.delete(id);
        }
        useProvider(next);
        return next;
      } finally { pending = undefined; configuring = false; }
    },
    copyLoginLink() {
      if (!pending?.link) throw new Error("Wait for the sign-in link, then try again.");
      clipboard.writeText(pending.link);
    },
    loginRedirect(value?: string) {
      if (value === undefined) { pending?.controller.abort(); return; }
      if (!pending?.submit) throw new Error("Start sign-in first.");
      pending.submit(string(value).trim());
      pending.submit = undefined;
    },
    async logout(id: SignIn) {
      ensureIdle();
      configuring = true;
      try {
        if (id === "chatgpt") return await plan.logout();
        if (id !== "openrouter") throw new Error("Choose a sign-in provider.");
        removeKey(home, id);
        rejected.delete(id);
        return true;
      } finally { configuring = false; }
    },
    forgetKey(id: ApiId) {
      ensureIdle();
      removeKey(home, id);
      rejected.delete(id);
    },
    async configure(input: Settings, newKey = "") {
      ensureIdle();
      const next = preferences(input);
      const id = next.provider;
      configuring = true;
      try {
        if (id === "chatgpt") {
          const options = await plan.options(next.planModels ?? {});
          if (!options) throw new Error(unavailable(id));
          if (next.planModels && (next.planModels.chat !== options.names.chat || next.planModels.memory !== options.names.memory)) {
            throw new Error("Choose models from your ChatGPT plan.");
          }
          next.planModels = options.names;
        } else if (isApi(id)) {
          const pair = next.models[id];
          if (!pair.chat || !pair.memory) throw new Error("Enter both model names.");
          const supplied = string(newKey).trim();
          const key = supplied || await readKey(home, id);
          if (!key) throw new Error(unavailable(id));
          if (JSON.stringify(next).includes(key)) throw new Error("Only enter the key in the API key field.");
          try { await checkKey(id, key); }
          catch (error) {
            if (error instanceof KeyRejected && !supplied) rejected.add(id);
            throw error;
          }
          if (supplied) await storeKey(home, id, key);
          rejected.delete(id);
        } else if (!available(await providerStatus(next))) throw new Error(unavailable(id));
        useProvider(next);
      } finally { configuring = false; }
    },
  };
}

export type Actions = ReturnType<typeof actions>;
