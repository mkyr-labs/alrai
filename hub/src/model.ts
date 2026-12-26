import { useCallback, useEffect, useRef, useState } from "react";
import { providers, type Snapshot } from "../shared";
import { initialChat, initialPage, isSection, type Destination } from "./navigation";

export function date(at: string | number) {
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function day(at: string) {
  const d = new Date(at);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, "0")).join("-");
}

export function errorText(error: unknown) {
  return String(error).replace(/^.*?Error invoking remote method '[^']+': /, "").replace(/^Error: /, "")
    .replace("Start it or check ALRAI_LOCAL_URL.", "Start it or check the address in Settings → AI providers.");
}

export const tabs = { map: "Your memory", facts: "Alrai's memory", suggestions: "Suggestions" };
type Tab = keyof typeof tabs;

export function useModel() {
  const [data, setData] = useState<Snapshot>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [page, setPage] = useState(initialPage);
  const [display, setDisplay] = useState<"closed" | "panel" | "full">(initialChat);
  const [tab, setTab] = useState<Tab>("map");
  const [selected, setSelected] = useState("");
  const [focus, setFocus] = useState("");
  const [session, setSession] = useState<string>(() => crypto.randomUUID());
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [sending, setSending] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const request = useRef(0);
  const input = useRef<HTMLTextAreaElement>(null);

  const refresh = useCallback(async () => {
    const ticket = ++request.current;
    try {
      if (!window.alrai) throw new Error("Open Alrai on your desktop to use your chats and memory.");
      const next = await window.alrai.overview(session);
      if (ticket === request.current) setData(next);
    } catch (e) { setError(errorText(e)); }
  }, [session]);

  useEffect(() => {
    void refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("alrai-day", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("alrai-day", refresh);
    };
  }, [refresh]);

  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(""), 3200);
    return () => clearTimeout(timeout);
  }, [notice]);

  function navigate(id: Destination) {
    setNotice("");
    if (display === "full" || isSection(id) || window.innerWidth < 940) setDisplay("closed");
    setPage(id);
    setFocus("");
  }

  function memory(view: Tab, address = "") {
    navigate("memory");
    setTab(view);
    if (view === "map" && address) setSelected(address);
    if (view === "facts") setFocus(address);
  }

  function showChat(next = session, full = true) {
    if (busy && next !== session) return;
    setNotice("");
    if (next !== session) {
      setSession(next);
      setData(old => old && { ...old, turns: [] });
    }
    setDisplay(full || window.innerWidth < 940 ? "full" : "panel");
    requestAnimationFrame(() => input.current?.focus());
  }

  function open(address: string) {
    if (address.startsWith("chat:")) showChat(address.slice(5));
    else if (address.startsWith("map:")) memory("map", address);
    else memory("facts", address);
  }

  async function change(job: () => Promise<unknown>, message = "") {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await job();
      await refresh();
      setNotice(message);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  const draft = drafts[session] ?? "";
  function write(text: string) { setDrafts(old => ({ ...old, [session]: text })); }

  function ask(text: string) {
    if (text) write(draft ? draft + "\n" + text : text);
    showChat(session, display === "full");
  }

  async function send() {
    if (!draft.trim() || lock.current) return;
    ask("");
    setSending(draft);
    write("");
    let warning: string | undefined;
    const sent = await change(async () => { warning = await window.alrai.chat(session, draft); });
    if (!sent) write(draft);
    if (warning) setError(warning);
    setSending("");
    requestAnimationFrame(() => input.current?.focus());
  }

  const provider = data?.settings.provider;
  const status = !provider || data?.needsChoice ? "Choose an AI provider" :
    provider === "local" ? "Local · Stays on this PC" :
      providers[provider] + " · Sends chat and context online";

  function path(address: string) {
    const parts = address.replace(/^map:/, "").split("/");
    return parts.map((part, i) => data?.pages.find(p =>
      p.address === "map:" + parts.slice(0, i + 1).join("/"))?.title ??
      part.replaceAll("-", " ").replace(/^./u, c => c.toUpperCase()));
  }

  function title(address: string) {
    if (address.startsWith("map:")) return path(address).join(" → ");
    if (address.startsWith("chat:")) return data?.chats.find(c => c.address === address)?.title ?? "Chat";
    const episode = data?.episodes.find(e => "memory:" + e.id === address);
    if (episode) return (episode.scope === "day" ? "Day" : "Chat") + " summary · " + date(episode.at);
    return data?.facts.find(f => "memory:" + f.id === address)?.text ?? "Missing link";
  }

  return { data, page, navigate, open, memory, selected, tab, focus, display, setDisplay,
    busy, change, error, setError, notice, status, title, path, refresh, draft, write,
    ask, session, showChat, input, sending, send };
}

export type Hub = ReturnType<typeof useModel> & { data: Snapshot };
