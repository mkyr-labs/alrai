import { useMemo, useState } from "react";
import { displayDate, localDay } from "@alrai/kit/day";
import { calendar, date, type Period, type Piece } from "../content";
import { Filter, Icon, More, Overdue } from "./ui";

type Props = {
  today: string; day: string; period: Period; select(day: string, period?: Period): void; plan(day: string): void;
  pieces: Piece[]; platform: string; platforms: string[]; filter(value: string): void; focus(id: string): void;
};

export function Calendar({ today, day, period, select, pieces, platform, platforms, filter, focus, plan }: Props) {
  const month = period === "month";
  const view = useMemo(() => calendar({ command: "calendar", day, period }, today, pieces), [day, period, today, pieces]);
  const first = month ? date(view.from) : date(day);
  if (!month) first.setDate(first.getDate() - (first.getDay() + 6) % 7);
  const offset = (first.getDay() + 6) % 7;
  const length = month ? date(view.to).getDate() : 7;
  const days = Array.from({ length: Math.ceil((length + offset) / 7) * 7 }, (_, i) => localDay(+first, i - offset));
  const groups = new Map<string, Piece[]>();
  for (const p of view.pieces) {
    if (!groups.has(p.day)) groups.set(p.day, []);
    groups.get(p.day)!.push(p);
  }
  const jump = (n: number) => {
    const target = date(day);
    if (month) target.setMonth(target.getMonth() + n, 1);
    else target.setDate(target.getDate() + n * 7);
    select(localDay(+target));
  };
  const title = month ? first.toLocaleDateString("en-US", { month: "long", year: "numeric" })
    : displayDate(view.from, today) + " – " + displayDate(view.to, today);
  return <>
    <div className="cs-tools">
      <div className="tabs">{(["week", "month"] as const).map(p =>
        <button key={p} aria-pressed={p === period} onClick={() => select(day, p)}>{p === "week" ? "Week" : "Month"}</button>)}</div>
      <Filter label="platform" options={platforms} value={platform} select={filter} />
      <div className="cs-jump">
        {(today < view.from || today > view.to) && <button className="btn" onClick={() => select(today)}>Today</button>}
        <button aria-label={"Previous " + period} disabled={view.from <= "1000-01-01"} onClick={() => jump(-1)}>‹</button>
        <label>{title}<input type="date" aria-label="Go to date" value={day} min="1000-01-01" max="2999-12-31"
          onClick={e => e.currentTarget.showPicker()} onChange={e => e.target.value && e.target.validity.valid && select(e.target.value)} /></label>
        <button aria-label={"Next " + period} disabled={view.to >= "2999-12-31"} onClick={() => jump(1)}>›</button>
      </div>
    </div>
    <div className="cs-dates" key={period + view.from}>
      <div className={month ? "cs-month" : "cs-week"}>
        {days.map(value => {
          const outside = value < view.from || value > view.to;
          const items = groups.get(value) ?? [];
          return <section key={value} className={outside ? "cs-outside" : value === today ? "cs-today" : ""}>
            <button className="cs-day" disabled={outside} title={"Schedule for " + displayDate(value)}
              aria-label={"Schedule for " + displayDate(value)} onClick={() => plan(value)}>
              {displayDate(value, value)}
            </button>
            <Day items={items} focus={focus} month={month} today={today} />
            {month && items.length > 2 && <button className="cs-link cs-extra" onClick={() => select(value, "week")}>
              +{items.length - 2} more</button>}
          </section>;
        })}
      </div>
    </div>
    <footer className="cs-legend">
      <span data-step="scheduled"><i className="diamond" />Scheduled</span>
      <span data-step="posted"><i className="diamond" />Posted</span>
      <span>{!view.pieces.length && "No pieces this " + period + ". "}Choose a day to schedule a ready piece.</span>
    </footer>
  </>;
}

function Day({ items, focus, month, today }: { items: Piece[]; focus(id: string): void; month: boolean; today: string }) {
  const [limit, setLimit] = useState(20);
  return <>
    {items.slice(0, month ? 2 : limit).map(p => <button className="cs-slot" key={p.id} data-step={p.stage}
      title={[p.title, p.platform, p.stage].join(" · ")} onClick={() => focus(p.id)}>
      <small><Icon name={p.stage === "posted" ? "check" : "date"} />{p.platform}</small>
      <span>{p.title}</span>
      <Overdue piece={p} today={today} />
    </button>)}
    {!month && <More remaining={items.length - limit} show={() => setLimit(limit + 20)} />}
  </>;
}
