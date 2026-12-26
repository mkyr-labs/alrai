import { useState } from "react";
import { scope, summary, type Fields, type Request } from "@alrai/planner/calendar";
import type { Hub } from "./model";
import { Editor } from "./Review";

function when(item: Fields, currentYear: number) {
  const day = new Date(item.day + "T12:00").toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric", year: Number(item.day.slice(0, 4)) === currentYear ? undefined : "numeric",
  });
  return [day, item.time].filter(Boolean).join(" · ");
}

export function PlanReview({ item, hub }: { item: Request; hub: Hub }) {
  const { id, before, after, change } = item;
  const [editing, setEditing] = useState(false);
  const [day, setDay] = useState(after?.day ?? "");
  const [time, setTime] = useState(after?.time ?? "");
  const year = new Date(hub.data.at).getFullYear();
  const move = change.command === "move";
  const extent = scope(item);
  const verb = { move: "Move", add: "Add", edit: "Edit", done: "Complete", delete: "Delete" }[change.command];
  const approve = () => window.alrai.plan({ command: "approve", id, day, time });
  return <section className="card approval plan-review">
    <h3 className="caption">Needs your OK</h3>
    {change.command === "edit" ? <p>{summary(item)}</p> : <p>{verb} <b>{before?.title ?? after?.title}</b><br />
      {before && (after ? <s>{when(before, year)}</s> : when(before, year))}
      {before && after && " → "}{after && when({ ...after, day, time }, year)}
      {!move && after?.kind === "event" && <small> · {after.minutes} min</small>}
      {after && after.repeat !== "none" && <small> · {after.repeat}</small>}
      {extent && <small> · {extent}</small>}
      {after?.reminder != null && <small> · Reminder {after.reminder ? after.reminder + " min before" : "at start"}</small>}
      {!move && after?.detail && <><br />{after.detail}</>}
    </p>}
    <div>
      <button className="btn primary" disabled={hub.busy}
        onClick={() => hub.change(approve, "Planner updated.")}>{move ? "Move it" : change.command === "done" ? "Mark done" : change.command === "edit" ? "Apply edit" : verb + " it"}</button>
      {move && <button className="btn" onClick={() => setEditing(true)}>Other time</button>}
      <button className="btn" disabled={hub.busy}
        onClick={() => hub.change(() => window.alrai.plan({ command: "cancel", id }), "Cancelled. Your plan hasn’t changed.")}>Cancel</button>
    </div>
    {editing && after && <Editor title={"Move " + after.title} submit="Move it" close={() => {
      setEditing(false); setDay(after.day); setTime(after.time);
    }} save={async () => { await approve(); await hub.refresh(); hub.setNotice("Planner updated."); }}>
      <label>Date<input type="date" min="1000-01-01" max="2999-12-31" required value={day} onChange={event => setDay(event.target.value)} /></label>
      <label>Time<input type="time" required={after.kind === "event" || after.reminder !== null}
        value={time} onChange={event => setTime(event.target.value)} /></label>
    </Editor>}
  </section>;
}
