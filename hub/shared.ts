import type { Entry } from "@alrai/planner";
import type { Actions } from "./electron/service.ts";

export const starters = {
  Creator: ["Content", "Clients", "Partnerships"],
  Trader: ["Markets", "Strategies", "Journal"],
  Entrepreneur: ["Clients", "Finance", "Projects"],
  Blank: [],
};

export type Settings = {
  provider: "claude" | "codex" | "local";
  server: string;
  model: string;
};

export const providers = { claude: "Claude Code", codex: "Codex", local: "Local" };
export type Readiness = "Ready" | "Found" | "Not found" | "Not running";
export const available = (status: string) => status === "Ready" || status === "Found";
export function unavailable(provider: Settings["provider"]) {
  return provider === "local" ? "Not running. Start llama-server and check the server address."
    : providers[provider] + " not found. Just installed it? Restart Alrai.";
}
export type Job = { id: string; session: string; message: string; reply?: string };
export type ChatUpdate = {
  jobs: Job[];
  finished?: boolean;
  restore?: Job;
  error?: string;
  notice?: string;
};

export type Snapshot = ReturnType<Actions["overview"]>;
export type Page = Snapshot["pages"][number];
export type Fact = Snapshot["facts"][number];
export type Proposal = Snapshot["suggestions"][number];
export type Result = { address: string; title: string; text: string; item?: Entry };

export type Reminder = { token: string; body: string };

export type Bridge = {
  [K in keyof Actions]: (
    ...args: Parameters<Actions[K]>
  ) => Promise<Awaited<ReturnType<Actions[K]>>>;
} & { dismissReminder(token: string): Promise<void>; openInstall(provider: "claude" | "codex"): Promise<void> };

declare global {
  interface Window { alrai: Bridge }
}
