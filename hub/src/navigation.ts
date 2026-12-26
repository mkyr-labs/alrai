import type { IconName } from "./Icon";

export const pages = {
  home: { title: "Home", heading: "Overview", hint: "Your day and recent activity will appear here." },
  memory: { title: "Memory", heading: "Your memory", hint: "Your Map and Alrai’s suggestions will appear here." },
  planner: { title: "Planner", heading: "Coming next", hint: "Your calendar, to-dos and reminders will appear here." },
  plugins: { title: "Find plugins", heading: "Coming later", hint: "Browse and add plugins here when the store opens." },
};

export const sections = {
  general: { title: "General", icon: "general", group: "", hint: "Language, startup and keyboard shortcuts" },
  appearance: { title: "Appearance", icon: "appearance", group: "", hint: "Theme, light and dark mode" },
  providers: { title: "AI providers", icon: "providers", group: "AI Assistant", hint: "Codex connection" },
  voice: { title: "Voice", icon: "voice", group: "AI Assistant", hint: "Microphone and reading voice" },
  "memory-settings": { title: "Memory", icon: "memory", group: "AI Assistant", hint: "What Alrai remembers" },
  approvals: { title: "Approvals", icon: "approvals", group: "AI Assistant", hint: "Which changes need your OK" },
  personality: { title: "Personality", icon: "chat", group: "AI Assistant", hint: "How Alrai talks to you" },
  "planner-settings": { title: "Planner", icon: "planner", group: "Plugins", hint: "Calendar and reminder preferences" },
  notes: { title: "Notes", icon: "note", group: "Plugins", hint: "Preferences for your notes" },
  manage: { title: "Manage plugins", icon: "manage", group: "Plugins", hint: "Which plugins are active" },
  privacy: { title: "Privacy & data", icon: "privacy", group: "System", hint: "Your files, backups and history" },
  updates: { title: "Updates & about", icon: "updates", group: "System", hint: "Versions, updates and licences" },
} satisfies Record<string, { title: string; icon: IconName; group: string; hint: string }>;

export type Section = keyof typeof sections;
export type Page = keyof typeof pages;
export type Destination = Page | Section;
export const pageIds = Object.keys(pages) as Page[];
export const sectionIds = Object.keys(sections) as Section[];

export function isSection(id: string): id is Section {
  return Object.hasOwn(sections, id);
}

const query = new URLSearchParams(location.search);
const view = query.get("view");
const target = view === "settings" ? query.get("section") ?? "appearance" : view;
export const initialPage: Destination = target && isSection(target)
  ? target : pageIds.find(id => id === target) ?? "home";
export const initialChat = view === "chat" ? "full"
  : query.has("panel") ? (query.get("panel") === "closed" ? "closed" : "panel")
  : isSection(initialPage) || window.innerWidth <= 700 ? "closed" : "panel";
export const initialSearch = view === "palette";
