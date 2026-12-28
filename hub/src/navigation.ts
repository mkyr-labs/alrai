import type { IconName } from "./Icon";

export const pages = {
  home: { title: "Home", heading: "Overview", hint: "Your day and recent activity will appear here." },
  memory: { title: "Memory", heading: "Your memory", hint: "Your Map and Alrai’s suggestions will appear here." },
  approvals: { title: "Needs your OK", heading: "Needs your OK", hint: "Review changes to your plugins and Map." },
  plugins: { title: "Find plugins", heading: "Coming later", hint: "Browse and add plugins here when the store opens." },
};

export const sections = {
  appearance: { title: "Appearance", icon: "appearance", group: "", hint: "Theme, light and dark mode" },
  providers: { title: "AI providers", icon: "providers", group: "AI Assistant", hint: "Sign in with ChatGPT, Claude Code, Codex, local model or API key for OpenAI, Anthropic or OpenRouter" },
  manage: { title: "Manage plugins", icon: "manage", group: "Plugins", hint: "Installed plugins" },
} satisfies Record<string, { title: string; icon: IconName; group: string; hint: string }>;

export type Section = keyof typeof sections | `settings/${string}`;
export type Page = keyof typeof pages;
export type Destination = Page | Section | `plugin/${string}`;
export const pageIds = Object.keys(pages) as Page[];
export const sectionIds = Object.keys(sections) as (keyof typeof sections)[];

export function isSection(id: string): id is Section {
  return Object.hasOwn(sections, id) || id.startsWith("settings/");
}

const query = new URLSearchParams(location.search);
const view = query.get("view");
const target = view === "settings" ? query.get("section") ?? "appearance" : view;
export const initialPage: Destination = target && isSection(target)
  ? target : pageIds.find(id => id === target) ?? (view && /^[a-z][a-z0-9-]*$/.test(view)
    && !["chat", "palette", "settings"].includes(view) ? `plugin/${view}` : "home");
export const initialChat = view === "chat" ? "full"
  : query.has("panel") ? (query.get("panel") === "closed" ? "closed" : "panel")
  : "closed";
export const initialSearch = view === "palette";
