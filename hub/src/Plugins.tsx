import { Component, useEffect, useLayoutEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import type { Snapshot } from "../shared";
import { errorText, type Hub } from "./model";
import { Editor } from "./Review";

type Plugin = Snapshot["plugins"][number];
type Pending = Snapshot["pending"][number];
type Props = ReturnType<typeof usePlugin> & { target?: string };

// Acquire the runner before any plugin code is imported. A screen sees only
// the function bound to its own ID, never the dispatcher or the hub model.
const bridge = window.alrai?.takePluginRunner();
function usePlugin(hub: Hub, id: string) {
  const run = useMemo(() => bridge.run.bind(undefined, id), [id]);
  const reveal = useMemo(() => bridge.reveal.bind(undefined, id), [id]);
  const { busy, change, refresh, setNotice, data } = hub;
  const calendar = data.calendar?.id === id ? {
    plan: data.plan, selected: hub.planDay, select: hub.setPlanDay,
    mode: hub.planView, switchMode: hub.setPlanView, focus: hub.planFocus,
    open: hub.setPlanFocus, close: () => hub.setPlanFocus(undefined),
  } : undefined;
  return { run, open: hub.open, openLink: bridge.openLink, reveal, at: data.at, refreshCount: hub.refreshCount,
    busy, change, refresh, setNotice, Editor, calendar };
}

type Module<T> = { default: ComponentType<T> };
// A Suspense fallback can delay mounting even after the import resolves.
// Start the import on first use and delay only the loading message.
function onDemand<T extends object>(load: () => Promise<Module<T>>) {
  let cached: Module<T> | undefined;
  return function Part({ name, props }: { name: string; props: T }) {
    const [part, setPart] = useState<Module<T> | Error | undefined>(cached);
    const [slow, setSlow] = useState(false);
    useEffect(() => {
      if (part) return;
      const timer = setTimeout(() => setSlow(true), 150);
      load().then(module => {
        cached = module;
        setPart(module);
      }, () => setPart(new Error("Couldn’t load " + name)));
      return () => clearTimeout(timer);
    }, [part, name]);
    if (part instanceof Error) throw part;
    if (!part) return slow ? <section className="card loading">Opening {name}…</section> : <section aria-busy="true" />;
    return <part.default {...props} />;
  };
}
function components<T extends object>(files: Record<string, () => Promise<Module<T>>>) {
  return new Map(Object.entries(files).map(([file, load]) => [file.split("/").at(-3), onDemand(load)]));
}
type Purge = { id: string; title: string; related?: string; detail?: string; purge(): Promise<unknown>; removed?(): void };
type View = { setView(label: string): void };
type Trash = { confirmPurge(item: Purge): void; focusAfterTrash(id: string): () => void };
const screens = components(import.meta.glob<Module<Props & View & Trash>>("../../plugins/*/screen/index.tsx"));
const reviews = components(import.meta.glob<Module<Props & { item: Pending["item"] }>>("../../plugins/*/screen/Review.tsx"));

// A failed lazy import or screen render must leave the rest of the hub usable.
class PluginBoundary extends Component<{ name: string; children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <section className="card placeholder" role="alert">
      <p>Couldn’t open {this.props.name}.</p>
      <button className="btn" onClick={() => this.setState({ failed: false })}>Try again</button>
    </section>;
    return this.props.children;
  }
}

export function PluginScreen({ hub, plugin, setView }: { hub: Hub; plugin: Plugin } & View) {
  const props = usePlugin(hub, plugin.id);
  const [removal, confirmPurge] = useState<Purge>();
  const [focus, setFocus] = useState<{ id: string; index: number; next?: string }>();
  function focusAfterTrash(id: string) {
    const buttons = document.querySelectorAll<HTMLElement>(".workspace [data-purge]");
    const index = Array.from(buttons).findIndex(button => button.dataset.purge === id);
    // Removing the only row on the last page brings back the previous page.
    const position = buttons.length === 1 ? -1 : Math.max(0, index);
    const next = buttons[index + 1]?.dataset.purge;
    return () => setFocus({ id, index: position, next });
  }
  useLayoutEffect(() => {
    if (!focus || removal || hub.busy) return;
    // A virtual list can reuse the same button for a different item on refresh.
    const { id, index, next } = focus;
    const root = document.querySelector(".workspace")!;
    function move() {
      const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-purge]"));
      if (buttons.some(button => button.dataset.purge === id)) return;
      const target = buttons.find(button => button.dataset.purge === next) ??
        buttons.at(Math.min(index, buttons.length - 1)) ?? root.querySelector<HTMLElement>("[data-trash-empty]");
      if (!target || target.matches(":disabled")) return;
      target.focus();
      setFocus(undefined);
    }
    const observer = new MutationObserver(move);
    observer.observe(root, { subtree: true, childList: true, attributeFilter: ["data-purge", "disabled"] });
    const cancel = () => setFocus(undefined);
    window.addEventListener("pointerdown", cancel);
    window.addEventListener("keydown", cancel);
    move();
    return () => {
      observer.disconnect();
      window.removeEventListener("pointerdown", cancel);
      window.removeEventListener("keydown", cancel);
    };
  }, [focus, removal, hub.busy]);
  useLayoutEffect(() => () => setView(""), [setView]);
  const Screen = screens.get(plugin.id);
  if (!Screen) return <section className="card placeholder">Couldn’t open {plugin.name}.</section>;
  if (props.calendar && hub.data.planError) return <section className="card placeholder">
    <p>{hub.data.planError}</p><button className="btn" onClick={hub.refresh}>Try again</button>
  </section>;
  return <PluginBoundary name={plugin.name}>
    <Screen key={hub.pluginTarget?.key} name={plugin.name} props={{ ...props, setView, confirmPurge, focusAfterTrash, target: hub.pluginTarget?.id }} />
    {removal && <Editor title="Delete forever?" submit="Delete forever" danger disabled={hub.busy}
      close={() => confirmPurge(undefined)} save={async () => {
        const focusNext = focusAfterTrash(removal.id);
        let error = "Wait for the current change to finish.";
        let info: string | undefined;
        const changed = await hub.change(async () => {
          try { await removal.purge(); }
          catch (e) {
            // The row may already have left Trash in another window. Finish
            // the same refresh before closing, without offering a second try.
            const message = errorText(e);
            if (message === "Move it to Trash first.") info = "This item is no longer in Trash.";
            else if (message.startsWith("Item deleted.")) info = message;
            else throw e;
          }
        }, "", message => { error = message; });
        if (!changed) throw new Error(error);
        removal.removed?.();
        if (info) hub.setInfo(info);
        else hub.setNotice("Deleted for good.");
        focusNext();
      }}>
      <p>“{removal.title}”{removal.related} will be removed for good. This can't be undone.</p>
      {removal.detail && <p>{removal.detail}</p>}
    </Editor>}
  </PluginBoundary>;
}

export function PluginReview({ hub, request }: { hub: Hub; request: Pending }) {
  const { plugin, name, item } = request;
  const props = usePlugin(hub, plugin);
  const custom = hub.data.plugins.find(p => p.id === plugin)?.review;
  const Card = custom === "@alrai/" + plugin + "/screen/Review" && reviews.get(plugin);
  if (Card && !item.stale) return <PluginBoundary name={name}><Card name={name} props={{ ...props, item }} /></PluginBoundary>;
  const { run, busy, change } = props;
  return <section className="card approval plan-review">
    <h3 className="caption">Needs your OK · {name}</h3>
    <p className="plugin-summary">{item.summary || "This change has no preview. Cancel it and try again."}</p>
    {item.stale && <p>Out of date: {item.stale.replace(/\.$/, "")}. {plugin === "deals" ? "Cancel it, or ask again in chat if you still need it." : "Cancel it and ask again in chat."}</p>}
    <div>
      {item.summary && !item.stale && <button className="btn primary" disabled={busy}
        onClick={() => change(() => run("approve", { id: item.id }), name + " updated.")}>Approve</button>}
      <button className="btn" disabled={busy}
        onClick={() => change(() => run("cancel", { id: item.id }), "Cancelled. Nothing changed.")}>Cancel</button>
    </div>
  </section>;
}
