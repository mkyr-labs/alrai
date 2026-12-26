import { useState } from "react";
import { displayDate, displayTime, localDay } from "@alrai/kit/day";
import { scope, editChanges, type Fields, type Request } from "@alrai/planner/calendar";
import type { Hub } from "./model";
import { Editor } from "./Review";

function when(item: Fields, today: string) {
  return [displayDate(item.day, today), displayTime(item.time)].filter(Boolean).join(" · ");
}

export function PlanReview({ item, hub }: { item: Request; hub: Hub }) {
  const { id, before, after, change } = item;
  const [editing, setEditing] = useState(false);
  const [day, setDay] = useState(after?.day ?? "");
  const [time, setTime] = useState(after?.time ?? "");
  const today = localDay(hub.data.at);
  function show(field: keyof Fields, value: string) {
    if (value === "none") return value;
    return field === "day" ? displayDate(value, today) : field === "time" ? displayTime(value) : value;
  }
  const move = change.command === "move";
  const extent = scope(item);
  const verb = { move: "Move", add: "Add", edit: "Edit", done: "Complete", delete: "Delete" }[change.command];
  const approve = () => window.alrai.plan({ command: "approve", id, day, time });
  return <section className="card approval plan-review">
    <h3 className="caption">Needs your OK</h3>
    {change.command === "edit" && before && after ? <p>
      Edit {before.title === after.title && <b>{before.title}</b>}
      {editChanges(before, after).map(c => <span key={c.key}>
        {c.key !== "title" && <><br />{c.label} · </>}<s>{show(c.key, c.from)}</s> → <b>{show(c.key, c.to)}</b>
      </span>)}
      {extent && <small> · {extent}</small>}
    </p> : <p>{verb} <b>{before?.title ?? after?.title}</b><br />
      {before && (after ? <s>{when(before, today)}</s> : when(before, today))}
      {before && after && " → "}{after && when({ ...after, day, time }, today)}
      {!move && after?.kind === "event" && <small> · {after.minutes} min</small>}
      {after && after.repeat !== "none" && <small> · {after.repeat}</small>}
      {extent && <small> · {extent}</small>}
      {after?.reminder != null && <small> · Reminder {after.reminder ? after.reminder + " min before" : "at start"}</small>}
      {!move && after?.detail && <><br />{after.detail}</>}
    </p>}
    <div>
      <button className={change.command === "delete" ? "btn danger" : "btn primary"} disabled={hub.busy}
        onClick={() => hub.change(approve, "Planner updated.")}>{move ? "Move it" : change.command === "done" ? "Mark done" : change.command === "edit" ? "Apply edit" : verb + " it"}</button>
      {move && <button className="btn" onClick={() => setEditing(true)}>Other time</button>}
      <button className="btn" disabled={hub.busy}
        onClick={() => hub.change(() => window.alrai.plan({ command: "cancel", id }), "Cancelled. Your plan hasn’t changed.")}>Cancel</button>
    </div>
    {editing && after && <Editor title={"Move " + after.title} submit="Move it" close={() => {
      setEditing(false); setDay(after.day); setTime(after.time);
    }} save={async () => { await approve(); await hub.refresh(); hub.setNotice("Planner updated."); }}>
      <label>Date<span className="date-field">{displayDate(day, today)}
        <input type="date" data-error="Choose a valid date." min="1000-01-01" max="2999-12-31" required value={day}
          onClick={e => e.currentTarget.showPicker()} onChange={event => setDay(event.target.value)} />
      </span></label>
      <label>Time<input type="time" data-error="Choose a time." required={after.kind === "event" || after.reminder !== null}
        value={time} onChange={event => setTime(event.target.value)} /></label>
    </Editor>}
  </section>;
}
