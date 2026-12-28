import { memo, useEffect, useState, type ComponentType, type ReactNode } from "react";
import type { Format, Piece, Script } from "../content";

export type ScreenProps = {
  run(command: string, args?: Record<string, unknown>): Promise<unknown>;
  at: string;
  busy: boolean;
  refresh(): Promise<void>;
  change(job: () => Promise<unknown>, message?: string, onError?: (message: string) => void): Promise<boolean>;
  setNotice(text: string, undo?: () => void): void;
  setView(label: string): void;
  focusAfterTrash(id: string): () => void;
  confirmPurge(item: { id: string; title: string; related?: string; purge(): Promise<unknown> }): void;
  Editor: ComponentType<{
    title: string; submit: string; children: ReactNode; save(): Promise<void>;
    close(): void; disabled?: boolean; dirty?: boolean; danger?: boolean;
  }>;
};

export const formats: Record<Format, string> = {
  post: "Post", "short-video": "Short video", "long-video": "Long video", thread: "Thread",
};
export const stages = { scripting: "Scripting", ready: "Ready", scheduled: "Scheduled", posted: "Posted" };
export type Step = keyof typeof stages;
export type Action =
  | { kind: "idea" }
  | { kind: "plan"; day: string; ready: Piece[] }
  | { kind: "copy"; piece: Piece; script: Script }
  | { kind: "edit" | "develop" | "delete" | "schedule" | "posted" | "unschedule" | "unpost"; piece: Piece }
  | { kind: "script"; piece: Piece; script: Script; text: string; previous?: number };
export type Controls = {
  busy: boolean; open(action: Action): void; move(piece: Piece, stage: "ready" | "scripting"): void;
  focusStep(piece: Piece, button: HTMLButtonElement | null): void;
};

const paths = {
  trash: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6",
  edit: "M4 20l1-5L17 3l4 4L9 19zM14 6l4 4",
  post: "M5 3h14v18H5zM9 8h6M9 12h6M9 16h3",
  thread: "M3 4h15v10H8l-5 4zm8 14h6l4 3V9",
  "short-video": "M6 2h12v20H6zM10 9l5 3-5 3z",
  "long-video": "M2 5h20v14H2zM10 9l5 3-5 3z",
  date: "M4 5h16v16H4zM8 3v4m8-4v4M4 10h16",
  check: "M4 12l5 5L20 6",
  next: "M5 12h14m-6-6 6 6-6 6",
  back: "M19 12H5m6-6-6 6 6 6",
};
export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function Overdue({ piece, today }: { piece: Piece; today: string }) {
  return piece.stage === "scheduled" && piece.plannedDay && piece.plannedDay < today
    ? <b className="cs-overdue">Overdue</b> : null;
}

// Keep the last successful view during refresh. Never show a different piece's draft.
export function useRead<T>(run: ScreenProps["run"], command: string, args: object, revision: string) {
  const fields = JSON.stringify(args);
  const key = command + fields;
  const [state, set] = useState<{ key: string; data?: T; error?: string }>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    run(command, JSON.parse(fields)).then(value => {
      if (active) set({ key, data: value as T });
    }, error => {
      if (active) set({ key, error: String(error).replace(/^.*?Error invoking remote method '[^']+': /, "").replace(/^Error: /, "") });
    });
    return () => { active = false; };
  }, [run, key, command, fields, revision, attempt]);
  const data = state?.key === key ? state.data : undefined;
  const error = state?.key === key ? state.error : undefined;
  const status = error ? <div className="empty" role="alert">{error} <button className="btn"
    onClick={() => retry(n => n + 1)}>Try again</button></div> : <p className="cs-loading" role="status">Loading…</p>;
  return { data, status };
}

export function More({ remaining, show }: { remaining: number; show(): void }) {
  return remaining > 0 ? <button className="btn cs-more" onClick={show}>Show more ({remaining} left)</button> : null;
}

export const Filter = memo(function Filter({ value, label, options, select }: {
  value: string; label: string; options: string[]; select(value: string): void;
}) {
  return <select aria-label={"Filter by " + label} value={value} onChange={e => select(e.target.value)}>
    <option value="">All {label}s</option>
    {options.map(v => <option key={v} value={v}>{v}</option>)}
  </select>;
});
