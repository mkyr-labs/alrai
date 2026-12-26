import { useLayoutEffect, useRef, useState } from "react";
import { displayDate, displayTime } from "@alrai/kit/day";
import { clock, date, minute, shift, type Entry } from "../calendar";

const scale = 62 / 60;

// Group only intersecting blocks, then use the first free column for each.
function slots(events: Entry[]) {
  const result = [];
  let ends: number[] = [];
  let group = { count: 1 };
  for (const item of events) {
    const start = minute(item.time);
    if (ends.every(end => end <= start)) {
      ends = [];
      group = { count: 1 };
    }
    const available = ends.findIndex(end => end <= start);
    const column = available < 0 ? ends.length : available;
    ends[column] = start + Math.max(item.minutes, 22);
    group.count = ends.length;
    result.push({ item, group, column, start });
  }
  return result;
}

export function Timeline({ events, open, create, current, day }: {
  events: Entry[]; open: (item: Entry) => void; create: (time: string) => void; current?: number; day: string;
}) {
  const pane = useRef<HTMLDivElement>(null);
  const first = events[0]?.time;
  useLayoutEffect(() => {
    const el = pane.current!;
    const start = first && (first < "08:00" || first >= "18:00") ? Math.max(0, minute(first) - 30) : 480;
    el.scrollTop = start * scale;
  }, [day, first]);

  return <div className="plan-scroll" ref={pane} tabIndex={0} aria-label="Day schedule">
    <div className="plan-hours">
      {Array.from({ length: 24 }, (_, i) =>
        <button key={i} className="plan-hour" aria-label={"New at " + displayTime(clock(i * 60))}
          onClick={() => create(clock(i * 60))}><time>{displayTime(clock(i * 60))}</time></button>)}
      <div className="plan-blocks">
        {slots(events).map(({ item, group, column, start }) => {
          const short = item.minutes < 42;
          const time = displayTime(item.time) + "–" + displayTime(clock(start + item.minutes));
          const info = time + (item.detail ? " · " + item.detail : "");
          return <button key={item.id} title={item.title + " · " + info} className={"plan-block " + item.colour + (short ? " compact" : "")}
            onClick={() => open(item)} style={{
              top: 10 + start * scale, height: Math.max(22, item.minutes * scale),
              left: 100 * column / group.count + "%", width: "calc(" + 100 / group.count + "% - 1px)",
            }}>
            <b>{item.title}</b>
            <small>{short ? time : info}</small>
          </button>;
        })}
      </div>
      {current !== undefined && <div className="plan-now" style={{ top: 8 + current * scale }} />}
      {!events.length && <span className="plan-empty">No events this day. Click an hour or use + New.</span>}
    </div>
  </div>;
}

export function Tasks({ items, today, open, toggle, full = false, busy }: {
  items: Entry[]; today: string; open: (item: Entry) => void; toggle: (item: Entry) => void; full?: boolean; busy: boolean;
}) {
  // Keep the row under the pointer while ticking. On returning, open items come first.
  const [tickedHere, setTickedHere] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState(false);
  const active: Entry[] = [], recent: Entry[] = [], older: Entry[] = [];
  let openCount = 0;
  for (const item of items) {
    if (!item.done) openCount++;
    if (!item.done || tickedHere.has(item.id)) active.push(item);
    else if (item.doneOn === today) recent.push(item);
    else older.push(item);
  }
  if (expanded) older.sort((a, b) => (b.doneOn ?? "").localeCompare(a.doneOn ?? ""));

  function row(item: Entry) {
    const overdue = !item.done && item.day && item.day < today;
    const due = item.day === today;
    const when = displayDate(item.day, today);
    const time = displayTime(item.time);
    const label = item.day > today && item.day < shift(today, 7)
      ? date(item.day).toLocaleDateString("en-US", { weekday: "short" }) : when;
    return <div key={item.id} className="plan-task">
      <input aria-label={"Complete " + item.title} type="checkbox" checked={item.done} disabled={busy}
        onChange={() => {
          if (!item.done) setTickedHere(ids => new Set(ids).add(item.id));
          toggle(item);
        }} />
      <button onClick={() => open(item)} title={[item.title, when, time].join(" ")}>
        <span>{item.done ? <s>{item.title}</s> : item.title}
          {full && <small>{[(overdue || due || label !== when) && when, time, item.repeat !== "none" && item.repeat, item.detail].filter(Boolean).join(" · ")}</small>}
        </span>
        <small className={overdue ? "late" : due ? "due" : ""}>{overdue ? "Overdue" : due ? "Today" : label}</small>
      </button>
    </div>;
  }

  return <section className={"plan-tasks" + (full ? " all-tasks" : "")}>
    <h2>To-dos <span>{openCount} open</span></h2>
    {!items.length && <p className="note">No to-dos yet. Choose + New to add one.</p>}
    {active.map(row)}
    {recent.map(row)}
    {!!older.length && <details className="plan-done" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>Done ({older.length})</summary>
      {expanded && older.map(row)}
    </details>}
  </section>;
}
