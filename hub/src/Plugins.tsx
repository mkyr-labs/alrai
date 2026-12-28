import { Component, useEffect, useLayoutEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import type { Snapshot } from "../shared";
import type { Hub } from "./model";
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
type Purge = { title: string; related?: string; detail?: string; purge(): Promise<unknown> };
type View = { setView(label: string): void };
const screens = components(import.meta.glob<Module<Props & View & { confirmPurge(item: Purge): void }>>("../../plugins/*/screen/index.tsx"));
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
  useLayoutEffect(() => () => setView(""), [setView]);
  const Screen = screens.get(plugin.id);
  if (!Screen) return <section className="card placeholder">Couldn’t open {plugin.name}.</section>;
  if (props.calendar && hub.data.planError) return <section className="card placeholder">
    <p>{hub.data.planError}</p><button className="btn" onClick={hub.refresh}>Try again</button>
  </section>;
  return <PluginBoundary name={plugin.name}>
    <Screen key={hub.pluginTarget?.key} name={plugin.name} props={{ ...props, setView, confirmPurge, target: hub.pluginTarget?.id }} />
    {removal && <Editor title="Delete forever?" submit="Delete forever" danger disabled={hub.busy}
      close={() => confirmPurge(undefined)} save={async () => {
        let error = "Wait for the current change to finish.";
        if (!await hub.change(removal.purge, "Deleted for good.", message => { error = message; })) throw new Error(error);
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
    {item.stale && <p>Out of date: {item.stale.replace(/\.$/, "")}. Cancel it and ask again in chat.</p>}
    <div>
      {item.summary && !item.stale && <button className="btn primary" disabled={busy}
        onClick={() => change(() => run("approve", { id: item.id }), name + " updated.")}>Approve</button>}
      <button className="btn" disabled={busy}
        onClick={() => change(() => run("cancel", { id: item.id }), "Cancelled. Nothing changed.")}>Cancel</button>
    </div>
  </section>;
}
