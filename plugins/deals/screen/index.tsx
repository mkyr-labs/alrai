import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { displayDate, displayTime, localDay } from "@alrai/kit/day";
import {
  amount, dueRows, openTotals, totalsByCurrency, type Change, type ClientDetail, type ClientRow,
  type Client, type DealRow, type Entry, type Group, type Interaction, type Request, type Stage,
} from "../engine/fields";
import { clientLabels, DealList, Icon, matches, Page, Search, Stages, title, type Actions } from "./Lists";
import { Edit, target, type EditorComponent, type Form, type Save } from "./Edit";
import Review from "./Review";
import "./deals.css";

export type ScreenProps = {
  run(command: string, args?: Record<string, unknown>): Promise<unknown>;
  reveal(path: string): Promise<void>;
  at: string;
  refreshCount: number;
  busy: boolean;
  refresh(): Promise<void>;
  change(job: () => Promise<unknown>, message?: string, onError?: (message: string) => void): Promise<boolean>;
  setNotice(text: string, undo?: () => void): void;
  focusAfterTrash(id: string): () => void;
  confirmPurge(item: { id: string; title: string; related?: string; detail?: string; purge(): Promise<unknown> }): void;
  Editor: EditorComponent;
};
type Trashed = (Client & { latest: string; dealCount: number }) | DealRow | (Interaction & { clientName: string });
type Data = { clients: ClientRow[]; groups: Group[]; currency: string; proposals: Request[] };
type Tab = "Pipeline" | "Clients" | "Follow-ups" | "Trash";

function Empty({ heading, hint, children }: { heading: string; hint?: string; children?: ReactNode }) {
  return <div className="empty"><strong>{heading}</strong>{hint}{children}</div>;
}

function Details({ client, actions, open }: { client: ClientDetail; actions: Actions; open: (form: Form) => void }) {
  return <>
    <div className="dl-profile">
      <div className="dl-profile-title">
        <h2>{actions.labels.get(client.id) ?? client.name}</h2>
        {client.kind && <span>{title(client.kind)}</span>}
        <button className="btn" onClick={() => open({ kind: "client", client })}><Icon name="edit" />Edit client</button>
      </div>
      {(client.email || client.phone) && <div className="dl-contact">
        {client.email && <span><b>Email</b>{client.email}</span>}
        {client.phone && <span><b>Phone</b>{client.phone}</span>}
      </div>}
      {client.notes && <p className="dl-copy">{client.notes}</p>}
      {!client.email && !client.phone && !client.notes && <p>No contact details or notes yet.</p>}
      <button className="btn dl-client-date" onClick={() => actions.follow(client)}><Icon name="calendar" />
        {client.followUp ? "Follow up " + displayDate(client.followUp, actions.today) : "Set client follow-up"}</button>
    </div>
    <div className="dl-section"><h3>Deals <span>{client.deals.length}</span></h3>
      <button className="btn" onClick={() => open({ kind: "deal", client })}>+ New deal</button>
    </div>
    {client.deals.length ? <Page rows={client.deals} size={8}>{rows => <DealList rows={rows} actions={actions} mode="client" />}</Page>
      : <Empty heading="No deals yet">
          <button className="btn" onClick={() => open({ kind: "deal", client })}>+ New deal</button>
        </Empty>}
    <div className="dl-section"><h3>Timeline</h3>
      <button className="btn" onClick={() => open({ kind: "log", client })}>+ Log interaction</button>
    </div>
    {client.timeline.length ? <Page key={client.timeline[0].id} rows={client.timeline} size={12}>{rows => rows.map(item =>
      <div className="dl-event" key={item.id}>
        <i className="diamond" />
        <div><time>{displayDate(localDay(item.createdAt), actions.today)} · {displayTime(new Date(item.createdAt))}</time>
          <p className="dl-copy">{item.note}</p></div>
        <button className="icon-button" title="Edit interaction" aria-label="Edit interaction"
          onClick={() => open({ kind: "log", client, entry: item })}><Icon name="edit" /></button>
        <button className="icon-button" title="Move interaction to trash" aria-label="Move interaction to trash"
          onClick={() => open({ kind: "delete", row: item })}><Icon name="trash" /></button>
      </div>)}</Page> : <Empty heading="No interactions yet">
        <button className="btn" onClick={() => open({ kind: "log", client })}>+ Log interaction</button>
      </Empty>}
  </>;
}

export default function Deals({ run, reveal, at, refreshCount, busy, refresh, change, setNotice, Editor, setView, confirmPurge, focusAfterTrash }:
  ScreenProps & { setView(label: string): void }) {
  const [tab, setTab] = useState<Tab>("Pipeline");
  useLayoutEffect(() => setView(tab), [tab, setView]);
  const [stage, setStage] = useState<Stage | "">("");
  const [form, open] = useState<Form>();
  const [selected, select] = useState("");
  const [query, search] = useState("");
  const [data, setData] = useState<Data>();
  const [detail, setDetail] = useState<ClientDetail>();
  const [trash, setTrash] = useState<Trashed[]>();
  const [error, setError] = useState("");
  const [exportFolder, setExportFolder] = useState("");
  const [revision, reload] = useState(0);
  const retry = () => { setError(""); reload(n => n + 1); };
  const today = localDay(at);
  const inTrash = tab === "Trash";

  useEffect(() => {
    if (busy) return;
    let live = true;
    Promise.all([run("directory"), run("pipeline"), inTrash ? run("trash") : undefined, run("pending")])
      .then(([directory, groups, removed, pending]) => {
        if (!live) return;
        setData({ ...directory as Pick<Data, "clients" | "currency">, groups: groups as Group[], proposals: pending as Request[] });
        setTrash(removed as Trashed[] | undefined);
        setError("");
      }).catch(() => { if (live) setError("Couldn’t load Deals & clients."); });
    return () => { live = false; };
  }, [run, refreshCount, busy, revision, inTrash]);

  const lists = useMemo(() => {
    const clients = data?.clients ?? [];
    const deals = data?.groups.flatMap(g => g.deals) ?? [];
    const due = dueRows([...clients, ...deals], today);
    return { clients, deals, labels: clientLabels(clients), due };
  }, [data, today]);
  const { clients, labels, deals, due } = lists;
  const trashLabels = useMemo(() => clientLabels(trash?.filter(row => "name" in row) ?? []), [trash]);
  function removeForever(row: Trashed) {
    if ("name" in row) {
      const count = row.dealCount;
      const deals = count + (count === 1 ? " deal" : " deals");
      confirmPurge({
        id: row.id, title: trashLabels.get(row.id) ?? row.name,
        related: count ? ", its timeline, follow-ups and its " + deals : ", its timeline and follow-ups",
        purge: () => run("purge", { ...target(row), dealCount: count }),
      });
    } else {
      const note = "note" in row ? Array.from(row.note) : [];
      confirmPurge({
        id: row.id, title: "title" in row ? row.title : row.clientName + " · " + note.slice(0, 80).join("") + (note.length > 80 ? "…" : ""),
        detail: "title" in row ? "Notes on " + row.clientName + "’s timeline stay." : undefined,
        purge: () => run("purge", target(row)),
      });
    }
  }
  const filtered = useMemo(() => query && tab === "Clients"
    ? clients.filter(c => matches(c.name, query)) : clients, [clients, query, tab]);
  const current = tab === "Clients" ? filtered.find(c => c.id === selected) ?? filtered[0] : undefined;

  useEffect(() => {
    if (!current) return;
    let live = true;
    run("client", { id: current.id }).then(value => {
      if (live) setDetail(value as ClientDetail);
    }).catch(() => { if (live) setError("Couldn’t open this client. Refresh to see the latest list."); });
    return () => { live = false; };
  }, [run, current]);

  function navigate(next: Tab, id = "") {
    setTab(next);
    select(id);
    search("");
    setStage("");
  }
  const execute = ({ command, ...fields }: Change) => run(command, fields);
  function notice(message: string, undo?: Change) {
    setNotice(message, undo && (async () => {
      if (await change(() => execute(undo), "Change undone.")) retry();
    }));
  }
  const save: Save = async (input, message, undo, pick) => {
    // On a stale save, keep the draft open but reload the record behind it.
    // Reopening the editor must show the latest version even with a fixed clock.
    const result = await execute(input).finally(retry);
    const row = result as Entry;
    if (input.command === "client-add" && "name" in row) {
      if (pick) pick(row);
      else navigate("Clients", row.id);
    }
    if (input.command === "client-delete") select("");
    if (input.command === "add") {
      if (tab === "Clients") navigate("Clients", input.client);
      else navigate("Pipeline");
    }
    if (input.command === "client-edit") { select(row.id); search(""); }
    await refresh();
    if (input.command === "export") {
      setExportFolder((result as { folder: string }).folder.replace(/^deals\//, ""));
      setNotice("");
    } else notice(message, undo?.(row));
  };
  async function apply(input: Change, message: string, undo?: (saved: Entry) => Change) {
    const focusNext = input.command === "restore" ? focusAfterTrash(input.id) : undefined;
    let saved: Entry;
    if (await change(async () => { saved = await execute(input) as Entry; })) {
      retry();
      focusNext?.();
      notice(message, undo?.(saved!));
    }
  }
  const actions: Actions = {
    today, busy, labels,
    edit: deal => open({ kind: "deal", deal }),
    openClient: id => navigate("Clients", id),
    follow: row => open({ kind: "follow", row }),
    move: (deal, stage) => apply({ command: "move", ...target(deal), stage }, "Moved to " + title(stage) + ".",
      row => ({ command: "undo-move", ...target(row), stage: deal.stage, stageSince: deal.stageSince, followUp: deal.followUp })),
    done: row => open({ kind: "done", row }),
  };
  const newClient = tab === "Clients" || !clients.length;
  const proposals = !data || error ? [] : data.proposals.filter(item =>
    tab === "Pipeline" ? item.change.command === "add" : tab === "Clients" &&
      (item.change.command === "client-add" || item.change.command === "client-edit" || item.newClient || item.restoreClient));
  const proposalList = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = proposalList.current;
    const first = list?.firstElementChild;
    if (!list || !first) return;
    // Wrapping changes when the assistant opens, dates are added or a card is replaced.
    const measure = () => list.style.setProperty("--first-card", Math.ceil(first.getBoundingClientRect().height) + "px");
    const observer = new ResizeObserver(measure);
    observer.observe(first);
    measure();
    return () => observer.disconnect();
  }, [proposals[0]?.id]);
  const isDue = tab === "Follow-ups";
  const shown = useMemo(() => (isDue ? due : deals).filter(d => "name" in d ? matches(d.name, query) :
    (!stage || d.stage === stage) && (!query || matches(d.title + " " + d.clientName, query))),
    [isDue, due, deals, query, stage]);
  const totals = useMemo(() => {
    if (tab !== "Pipeline") return [];
    const rows = shown.filter(row => "valueMinor" in row);
    return stage ? totalsByCurrency(rows) : openTotals(rows);
  }, [tab, shown, stage]);
  return <section className="card dl-screen">
    <header>
      <h1>Deals &amp; clients</h1>
      <div className="tabs">
        {(["Pipeline", "Clients", "Follow-ups"] as const).map(name =>
          <button key={name} aria-pressed={tab === name} onClick={() => navigate(name)}>{name}
            {name === "Follow-ups" && due.length > 0 && <span>{due.length}</span>}
          </button>)}
      </div>
      <div className="dl-tools">
        <button className="icon-button" title="Export CSV files" aria-label="Export CSV files" disabled={busy || !clients.length}
          onClick={() => open({ kind: "export" })}><Icon name="export" /></button>
        <button className="icon-button" title="Trash" aria-label="Trash" aria-pressed={inTrash}
          onClick={() => navigate(inTrash ? "Pipeline" : "Trash")}><Icon name="trash" /></button>
        <button className="btn primary" disabled={!data || busy} onClick={() => open(newClient
          ? { kind: "client" } : { kind: "deal", stage: stage || undefined })}>+ New {newClient ? "client" : "deal"}</button>
      </div>
    </header>
    {proposals.length > 0 && <div className="dl-proposals" ref={proposalList}>
      {proposals.map(item => <Review key={item.id} {...{ item, run, change, busy, setNotice }} />)}
    </div>}
    {exportFolder && <div className="dl-export" role="status">
      <p>Saved in <b>deals/{exportFolder}</b>. These CSV files contain contact details and notes.</p>
      <button className="btn" onClick={() => reveal(exportFolder)
        .catch(() => setNotice("Couldn’t open the export folder. Check that it’s still in Deals."))}>Open folder</button>
      <button className="icon-button" aria-label="Dismiss export notice" onClick={() => setExportFolder("")}>×</button>
    </div>}
    {error ? <div className="dl-state" role="alert">{error} <button className="btn" onClick={retry}>Try again</button></div>
      : !data ? <div className="dl-state" role="status">Loading deals…</div>
      : inTrash ? <div className="dl-main">
        <div className="dl-bar"><h2>Trash</h2><button className="btn" onClick={() => navigate("Pipeline")}>Back to pipeline</button></div>
        {!trash ? <p>Loading trash…</p> : trash.length ? <Page rows={trash}>{rows => rows.map(row =>
          <div className="dl-removed" key={row.id}><div>
            <b>{"name" in row ? trashLabels.get(row.id) ?? row.name : "title" in row ? row.title + " · " + amount(row) : row.note}</b>
            <small>{["name" in row ? "Client" : "title" in row ? "Deal" : "Interaction",
              "name" in row ? row.email || row.latest || row.phone || (row.kind && title(row.kind)) : row.clientName,
              "Removed " + displayDate(localDay(row.deletedAt!), today)].filter(Boolean).join(" · ")}</small>
          </div>
            <span className="dl-trash-actions">
              <button className="btn" disabled={busy} onClick={() => apply({ command: "restore", ...target(row) }, "Restored.",
                restored => ({ command: "name" in restored ? "client-delete" : "delete", ...target(restored) }))}>Restore</button>
              <button className="btn" data-purge={row.id} disabled={busy} onClick={() => removeForever(row)}>Delete forever</button>
            </span>
          </div>)}</Page>
          : <div className="empty"><strong tabIndex={-1} data-trash-empty>Trash is empty</strong>Removed clients, deals and interactions appear here.</div>}
      </div>
      : !clients.length && proposals.length ? null
      : !clients.length ? <div className="dl-state">
        <Empty heading="Start with a client" hint="Add a person or company, then create a deal or set a follow-up.">
          <button className="btn primary" onClick={() => open({ kind: "client" })}>+ New client</button>
        </Empty>
      </div>
      : tab === "Clients" ? <div className={"dl-body dl-clients" + (selected ? " selected" : "")}>
        <aside>
          <Search label="Find a client" value={query} set={s => { search(s); select(""); }} />
          {filtered.length ? <Page rows={filtered} key={query} focus={filtered.indexOf(current!)}>{rows => rows.map(c =>
            <button key={c.id} aria-current={current?.id === c.id} onClick={() => select(c.id)}>
              <Icon name={c.kind === "company" ? "company" : "person"} />
              <span><strong>{labels.get(c.id) ?? c.name}</strong><small>{c.hint || (c.kind ? title(c.kind) : "Client")}</small></span>
            </button>)}</Page> : <p>No clients found.</p>}
        </aside>
        <div className="dl-main dl-detail" key={current?.id}>
          <button className="btn dl-back" onClick={() => select("")}>‹ All clients</button>
          {!current ? <Empty heading="No matching clients" hint="Try another name." /> :
            detail?.id === current.id ? <Details client={detail} actions={actions} open={open} /> : <p>Loading client…</p>}
        </div>
      </div> : <div className={"dl-body" + (isDue ? " dl-follow" : "")}>
        {!isDue && <Stages groups={data.groups} stage={stage} select={setStage} />}
        <div className="dl-main">
          <div className="dl-bar">
            <h2>{isDue ? "Due now" : stage ? title(stage) : "All deals"} <span>{shown.length}</span></h2>
            <Search label="Find a deal or client" value={query} set={search} />
          </div>
          {totals.length > 0 && <p className="dl-totals">
            {totals.map((t, i) => <span key={t.currency}>{!stage && i === 0 && "Open: "}{amount(t)}</span>)}
          </p>}
          {isDue && <p className="dl-hint">Follow-ups, deliveries and payments through {displayDate(today)}. Change the stage when delivered or paid.</p>}
          {shown.length ? <Page rows={shown} key={query + "|" + stage + tab}>{rows =>
            <DealList rows={rows} actions={actions} mode={isDue ? "due" : "pipeline"} />}</Page>
            : query ? <Empty heading="No matching deals" hint="Try another name or deal title." />
            : isDue ? <Empty heading="All caught up" hint="Follow-ups, deliveries and payments appear here when due." />
            : <Empty heading={stage ? "No deals in this stage" : "No deals yet"}>
                <button className="btn primary" onClick={() => open({ kind: "deal", stage: stage || undefined })}>+ New deal</button>
              </Empty>}
        </div>
      </div>}
    {form && <Edit {...{ Editor, form, clients, labels, save, busy }} lastCurrency={data?.currency} close={() => open(undefined)} />}
  </section>;
}
