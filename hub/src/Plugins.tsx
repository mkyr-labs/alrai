import { lazy, Suspense, useMemo, type ComponentType } from "react";
import type { Snapshot } from "../shared";
import type { Hub } from "./model";
import { Editor } from "./Review";

type Plugin = Snapshot["plugins"][number];
type Pending = Snapshot["pending"][number];
type Props = ReturnType<typeof usePlugin>;

// Acquire the runner before any plugin code is imported. A screen sees only
// the function bound to its own ID, never the dispatcher or the hub model.
const invoke = window.alrai?.takePluginRunner();
function usePlugin(hub: Hub, id: string) {
  const run = useMemo(() => invoke.bind(undefined, id), [id]);
  const { busy, change, refresh, setNotice, data } = hub;
  const calendar = data.calendar?.id === id ? {
    plan: data.plan, selected: hub.planDay, select: hub.setPlanDay,
    mode: hub.planView, switchMode: hub.setPlanView, focus: hub.planFocus,
    open: hub.setPlanFocus, close: () => hub.setPlanFocus(undefined),
  } : undefined;
  return { run, at: data.at, busy, change, refresh, setNotice, Editor, calendar };
}

type Module<T> = { default: ComponentType<T> };
function components<T>(files: Record<string, () => Promise<Module<T>>>) {
  return new Map(Object.entries(files).map(([file, load]) => [file.split("/").at(-3), lazy(load)]));
}
const screens = components(import.meta.glob<Module<Props>>("../../plugins/*/screen/index.tsx"));
const reviews = components(import.meta.glob<Module<Props & { item: Pending["item"] }>>("../../plugins/*/screen/Review.tsx"));

export function PluginScreen({ hub, plugin }: { hub: Hub; plugin: Plugin }) {
  const props = usePlugin(hub, plugin.id);
  const Screen = screens.get(plugin.id);
  if (!Screen) return <section className="card placeholder">Couldn’t open {plugin.name}.</section>;
  if (props.calendar && hub.data.planError) return <section className="card placeholder">
    <p>{hub.data.planError}</p><button className="btn" onClick={hub.refresh}>Try again</button>
  </section>;
  return <Suspense fallback={<section className="card loading">Opening {plugin.name}…</section>}>
    <Screen {...props} />
  </Suspense>;
}

export function PluginReview({ hub, request }: { hub: Hub; request: Pending }) {
  const { plugin, name, item } = request;
  const props = usePlugin(hub, plugin);
  const custom = hub.data.plugins.find(p => p.id === plugin)?.review;
  const Card = custom === "@alrai/" + plugin + "/screen/Review" && reviews.get(plugin);
  if (Card) return <Suspense fallback={<p>Opening {name}…</p>}><Card {...props} item={item} /></Suspense>;
  const { run, busy, change } = props;
  return <section className="card approval plan-review">
    <h3 className="caption">Needs your OK · {name}</h3>
    <p>{item.summary || "This change has no preview. Cancel it and try again."}</p>
    <div>
      {item.summary && <button className="btn primary" disabled={busy}
        onClick={() => change(() => run("approve", { id: item.id }), name + " updated.")}>Approve</button>}
      <button className="btn" disabled={busy}
        onClick={() => change(() => run("cancel", { id: item.id }), "Cancelled. Nothing changed.")}>Cancel</button>
    </div>
  </section>;
}
