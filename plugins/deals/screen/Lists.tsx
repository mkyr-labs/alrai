import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { displayDate } from "@alrai/kit/day";
import { amount, closed, deadlines, matchName, stages, type ClientRow, type DealRow, type Group, type Stage } from "../engine/fields";

export function Icon({ name }: { name: "trash" | "search" | "export" | "person" | "company" | "calendar" | "edit" }) {
  const paths = {
    trash: "M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7",
    search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M15 15l6 6",
    export: "M12 3v12 M7 10l5 5 5-5 M4 15v5h16v-5",
    person: "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M4 21v-2a7 6 0 0 1 7-5h2a7 6 0 0 1 7 5v2",
    company: "M3 21h18 M5 21V3h11v18 M16 9h4v12 M9 7h3 M9 11h3 M9 15h3",
    calendar: "M3 6h18v15H3z M7 3v5 M17 3v5 M3 11h18",
    edit: "M4 20l1-5L17 3l4 4L9 19z M14 6l4 4",
  };
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export const title = (s: string) => s[0].toUpperCase() + s.slice(1);
export const matches = (text: string, query: string) => matchName(text).includes(matchName(query.trim()));

export function Search({ label, value, set }: { label: string; value: string; set: (s: string) => void }) {
  return <label className="dl-search"><Icon name="search" />
    <input type="search" aria-label={label} placeholder={label} value={value} onChange={e => set(e.target.value)} />
  </label>;
}

export function Page<T>({ rows, size = 40, focus = -1, children }: {
  rows: T[]; size?: number; focus?: number; children: (rows: T[]) => ReactNode;
}) {
  const activePage = Math.max(0, Math.floor(focus / size) * size);
  const [offset, set] = useState(activePage);
  const page = useRef<HTMLDivElement>(null);
  const start = Math.min(offset, Math.max(0, Math.ceil(rows.length / size) - 1) * size);
  const end = Math.min(start + size, rows.length);
  useLayoutEffect(() => { if (focus >= 0) set(activePage); }, [focus, activePage]);
  useLayoutEffect(() => {
    if (focus >= start && focus < end)
      page.current?.children[focus - start]?.scrollIntoView({ block: "nearest" });
  }, [start, end, focus]);
  return <>
    {rows.length > size && <div className="dl-pages">
      <button className="btn" aria-label="Previous page" disabled={!start} onClick={() => set(start - size)}>‹</button>
      <span>{start + 1}–{end} of {rows.length}</span>
      <button className="btn" aria-label="Next page" disabled={end === rows.length} onClick={() => set(end)}>›</button>
    </div>}
    <div key={start} ref={page} className="dl-page">{children(rows.slice(start, end))}</div>
  </>;
}

export function Stages({ groups, stage, select }: {
  groups: Group[]; stage: string; select: (stage: Stage | "") => void;
}) {
  const count = groups.reduce((sum, group) => sum + group.deals.length, 0);
  return <nav className="dl-stages" aria-label="Filter by stage">
    <h2 className="caption">Stages</h2>
    <button aria-pressed={!stage} onClick={() => select("")}><b>All<span> deals</span></b><span>{count}</span></button>
    {groups.map(g => <button key={g.stage} data-stage={g.stage} aria-pressed={stage === g.stage}
      onClick={() => select(stage === g.stage ? "" : g.stage)}>
      <b><i className="diamond" />{title(g.stage)}</b><span>{g.deals.length}</span>
      {g.totals.length > 0 && <small>{g.totals.map(t => <span key={t.currency}>{amount(t)}</span>)}</small>}
    </button>)}
  </nav>;
}

// Keep same-name clients distinct everywhere without changing their saved names.
export function clientLabels(clients: ClientRow[]) {
  const grouped = new Map<string, ClientRow[]>();
  for (const client of clients) {
    const key = matchName(client.name);
    const group = grouped.get(key);
    if (group) group.push(client);
    else grouped.set(key, [client]);
  }
  const labels = new Map<string, string>();
  for (const group of grouped.values()) {
    if (group.length > 1) group.forEach((c, i) => labels.set(c.id, c.name + " (" + (i + 1) + ")"));
  }
  return labels;
}

export type Actions = {
  today: string;
  labels: Map<string, string>;
  busy: boolean;
  edit: (deal: DealRow) => void;
  openClient: (id: string) => void;
  follow: (row: DealRow | ClientRow) => void;
  move: (deal: DealRow, stage: Stage) => void;
  done: (row: DealRow | ClientRow) => void;
};

function StagePicker({ deal, actions }: { deal: DealRow; actions: Actions }) {
  const [preview, setPreview] = useState<Stage>();
  const choice = preview ?? deal.stage;
  function commit(stage: Stage) {
    if (!actions.busy && stage !== deal.stage) actions.move(deal, stage);
    setPreview(undefined);
  }
  return <label className="dl-stage" data-stage={choice}>
    <i className="diamond" />{title(choice)}<span aria-hidden="true" />
    <select aria-label={"Stage for " + deal.title} value={choice} aria-disabled={actions.busy}
      onBlur={() => setPreview(undefined)}
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const index = stages.indexOf(choice);
        const position = { ArrowUp: index - 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowRight: index + 1,
          Home: 0, End: stages.length - 1, PageUp: 0, PageDown: stages.length - 1 }[event.key];
        if (position !== undefined) setPreview(stages[position] ?? choice);
        else if (event.key === "Escape") setPreview(undefined);
        else if (event.key === "Enter") commit(choice);
        else if (event.key.length === 1 && event.key !== " ") {
          setPreview(stages.find(stage => stage.startsWith(event.key.toLowerCase())) ?? choice);
        } else return;
        event.preventDefault();
      }}
      onChange={event => commit(event.target.value as Stage)}>
      {stages.map(s => <option value={s} key={s}>{title(s)}</option>)}
    </select>
  </label>;
}

function When({ label, day, today, onClick }: { label: string; day: string; today: string; onClick: () => void }) {
  const task = label === "Deliver" && day < today ? "Delivery" : label;
  return <button className={"dl-when" + (day < today ? " late" : day === today ? " today" : "")} onClick={onClick}>
    <b>{task}{day < today && " late"}</b>
    <time dateTime={day}>{day === today ? "Today" : displayDate(day, today)}</time>
  </button>;
}

export function DealList({ rows, actions, mode = "pipeline" }: {
  rows: (DealRow | ClientRow)[]; actions: Actions; mode?: "pipeline" | "due" | "client";
}) {
  const { today, busy, edit, openClient, follow, done } = actions;
  return <div className={"dl-list dl-" + mode}>
    <div className="dl-row dl-labels"><span>Deal{mode !== "client" && " / Client"}</span>
      <span>Value</span><span>Stage</span><span>{mode === "due" ? "Due" : "Next date"}</span></div>
    {rows.map(d => {
      if ("name" in d) return <div key={d.id} className="dl-row dl-client-due">
        <div className="dl-subject">
          <button onClick={() => openClient(d.id)}>{actions.labels.get(d.id) ?? d.name}</button>
          <small>{d.hint || "Client follow-up"}</small>
        </div>
        <div className="dl-dates"><When label="Follow-up" day={d.followUp} today={today} onClick={() => follow(d)} /></div>
        <button className="btn dl-done" disabled={busy} onClick={() => done(d)}>Done</button>
      </div>;
      const dates = deadlines(d);
      const visible = mode === "due" ? dates.filter(item => item.day <= today) : dates.slice(0, 1);
      const client = actions.labels.get(d.client) ?? d.clientName;
      return <div className="dl-row" key={d.id}>
        <div className="dl-subject">
          <button title={"Edit " + d.title} onClick={() => edit(d)}>{d.title}</button>
          {mode !== "client" && <button title={"Open " + client} onClick={() => openClient(d.client)}>{client}</button>}
        </div>
        <span className="dl-value">{amount(d)}</span>
        <StagePicker deal={d} actions={actions} />
        <div className="dl-dates">
          {visible.map(({ label, day }) =>
            <When key={label} {...{ label, day, today }} onClick={() => label === "Follow-up" ? follow(d) : edit(d)} />)}
          {!dates.length && !closed(d.stage) && <button className="dl-when" title={"Set follow-up for " + d.title}
            onClick={() => follow(d)}><Icon name="calendar" />Set date</button>}
        </div>
        {mode === "due" && d.followUp && d.followUp <= today &&
          <button className="btn dl-done" title={"Complete follow-up for " + d.title} aria-label={"Done with follow-up for " + d.title}
          disabled={busy} onClick={() => done(d)}>Done</button>}
      </div>;
    })}
  </div>;
}
