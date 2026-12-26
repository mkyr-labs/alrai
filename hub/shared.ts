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

export type Snapshot = ReturnType<Actions["overview"]>;
export type Page = Snapshot["pages"][number];
export type Fact = Snapshot["facts"][number];
export type Proposal = Snapshot["suggestions"][number];
export type Result = { address: string; title: string; text: string };

export type Bridge = {
  [K in keyof Actions]: (
    ...args: Parameters<Actions[K]>
  ) => Promise<Awaited<ReturnType<Actions[K]>>>;
};

declare global {
  interface Window { alrai: Bridge }
}
