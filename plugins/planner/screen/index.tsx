import { useState } from "react";
import { displayDate, displayTime, localDay } from "@alrai/kit/day";
import { clock, date, monday, month, shift, type Entry, type Change } from "../calendar";
import type { View } from "../index";
import { Tasks, Timeline } from "./Day";
import { Edit, type EditorComponent } from "./Edit";
import "./planner.css";

const modes = ["Day", "Week", "Month", "To-dos"] as const;
type Mode = typeof modes[number];
type Props = {
  plan: View; at: string; selected: string; select: (day: string) => void; mode: Mode; switchMode: (view: Mode) => void;
  focus?: Entry; close: () => void; busy: boolean; Editor: EditorComponent;
  open: (item: Entry) => void; save: (change: Change) => Promise<void>; toggle: (item: Entry) => void;
};

function label(day: string, format: Intl.DateTimeFormatOptions) {
  return date(day).toLocaleDateString("en-US", format);
}

export default function Planner({ plan, at, selected, select, mode, switchMode, focus, open, close, save, toggle, busy, Editor }: Props) {
  const [creating, create] = useState<string>();
  const today = localDay(at);
  const day = selected || today;
  const monthView = mode === "Month";
  const week = mode === "Week";
  const first = monday(monthView ? day.slice(0, 7) + "-01" : day);
  const days = Array.from({ length: monthView ? 42 : 7 }, (_, i) => shift(first, i));
  const includesToday = monthView ? day.slice(0, 7) === today.slice(0, 7)
    : week ? days.includes(today) : day === today;
  const now = new Date(at);
  const current = now.getHours() * 60 + now.getMinutes();
  const next = (Math.floor(current / 30) + 1) * 30;
  const newDay = mode === "To-dos" ? today : day;
  const title = monthView ? label(day, { month: "long", year: "numeric" })
    : week ? displayDate(first, today) + " – " + displayDate(days[6], today)
    : displayDate(day, today);
  const offset = (n: number) => select(monthView ? month(day, n) : shift(day, n * (week ? 7 : 1)));
  const showDay = (value: string) => { select(value); switchMode("Day"); };

  return <section className="card plan-screen">
    <header>
      <h1>Planner</h1>
      <div className="tabs">
        {modes.map(name => <button key={name} aria-pressed={mode === name} onClick={() => switchMode(name)}>{name}</button>)}
      </div>
      {mode !== "To-dos" && <div className="plan-jump">
        {!includesToday && <button className="btn" onClick={() => select("")}>Today</button>}
        <button aria-label={"Previous " + mode} onClick={() => offset(-1)}>‹</button>
        <label>{title}<input type="date" aria-label="Go to date" value={day} min="1000-01-01" max="2999-12-31"
          onClick={e => e.currentTarget.showPicker()} onChange={e => e.target.value && select(e.target.value)} /></label>
        <button aria-label={"Next " + mode} onClick={() => offset(1)}>›</button>
      </div>}
      <button className="btn primary" onClick={() => create("")}>+ New</button>
    </header>
    {mode === "Day" || mode === "To-dos" ? <div className={"plan-body" + (mode === "Day" ? " plan-day" : "")}>
      {mode === "Day" && <Timeline events={plan.items.filter(item => item.day === day && item.kind === "event")}
        open={open} create={create} day={day} current={day === today ? current : undefined} />}
      <Tasks key={mode + today} items={plan.todos} today={today} open={open} toggle={toggle} busy={busy} full={mode === "To-dos"} />
    </div> : <div className="plan-body plan-grid-scroll">
      <div className={monthView ? "plan-month" : "plan-week"}>
        {days.map(value => {
          const items = plan.items.filter(item => item.day === value);
          return <section key={value} className={value === today ? "is-today" : monthView && value.slice(0, 7) !== day.slice(0, 7) ? "outside" : ""}>
            <button className="plan-date" onClick={() => showDay(value)}>
              {displayDate(value, value)}
            </button>
            {items.slice(0, monthView ? 3 : undefined).map(item => item.kind === "todo" ?
              <div key={item.id} className="plan-task">
                <input type="checkbox" aria-label={"Complete " + item.title} checked={item.done} disabled={busy}
                  onChange={() => toggle(item)} />
                <button title={item.title} onClick={() => open(item)}><span>
                  {item.time && <small>{displayTime(item.time)}</small>}
                  {item.done ? <s>{item.title}</s> : item.title}
                </span></button>
              </div> : <button key={item.id} className={"plan-mini " + item.colour} title={item.title} onClick={() => open(item)}>
                <small>{displayTime(item.time)}</small> {item.title}
              </button>)}
            {monthView && items.length > 3 && <button className="plan-more" onClick={() => showDay(value)}>+{items.length - 3} more</button>}
          </section>;
        })}
      </div>
    </div>}
    {(creating !== undefined || focus) && <Edit item={focus} today={today} start={creating || clock(next % 1440)}
      day={!creating && newDay === today && next === 1440 && mode !== "To-dos" ? shift(today, 1) : newDay}
      todo={mode === "To-dos"} Editor={Editor} close={() => { create(undefined); close(); }} save={save} />}
  </section>;
}
