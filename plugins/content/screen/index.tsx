import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { displayDate, localDay } from "@alrai/kit/day";
import type { Change, ChangeResult, Period, Piece } from "../content";
import { Calendar } from "./Calendar";
import { Form } from "./Forms";
import { PieceView } from "./Piece";
import { Filter, formats, Icon, More, Overdue, stages, useRead, type Action, type Controls, type ScreenProps, type Step } from "./ui";
import "./content.css";

type View = "Ideas" | "Pipeline" | "Calendar" | "Trash";
const listItems = ".cs-tile, .cs-slot, .cs-line:not(.caption)";
const saved = {
  idea: "Idea saved.", develop: "Piece started.", edit: "Changes saved.", schedule: "Schedule saved.",
  posted: "Posting details saved.", delete: "Moved to trash.", restore: "Restored.", stage: "Moved to ready.",
  "script-write": "Script saved.", copy: "Piece and script copied.",
};

export default function ContentStudio({ run, at, refresh, setNotice, setView, busy, change, Editor, confirmPurge, focusAfterTrash }: ScreenProps) {
  const [view, setTab] = useState<View>("Ideas");
  useLayoutEffect(() => setView(view), [view, setView]);
  const [selected, focus] = useState("");
  const [action, open] = useState<Action>();
  const screen = useRef<HTMLElement>(null);
  const listIndex = useRef(0);
  const opener = useRef<HTMLButtonElement | null>(null);
  const firstPressOutside = useRef(false);
  const nextStep = useRef<Piece | null>(null);
  useLayoutEffect(() => {
    if (!action) {
      if (opener.current?.isConnected) opener.current.focus();
      opener.current = null;
    }
  }, [action]);
  const [query, search] = useState("");
  const [filter, setFilter] = useState("");
  const [anchor, setDay] = useState("");
  const [period, setPeriod] = useState<Period>("week");
  const [revision, bump] = useState(0);
  const today = localDay(at);
  const reload = () => bump(n => n + 1);
  useEffect(() => {
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, []);
  const ideas = view === "Ideas";
  const trash = view === "Trash";
  const command = ideas ? "ideas" : trash ? "trash" : "pieces";
  const refreshKey = at + "/" + revision;
  const { data: rows, status } = useRead<Piece[]>(run, command, {}, refreshKey);
  // The card ref handles a move to a visible stage. After deletion or a move
  // beyond Show more, use the next visible item in the same keyboard order.
  useLayoutEffect(() => {
    const target = nextStep.current;
    if (action || busy || selected || !target || !rows || !screen.current) return;
    const current = rows.find(p => p.id === target.id);
    if (target.deletedAt ? !!current : current?.version !== target.version) return;
    nextStep.current = null;
    const items = screen.current.querySelectorAll<HTMLElement>(listItems);
    const row = items[Math.min(listIndex.current, items.length - 1)];
    const button = row instanceof HTMLButtonElement ? row : row?.querySelector("button");
    (button ?? screen.current.querySelector<HTMLElement>(".empty button, .cs-day:enabled, .cs-search input"))?.focus();
  }, [action, busy, selected, rows]);
  const item = selected && rows?.find(p => p.id === selected);
  const options = useMemo(() => {
    const values = new Map<string, string>();
    for (const p of rows ?? []) {
      const field = ideas ? p.tag : p.platform;
      if (field) values.set(field.toLowerCase(), field);
    }
    // Keep an active filter even when the last matching idea gets a new tag.
    if (ideas && filter) values.set(filter.toLowerCase(), filter);
    return [...values.values()].sort((a, b) => a.localeCompare(b));
  }, [rows, ideas, filter]);
  const active = options.includes(filter) ? filter : "";
  const visible = useMemo(() => {
    const words = query.toLowerCase().trim().split(/\s+/);
    return (rows ?? []).filter(p => {
      if (active && (ideas ? p.tag : p.platform)?.toLowerCase() !== active.toLowerCase()) return false;
      if (!query) return true;
      const text = [p.title, "#" + p.tag, p.platform, p.format && formats[p.format]].join(" ").toLowerCase();
      return words.every(w => text.includes(w));
    });
  }, [rows, query, ideas, active]);
  function navigate(next: View) {
    nextStep.current = null;
    setTab(next);
    focus("");
    search("");
    setFilter("");
  }
  async function apply(input: Change) {
    const { command, ...fields } = input;
    return await run(command, fields) as ChangeResult;
  }
  async function quick(input: Change, message: string, undo?: (result: Piece) => Change) {
    const focusNext = trash && input.command === "restore" ? focusAfterTrash(input.id) : undefined;
    let result: Piece;
    const ok = await change(async () => { result = await apply(input); });
    if (ok) {
      if (input.command === "stage") nextStep.current = result!;
      reload();
      focusNext?.();
      setNotice(message, undo ? () => quick(undo(result), "Change undone.") : undefined);
    }
  }
  const controls: Controls = {
    busy, open,
    move(piece, stage) {
      void quick({ command: "stage", id: piece.id, version: piece.version, stage },
        stage === "ready" ? "Marked ready." : "Moved back to scripting.",
        p => ({ command: "stage", id: p.id, version: p.version, stage: stage === "ready" ? "scripting" : "ready" }));
    },
    // Developing or moving a piece replaces its button. Wait for the updated piece to render.
    focusStep(piece, button) {
      if (!button || action || busy || nextStep.current?.id !== piece.id || nextStep.current.version !== piece.version) return;
      nextStep.current = null;
      button.focus();
    },
  };
  async function save(input: Change) {
    const result = await apply(input).catch(error => {
      // Refresh the underlying piece on a conflict, keeping the editor and its unsaved text open.
      reload();
      throw error;
    });
    if (input.command === "idea") navigate("Ideas");
    if (input.command === "develop" || input.command === "copy") { navigate("Pipeline"); focus(result.id); }
    if (input.command === "delete" || (result.format && action?.kind !== "plan")) nextStep.current = result;
    if (input.command === "delete") focus("");
    if (input.command === "edit" && !ideas) { search(""); setFilter(""); }
    if (input.command === "schedule" && active && active !== result.platform) setFilter("");
    if (view === "Calendar" && (input.command === "schedule" || input.command === "posted"))
      setDay(result.postedDay ?? result.plannedDay ?? "");
    reload();
    await refresh();
    const message = result.previousScriptPath ? "Script saved. Your old draft is in Previous versions." : saved[input.command];
    setNotice(message, input.command === "delete"
      ? () => quick({ command: "restore", id: result.id, version: result.version }, "Restored.") : undefined);
  }
  const back = () => focus("");
  return <section className="card cs-root" ref={screen} onClickCapture={event => {
    if (action && firstPressOutside.current && event.detail === 2) {
      event.preventDefault();
      event.stopPropagation();
    } else if (!action) {
      const target = event.target as Element;
      opener.current = target.closest("button");
      const row = target.closest(listItems);
      if (row) listIndex.current = Array.from(event.currentTarget.querySelectorAll(listItems)).indexOf(row);
    }
  }} onMouseDownCapture={event => {
    // A second press on the opener can land on a label or button inside the new dialog.
    if (event.detail === 1) firstPressOutside.current = !action;
    if (action && firstPressOutside.current && event.detail === 2) event.preventDefault();
  }}>
    <header>
      <h1>Content Studio</h1>
      <div className="tabs">{(["Ideas", "Pipeline", "Calendar"] as const).map(name =>
        <button key={name} aria-pressed={name === view} onClick={() => navigate(name)}>{name}</button>)}</div>
      <button className="cs-trash" aria-pressed={trash} onClick={() => navigate("Trash")}><Icon name="trash" />Trash</button>
      <button className={item ? "btn" : "btn primary"} disabled={busy} onClick={() => open({ kind: "idea" })}>+ New idea</button>
    </header>
    {!rows ? status : item ? <PieceView key={item.id + item.version} {...controls} run={run}
      item={item} revision={refreshKey} origin={view} back={back} today={today} />
    : selected ? <div className="empty"><strong>This piece is no longer available.</strong>
      <button className="btn" onClick={back}>Back to {view}</button></div>
    : view === "Calendar" ? <Calendar today={today} pieces={visible} platform={active} platforms={options}
      filter={setFilter} focus={focus} day={anchor || today} period={period}
      plan={day => open({ kind: "plan", day, ready: visible.filter(p => p.stage === "ready") })}
      select={(day, next) => { setDay(day); if (next) setPeriod(next); }} />
    : <>
      <div className="cs-tools">
        {trash && <h2>Trash</h2>}
        <label className="cs-search"><Icon name="search" />
          <input type="search" placeholder={ideas ? "Search ideas" : trash ? "Search trash" : "Search pieces"}
            aria-label={ideas ? "Search ideas" : trash ? "Search trash" : "Search pieces"}
            value={query} onChange={e => search(e.target.value)} />
        </label>
        {!trash && <Filter label={ideas ? "tag" : "platform"} value={active} options={options} select={setFilter} />}
        <span className="cs-count">{visible.length} {ideas ? "idea" : trash ? "item" : "piece"}{visible.length === 1 ? "" : "s"}</span>
      </div>
      {!visible.length ? <div className="empty">
        {rows.length ? <><strong tabIndex={-1} data-trash-empty={trash || undefined}>No matches</strong><button className="btn" onClick={() => navigate(view)}>Clear filters</button></>
          : ideas ? <><strong>No ideas yet</strong>Choose New idea to capture your first topic.</>
          : trash ? <><strong tabIndex={-1} data-trash-empty>Trash is empty</strong>Deleted ideas and pieces can be restored here.</>
          : <><strong>No pieces yet</strong>Develop an idea to start writing your script.
            <button className="btn" onClick={() => navigate("Ideas")}>Go to Ideas</button></>}
      </div> : view === "Pipeline" ? <div className="cs-board">
        {(Object.keys(stages) as Step[]).map(step => <Column key={step} step={step} today={today} {...controls}
          items={visible.filter(p => p.stage === step)} focus={focus} />)}
      </div> : <List key={view} items={visible} open={open} busy={busy} trash={trash}
        purge={p => confirmPurge({
          id: p.id, title: p.title, related: p.scriptPath ? ", its script and previous drafts" : undefined,
          purge: () => run("purge", { id: p.id, version: p.version }).finally(reload),
        })}
        restore={p => quick({ command: "restore", id: p.id, version: p.version },
          p.format ? "Restored to Pipeline." : "Restored to Ideas.",
          item => ({ command: "delete", id: item.id, version: item.version }))} />}
    </>}
    {action && <Form action={action} Editor={Editor} busy={busy} today={today} save={save} run={run}
      pipeline={() => navigate("Pipeline")} close={() => open(undefined)} />}
  </section>;
}

function List({ items, trash, open, busy, restore, purge }: {
  items: Piece[]; trash: boolean; open(action: Action): void; busy: boolean; restore(p: Piece): void; purge(p: Piece): void;
}) {
  const [limit, setLimit] = useState(40);
  return <div className={trash ? "cs-list cs-removed" : "cs-list"}>
    <div className="cs-line caption"><span>{trash ? "Deleted item" : "Idea"}</span><span>{trash ? "Deleted on" : "Tag"}</span></div>
    {items.slice(0, limit).map(p => <div key={p.id} className="cs-line">
      {trash ? <span className="cs-title">{p.title}<small>{p.format ? formats[p.format] + " · " + p.platform : "Idea"}</small></span>
        : <button className="cs-title" title="Edit idea" disabled={busy} onClick={() => open({ kind: "edit", piece: p })}>
          {p.title}<Icon name="edit" /></button>}
      {p.deletedAt ? <time>{displayDate(localDay(p.deletedAt))}</time>
        : p.tag ? <span className="cs-tag">#{p.tag}</span> : <span className="cs-untagged">—</span>}
      {trash ? <div className="cs-actions">
          <button className="btn" disabled={busy} onClick={() => restore(p)}>Restore</button>
          <button className="btn" data-purge={p.id} disabled={busy} onClick={() => purge(p)}>Delete forever</button>
        </div>
        : <div className="cs-actions">
          <button className="btn" disabled={busy} onClick={() => open({ kind: "develop", piece: p })}>Develop <Icon name="next" /></button>
          <button className="icon-button cs-delete" disabled={busy} title="Move to trash"
            aria-label={"Move " + p.title + " to trash"} onClick={() => open({ kind: "delete", piece: p })}><Icon name="trash" /></button>
        </div>}
    </div>)}
    <More remaining={items.length - limit} show={() => setLimit(limit + 40)} />
  </div>;
}

function Column({ step, items, focus, today, busy, move, open, focusStep }: Controls & {
  step: Step; items: Piece[]; focus(id: string): void; today: string;
}) {
  const [limit, setLimit] = useState(20);
  const ordered = step === "scheduled" ? [...items].sort((a, b) => a.plannedDay!.localeCompare(b.plannedDay!))
    : step === "posted" ? [...items].sort((a, b) => b.postedDay!.localeCompare(a.postedDay!)) : items;
  return <section className="cs-column" data-step={step}>
    <h2>{step === "posted" ? <Icon name="check" /> : <i className="diamond" />}{stages[step]}<span>{items.length}</span></h2>
    {!items.length && <p className="cs-hint">No pieces here</p>}
    {ordered.slice(0, limit).map(p => {
      const day = p.postedDay ?? p.plannedDay;
      return <article className="cs-tile" key={p.id}>
        <button className="cs-main" onClick={() => focus(p.id)} title={"Open " + p.title}>
          <div className="cs-meta"><Icon name={p.format!} />{formats[p.format!]}<span>{p.platform}</span></div>
          <strong>{p.title}</strong>
          {p.tag && <small>#{p.tag}</small>}
          {day && <time><Icon name={p.postedDay ? "check" : "date"} />{displayDate(day, today)}
            <Overdue piece={p} today={today} /></time>}
        </button>
        <div className="cs-step">
          <button onClick={() => focus(p.id)} aria-label={"Open script for " + p.title}><Icon name="edit" /> Script</button>
          <button ref={button => focusStep(p, button)} disabled={busy} onClick={() => step === "scripting" ? move(p, "ready")
            : open({ kind: step === "ready" ? "schedule" : "posted", piece: p })}>
            {{ scripting: "Mark ready", ready: "Schedule", scheduled: "Mark as posted", posted: "Edit post" }[step]}
            <Icon name="next" />
          </button>
        </div>
      </article>;
    })}
    <More remaining={items.length - limit} show={() => setLimit(limit + 20)} />
  </section>;
}
