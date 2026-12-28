import { useCallback, useEffect, useRef, useState } from "react";
import { isApi } from "@alrai/ai/catalog";
import type { CalendarItem } from "../shared";
import { displayDate, localDay, setClockStyle } from "@alrai/kit/day";
import { available, providers, type Reminder, type Snapshot, type ChatUpdate, type Readiness } from "../shared";
import { initialChat, initialPage, isSection, type Destination } from "./navigation";
import { memoryText } from "./memoryText";

export function day(at: string) {
  return localDay(at);
}

export function errorText(error: unknown) {
  return String(error).replace(/^.*?Error invoking remote method '[^']+': /, "").replace(/^Error: /, "")
    .replace("Start it or check ALRAI_LOCAL_URL.", "Start it or check the address in Settings → AI providers.");
}

export const tabs = { map: "Your memory", facts: "Alrai's memory" };
type Tab = keyof typeof tabs;

export function useModel() {
  const [data, setData] = useState<Snapshot>();
  const [refreshCount, setRefreshCount] = useState(0);
  const [error, setError] = useState("");
  const [notice, showNotice] = useState<{ text: string; icon: "check" | "info"; undo?: () => void }>();
  const [scheduled, setScheduled] = useState<string[]>([]);
  function setNotice(text: string, undo?: () => void) {
    showNotice(text ? { text, icon: "check", undo } : undefined);
  }
  function setInfo(text: string) {
    showNotice({ text, icon: "info" });
  }
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [planDay, setPlanDay] = useState("");
  const [planLink, setPlanLink] = useState("");
  const [planView, setPlanView] = useState<"Day" | "Week" | "Month" | "To-dos">("Day");
  const [planFocus, setPlanFocus] = useState<CalendarItem>();
  const [page, setPage] = useState(initialPage);
  const [pluginTarget, setPluginTarget] = useState<{ id: string; key: string }>();
  const [display, setDisplay] = useState<"closed" | "panel" | "full">(initialChat);
  const [tab, setTab] = useState<Tab>("map");
  const [selected, setSelected] = useState("");
  const [focus, setFocus] = useState("");
  const [session, setSession] = useState<string>(() => crypto.randomUUID());
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [readiness, setReadiness] = useState<Readiness | "Checking…">("Checking…");
  const [setupNeeded, setSetupNeeded] = useState(false);
  const [checking, setChecking] = useState(false);
  const attempt = useRef(0);
  const [checkNo, setCheckNo] = useState(0);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const request = useRef(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const recheck = useCallback(() => setCheckNo(n => n + 1), []);
  const config = data?.settings;
  useEffect(() => {
    if (!config) return;
    let active = true;
    setReadiness("Checking…");
    window.alrai.providerStatus(config)
      .then(value => { if (active) setReadiness(value); })
      .catch(() => { if (active) setReadiness(isApi(config.provider) || config.provider === "chatgpt" ? "Not set" : "Not running"); });
    window.addEventListener("focus", recheck);
    return () => { active = false; window.removeEventListener("focus", recheck); };
  }, [config?.provider, config?.server, config?.model, checkNo, recheck]);

  const refresh = useCallback(async () => {
    const ticket = ++request.current;
    try {
      if (!window.alrai) throw new Error("Open Alrai on your desktop to use your chats and memory.");
      const next = await window.alrai.overview(session, planDay, planLink);
      if (ticket !== request.current) return;
      setClockStyle(next.clock);
      if (planLink) {
        const item = next.plan.linked;
        setPlanLink("");
        if (item) {
          setPlanDay(item.day);
          setPlanView(item.day ? "Day" : "To-dos");
          setPlanFocus(item);
        } else if (!next.planError) setError("This calendar item is no longer available.");
      }
      setData({
        ...next,
        facts: next.facts.map(f => ({ ...f, text: memoryText(f.text) })),
        episodes: next.episodes.map(e => ({ ...e, summary: memoryText(e.summary) })),
        suggestions: next.suggestions.map(s => ({ ...s, reason: memoryText(s.reason) })),
      });
      setRefreshCount(count => count + 1);
    } catch (e) { setError(errorText(e)); }
  }, [session, planDay, planLink]);

  function restore(session: string, text: string) {
    setDrafts(old => ({ ...old, [session]: [text, old[session]].filter(Boolean).join("\n") }));
  }

  useEffect(() => {
    function update(event: Event) {
      const { jobs, restore: draft, notice, error, finished } = (event as CustomEvent<ChatUpdate>).detail;
      if (draft) restore(draft.session, draft.message);
      if (error) { setError(errorText(error)); recheck(); }
      if (notice) setNotice(notice);
      if (finished) void refresh();
      else setData(old => old && { ...old, jobs });
    }
    window.addEventListener("alrai-chat-update", update);
    return () => window.removeEventListener("alrai-chat-update", update);
  }, [refresh, recheck]);

  useEffect(() => {
    void refresh();
    window.addEventListener("focus", refresh);
    const remind = (event: Event) => setReminders(list => [...list, (event as CustomEvent<Reminder>).detail]);
    window.addEventListener("alrai-reminder", remind);
    window.addEventListener("alrai-refresh", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("alrai-reminder", remind);
      window.removeEventListener("alrai-refresh", refresh);
    };
  }, [refresh]);

  useEffect(() => {
    if (page !== "plugin/" + data?.calendar?.id && page !== "home") return;
    const timer = setInterval(refresh, 60_000);
    return () => clearInterval(timer);
  }, [page, refresh, data?.calendar?.id]);

  useEffect(() => {
    const receive = (event: Event) => setScheduled(list => [...list, (event as CustomEvent<string>).detail]);
    window.addEventListener("alrai-notice", receive);
    return () => window.removeEventListener("alrai-notice", receive);
  }, []);

  useEffect(() => {
    if (!data || error || notice || !scheduled.length) return;
    setNotice(scheduled[0]);
    setScheduled(list => list.slice(1));
  }, [data, error, notice, scheduled]);

  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => showNotice(undefined), notice.undo ? 8000 : 3200);
    return () => clearTimeout(timeout);
  }, [notice]);

  function navigate(id: Destination) {
    attempt.current++;
    setSetupNeeded(false);
    setNotice("");
    if (display === "full" || isSection(id) || window.innerWidth < 940) setDisplay("closed");
    setPage(id);
    setPluginTarget(undefined);
    setFocus("");
    setPlanLink("");
  }

  function openPlugin(plugin: string, id: string) {
    navigate(`plugin/${plugin}`);
    // Choosing the same item again should focus it again.
    setPluginTarget({ id, key: crypto.randomUUID() });
  }

  function memory(view: Tab, address = "") {
    navigate("memory");
    setTab(view);
    if (view === "map" && address) setSelected(address);
    if (view === "facts") setFocus(address);
  }

  function showChat(next = session, full = true) {
    attempt.current++;
    setNotice("");
    if (next !== session) {
      setSession(next);
      setData(old => old && { ...old, turns: [] });
    }
    setDisplay(full || window.innerWidth < 940 ? "full" : "panel");
    requestAnimationFrame(() => input.current?.focus());
  }

  function openPlan(item?: CalendarItem) {
    if (!data?.calendar) return;
    navigate(`plugin/${data.calendar.id}`);
    setPlanDay(item?.day ?? "");
    setPlanView(item && !item.day ? "To-dos" : "Day");
    setPlanFocus(item);
  }

  function open(address: string) {
    if (typeof address !== "string" || !data) return;
    if (address === "approvals") navigate("approvals");
    else if (address === "memory:") memory("facts");
    else if (address.startsWith("chat:") && data.chats.some(c => c.address === address)) showChat(address.slice(5));
    else if (address.startsWith("map:") && address.length > 4) memory("map", address);
    else if (address.startsWith("memory:") && address.length > 7) memory("facts", address);
    else if (data.calendar && address.startsWith(data.calendar.id + ":")) {
      const target = address.slice(data.calendar.id.length + 1);
      if (target === "todos") {
        openPlan();
        setPlanView("To-dos");
      } else if (/^[12]\d{3}-\d\d-\d\d$/.test(target) && localDay(target + "T12:00:00") === target) {
        openPlan();
        setPlanDay(target);
      } else if (/^[a-z][a-z0-9_-]*$/i.test(target)) {
        const { today, todos, items } = data.plan;
        const item = today.find(t => t.id === target) ?? todos.find(t => t.id === target) ?? items.find(t => t.id === target);
        openPlan(item);
        // An event outside the current grid is resolved by the next calendar view.
        if (!item) setPlanLink(target);
      }
    }
  }

  async function change(job: () => Promise<unknown>, message = "", onError: (message: string) => void = setError) {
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
      onError(errorText(e));
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  const draft = drafts[session] ?? "";
  function write(text: string) {
    attempt.current++;
    setDrafts(old => ({ ...old, [session]: text }));
  }

  function ask(text: string) {
    if (text) write(draft ? draft + "\n" + text : text);
    showChat(session, display === "full");
  }

  async function send() {
    if (!draft.trim() || lock.current || checking || !data) return;
    setError("");
    let status = readiness;
    if (!data.needsChoice && !available(status)) {
      // The member may have started the server since the last status check.
      const ticket = ++attempt.current;
      setChecking(true);
      try { status = await window.alrai.providerStatus(data.settings); }
      catch { status = isApi(data.settings.provider) || data.settings.provider === "chatgpt" ? "Not set" : data.settings.provider === "local" ? "Not running" : "Not found"; }
      finally { setChecking(false); }
      if (ticket !== attempt.current) return;
      setReadiness(status);
    }
    if (data.needsChoice || !available(status)) {
      navigate("providers");
      setSetupNeeded(true);
      return;
    }
    ask("");
    write("");
    try { await window.alrai.chat(session, draft); }
    catch (e) { restore(session, draft); setError(errorText(e)); recheck(); }
  }

  async function stop(id: string) {
    try { await window.alrai.stop(id); }
    catch (e) { setError(errorText(e)); }
  }

  const ready = available(readiness) && !data?.needsChoice;
  const provider = data?.settings.provider;
  const status = !provider || data?.needsChoice ? "Choose an AI provider" :
    providers[provider] + " · " + readiness + (ready ?
      (provider === "local" ? " · Stays on this PC" : " · Chat and context go online") : " · Set up");

  function path(address: string) {
    const parts = address.replace(/^map:/, "").split("/");
    return parts.map((part, i) => data?.pages.find(p =>
      p.address === "map:" + parts.slice(0, i + 1).join("/"))?.title ??
      part.replaceAll("-", " ").replace(/^./u, c => c.toUpperCase()));
  }

  function date(at: string | number) {
    return displayDate(localDay(at), data && localDay(data.at));
  }

  function title(address: string) {
    if (address.startsWith("map:")) return path(address).join(" → ");
    if (address.startsWith("chat:")) return data?.chats.find(c => c.address === address)?.title ?? "Chat";
    const episode = data?.episodes.find(e => "memory:" + e.id === address);
    if (episode) return (episode.scope === "day" ? "Day" : "Chat") + " summary · " + date(episode.at);
    return data?.facts.find(f => "memory:" + f.id === address)?.text ?? "Missing link";
  }

  return {
    reminders, dismissReminder: async () => {
      const token = reminders[0]?.token;
      if (!token) return;
      try {
        await window.alrai.dismissReminder(token);
        setReminders(list => list.filter(r => r.token !== token));
      } catch { setError("Couldn’t save the dismissal. Please try again."); }
    },
    planDay, setPlanDay, planView, setPlanView, planFocus, setPlanFocus, openPlan,
    data, refreshCount, page, navigate, open, openPlugin, pluginTarget, memory, selected, tab, focus, display, setDisplay,
    busy, change, error, setError, notice, setNotice, setInfo, status, title, date, path, refresh, draft, write,
    ask, session, showChat, input, send, stop, readiness, ready, recheck, checking, setupNeeded };
}

export type Hub = ReturnType<typeof useModel> & { data: Snapshot };
