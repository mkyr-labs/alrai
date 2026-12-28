import { apiProviders, isApi, type ApiId, type ModelNames } from "@alrai/ai/catalog";
import type { Actions } from "./electron/service.ts";

export const starters = {
  Creator: ["Content", "Clients", "Partnerships"],
  Trader: ["Markets", "Strategies", "Journal"],
  Entrepreneur: ["Clients", "Finance", "Projects"],
  Blank: [],
};

export type Settings = {
  provider: "claude" | "codex" | "local" | "chatgpt" | ApiId;
  planModels?: ModelNames;
  models: Record<ApiId, ModelNames>;
  server: string;
  model: string;
};

export const providers = {
  chatgpt: "ChatGPT", claude: "Claude Code", codex: "Codex", local: "Local",
  openai: apiProviders.openai.name, anthropic: apiProviders.anthropic.name, openrouter: apiProviders.openrouter.name,
};
export type Readiness = "Ready" | "Found" | "Not found" | "Not running" | "Not set" | "Key rejected" | "Sign in again";
export const available = (status: string) => status === "Ready" || status === "Found";
export function unavailable(provider: Settings["provider"]) {
  if (provider === "chatgpt") return "Sign in with ChatGPT first.";
  if (isApi(provider)) return "Enter your " + providers[provider] + " API key.";
  return provider === "local" ? "Not running. Start llama-server and check the server address."
    : providers[provider] + " not found. Just installed it? Restart Alrai.";
}
export type Job = { id: string; session: string; message: string; partial?: string; reply?: string };
export type ChatUpdate = {
  jobs: Job[];
  finished?: boolean;
  restore?: Job;
  error?: string;
  notice?: string;
};

export type Snapshot = Awaited<ReturnType<Actions["overview"]>>;
export type Page = Snapshot["pages"][number];
export type Fact = Snapshot["facts"][number];
export type Proposal = Snapshot["suggestions"][number];
export type CalendarItem = {
  id: string; title: string; detail: string; day: string; time: string;
  minutes: number; reminder: number | null; kind: "event" | "todo"; done: boolean;
};
export type Result = { address: string; title: string; text: string; item?: CalendarItem; plugin?: string; target?: string };

export type Reminder = { token: string; body: string };

export type Calls = {
  [K in keyof Actions]: (
    ...args: Parameters<Actions[K]>
  ) => Promise<Awaited<ReturnType<Actions[K]>>>;
} & { dismissReminder(token: string): Promise<void>; openInstall(provider: "claude" | "codex" | ApiId): Promise<void> };

type ScreenCalls = "run" | "openLink" | "reveal";
export type Bridge = Omit<Calls, ScreenCalls> & { takePluginRunner(): Pick<Calls, ScreenCalls> };

declare global {
  interface Window { alrai: Bridge }
}
