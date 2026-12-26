import { existsSync, readFileSync } from "node:fs";
import { installed, localProvider, selectedProvider } from "@alrai/ai";
import { planner, planReply, type Change, type Decision, type View } from "@alrai/planner";
import { planIntent } from "@alrai/planner/intent";
import { chat } from "@alrai/assistant";
import { headerLinks, id, localDay, mapPath, now, pathIn, readPage, removeLeaf, save, writePage } from "@alrai/kit";
import { Memory, sessions, turns } from "@alrai/memory";
import { available, providers, starters, unavailable, type Settings, type Readiness, type Job, type ChatUpdate } from "../shared.ts";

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
  return { provider: input.provider, server, model };
}

function select(settings: Settings) {
  process.env.ALRAI_PROVIDER = settings.provider;
  process.env.ALRAI_LOCAL_URL = settings.server;
  process.env.ALRAI_LOCAL_MODEL = settings.model;
  delete process.env.ALRAI_CHAT_MODEL;
  delete process.env.ALRAI_MEMORY_MODEL;
}

async function providerStatus(input: Settings): Promise<Readiness> {
  const { provider, server } = preferences(input);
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

export function actions(memory: Memory, notify: (event: ChatUpdate) => void = () => {}) {
  const home = memory.home;
  const config = pathIn(home, "hub/providers.json");
  let settings: Settings = {
    provider: (process.env.ALRAI_PROVIDER || "claude") as Settings["provider"],
    server: process.env.ALRAI_LOCAL_URL || "http://127.0.0.1:9931",
    model: process.env.ALRAI_LOCAL_MODEL || "Qwen3.5-4B-Q4_K_M",
  };
  let needsChoice = false;
  const jobs: Job[] = [];
  let active: AbortController | undefined;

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
        const localCommand = planIntent(job.message);
        if (!localCommand && settings.provider === "codex" && !await installed("codex")) throw new Error(unavailable("codex"));
        controller.signal.throwIfAborted();
        const result = await chat(memory, job.message, job.session, localCommand ? undefined : selectedProvider(), {
          command: planReply(home),
          signal: controller.signal,
          onReply(reply) {
            job.reply = reply;
            notify({ jobs });
          },
        });
        if (controller.signal.aborted) update.notice = result.warning;
        else update.error = result.warning;
      } catch (error) {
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
    } else preferences(settings);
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

  function overview(session: string, plannerDay?: string) {
    memory.refresh();
    const at = now(home);
    let plan: View = { today: [], items: [], todos: [], pending: [] };
    let planError = "";
    try { plan = planner(home, { command: "view", day: plannerDay }); }
    catch { planError = "Couldn’t open Planner. Check your Planner data folder and try again."; }
    const chats = sessions(home, () => {}).map(({ address, title, last }) => ({
      address, title, at: last.at, preview: last.answer.slice(0, 160),
    })).sort((a, b) => b.at.localeCompare(a.at));
    return {
      at, plan, planError, weekStart: localDay(at, -6), settings, needsChoice, chats, jobs,
      turns: session ? turns(home, string(session), () => {}) : [],
      pages: memory.mapPages().map(({ address, title, modified, text, header }) => ({
        address, title, modified, text, headerLinks: headerLinks(header).filter(link => link.startsWith("map:")),
        related: memory.index.links(address).map(({ address, missing }) => ({ address, missing })),
      })),
      facts: memory.facts(true), episodes: memory.episodes(), suggestions: memory.suggestions(),
    };
  }

  return {
    overview,
    providerStatus,
    plan(input: Change | Decision) {
      switch (input.command) {
        case "approve": case "cancel": return planner(home, input);
        case "add": case "edit": case "delete": case "move": case "done": return planner(home, input);
        default: throw new Error("Unknown Planner action.");
      }
    },
    chat(session: string, message: string) {
      if (needsChoice && !planIntent(message)) throw new Error("Check your AI provider in Settings before sending.");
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
    forget(id: string) { memory.forget(string(id)); },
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
    search(query: string) {
      const results = memory.index.search(string(query)).map(({ address, title, text }) => ({
        address, title, text: text.slice(0, 120),
      }));
      try {
        const items = planner(home, { command: "search", query }).slice(0, 12);
        return [...items.map(item => ({
          address: "planner:" + item.id, title: item.title,
          text: [item.kind === "todo" ? "To-do" : "Event", item.day, item.time, item.detail].filter(Boolean).join(" · "),
          item,
        })), ...results];
      } catch { return results; }
    },
    async configure(input: Settings) {
      const next = preferences(input);
      if (!available(await providerStatus(next))) throw new Error(unavailable(next.provider));
      if (active) throw new Error("Finish or stop the current chat before switching providers.");
      save(pathIn(home, "hub/providers.json"), JSON.stringify(next, null, 2));
      select(next);
      settings = next;
      needsChoice = false;
    },
  };
}

export type Actions = ReturnType<typeof actions>;
