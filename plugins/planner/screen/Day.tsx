import { useLayoutEffect, useRef } from "react";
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

export function Timeline({ events, open, current, day }: {
  events: Entry[]; open: (item: Entry) => void; current?: number; day: string;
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
        <div key={i} className="plan-hour"><time>{clock(i * 60)}</time></div>)}
      <div className="plan-blocks">
        {slots(events).map(({ item, group, column, start }) => {
          const info = item.time + "–" + clock(start + item.minutes) + (item.detail ? " · " + item.detail : "");
          return <button key={item.id} title={item.title + " · " + info} className={"plan-block " + item.colour}
            onClick={() => open(item)} style={{
              top: 10 + start * scale, height: Math.max(22, item.minutes * scale),
              left: 100 * column / group.count + "%", width: "calc(" + 100 / group.count + "% - 1px)",
            }}>
            <b>{item.title}</b>
            {item.minutes >= 38 && <small>{info}</small>}
          </button>;
        })}
      </div>
      {current !== undefined && <div className="plan-now" style={{ top: 8 + current * scale }} />}
      {!events.length && <span className="plan-empty">No events this day. Use + New to add one.</span>}
    </div>
  </div>;
}

export function Tasks({ items, today, open, toggle, full = false, busy }: {
  items: Entry[]; today: string; open: (item: Entry) => void; toggle: (item: Entry) => void; full?: boolean; busy: boolean;
}) {
  const count = items.filter(item => !item.done).length;
  return <section className={"plan-tasks" + (full ? " all-tasks" : "")}>
    <h2>To-dos <span>{count} open</span></h2>
    {!items.length && <p className="note">No to-dos yet. Choose + New to add one.</p>}
    {[...items].sort((a,b) => Number(a.done) - Number(b.done)).map(item => {
      const overdue = !item.done && item.day < today;
      const due = item.day === today;
      const label = date(item.day).toLocaleDateString("en-US", item.day > today && item.day < shift(today, 7)
        ? { weekday: "short" } : { month: "short", day: "numeric" });
      return <div key={item.id} className="plan-task">
        <input aria-label={"Complete " + item.title} type="checkbox" checked={item.done} disabled={busy}
          onChange={() => toggle(item)} />
        <button onClick={() => open(item)} title={[item.title, item.day, item.time].join(" ")}>
          <span>{item.done ? <s>{item.title}</s> : item.title}
            {full && <small>{[item.day, item.time, item.repeat !== "none" && item.repeat, item.detail].filter(Boolean).join(" · ")}</small>}
          </span>
          <small className={overdue ? "late" : due ? "due" : ""}>{overdue ? "Overdue" : due ? "Today" : label}</small>
        </button>
      </div>;
    })}
  </section>;
}
