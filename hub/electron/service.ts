import { existsSync, readFileSync } from "node:fs";
import { localProvider, selectedProvider } from "@alrai/ai";
import { chat } from "@alrai/assistant";
import { localDay, mapPath, now, pathIn, readPage, removeLeaf, save, writePage } from "@alrai/kit";
import { Memory, sessions, turns } from "@alrai/memory";
import { providers, starters, type Settings } from "../shared.ts";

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
  if (!/^[\p{L}\p{N}_ -]+$/u.test(title)) throw new Error("Use letters, numbers, spaces, hyphens or underscores.");
  return mapPath((parent ? parent + "/" : "map:") + title);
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

export function actions(memory: Memory) {
  const home = memory.home;
  const config = pathIn(home, "hub/providers.json");
  let settings: Settings = {
    provider: (process.env.ALRAI_PROVIDER || "claude") as Settings["provider"],
    server: process.env.ALRAI_LOCAL_URL || "http://127.0.0.1:9931",
    model: process.env.ALRAI_LOCAL_MODEL || "Qwen3.5-4B-Q4_K_M",
  };
  let needsChoice = false;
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

  function overview(session: string) {
    memory.refresh();
    const at = now(home);
    const chats = sessions(home, () => {}).map(({ address, title, last }) => ({
      address, title, at: last.at, preview: last.answer.slice(0, 160),
    })).sort((a, b) => b.at.localeCompare(a.at));
    return {
      at, weekStart: localDay(at, -6), settings, needsChoice, chats,
      turns: session ? turns(home, string(session), () => {}) : [],
      pages: memory.mapPages().map(({ address, title, modified, text, links }) => ({
        address, title, modified, text, links,
        related: memory.index.links(address).map(({ address, missing }) => ({ address, missing })),
      })),
      facts: memory.facts(true), episodes: memory.episodes(), suggestions: memory.suggestions(),
    };
  }

  return {
    overview,
    async chat(session: string, message: string) {
      if (needsChoice) throw new Error("Check your AI provider in Settings before sending.");
      if (!string(session)) throw new Error("Start a new chat.");
      memory.recent(session); // validate the session before contacting a provider
      const result = await chat(memory, string(message), session, selectedProvider());
      return result.warning;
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
    edit(address: string, modified: number, body: string) {
      current(address, modified);
      writePage(home, address, string(body));
    },
    remove(address: string, modified: number) {
      current(address, modified);
      removeLeaf(home, address);
    },
    search(query: string) {
      return memory.index.search(string(query)).map(({ address, title, text }) => ({
        address, title, text: text.slice(0, 120),
      }));
    },
    configure(input: Settings) {
      const next = preferences(input);
      save(pathIn(home, "hub/providers.json"), JSON.stringify(next, null, 2));
      select(next);
      settings = next;
      needsChoice = false;
    },
  };
}

export type Actions = ReturnType<typeof actions>;
