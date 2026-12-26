import { useState, type ComponentType, type ReactNode } from "react";
import { clock, colours, minute, repeats, type Change, type Entry, type Fields } from "../calendar";

export type EditorComponent = ComponentType<{
  title: string; submit: string; children: ReactNode; save: () => Promise<void>;
  close: () => void; disabled?: boolean; dirty?: boolean; danger?: boolean;
}>;

export function Edit({ item, day, todo, Editor, close, save }: {
  item?: Entry; day: string; todo: boolean; Editor: EditorComponent; close: () => void;
  save: (change: Change) => Promise<void>;
}) {
  const [mode, setMode] = useState<"edit" | "move" | "delete">("edit");
  const [series, setSeries] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [datePicked, setDatePicked] = useState(false);
  const [draft, setDraft] = useState<Fields>(item ? { ...item, day: item.start } : {
    title: "", day, kind: todo ? "todo" : "event", time: todo ? "" : "09:00", minutes: 60,
    detail: "", colour: "steel", repeat: "none", reminder: null,
  });
  const patch = (change: Partial<Fields>) => { setDirty(true); setDraft({ ...draft, ...change }); };
  const recurring = item && item.repeat !== "none";
  const moving = mode === "move";
  const single = recurring && draft.repeat === "none";
  const deleting = mode === "delete";
  const event = draft.kind === "event";
  const target = item && { id: item.id, version: item.version, occurrence: item.day };
  const title = deleting ? "Delete " + item!.title + "?" : moving ? "Move " + item!.title :
    !item ? "New " + (event ? "event" : "to-do") : recurring ? "Edit series" : "Edit " + (event ? "event" : "to-do");

  function submit() {
    if (!target) return save({ command: "add", fields: draft });
    if (deleting) return save({ command: "delete", ...target, series });
    if (moving) return save({ command: "move", ...target, day: draft.day, time: draft.time });
    return save({ command: "edit", ...target, fields: draft });
  }
  return <Editor title={title} close={close} save={submit} dirty={dirty && !deleting}
    danger={deleting} submit={deleting ? series ? "Delete series" : "Delete" : moving ? "Move it" : "Save"}>
    {deleting ? <>
      <p>Delete {item!.title} {series ? "on every date" : "on " + item!.day}? This can’t be undone.</p>
      {recurring && <label className="plan-series"><input type="checkbox" checked={series}
        onChange={e => setSeries(e.target.checked)} /> Delete the entire series</label>}
    </> : <>
      {!moving && <>
        {!item && <div className="tabs">
          <button type="button" aria-pressed={event} onClick={() => patch({ kind: "event", time: draft.time || "09:00" })}>Event</button>
          <button type="button" aria-pressed={!event} onClick={() => patch({ kind: "todo", time: "", reminder: null })}>To-do</button>
        </div>}
        {recurring && <div className="plan-scope">
          <span>{single ? "Only the selected date will remain." : "Changes apply to the whole series."}</span>
          <button type="button" className="btn" disabled={dirty} onClick={() => {
            setDraft({ ...item, day: item.day }); setMode("move");
          }}>Move just {item.day}</button>
        </div>}
        <label>Title<input required maxLength={200} value={draft.title}
          placeholder={event ? "What’s happening?" : "What needs doing?"} onChange={e => patch({ title: e.target.value })} /></label>
        <label>Details or location<input maxLength={500} value={draft.detail} onChange={e => patch({ detail: e.target.value })} /></label>
      </>}
      <div className="plan-fields">
        <label>{recurring && !moving && !single ? "First date" : event || single ? "Date" : "Due date"}
          <input type="date" min="1000-01-01" max="2999-12-31" required value={draft.day}
            onChange={e => { setDatePicked(true); patch({ day: e.target.value }); }} />
        </label>
        <label>{event ? "Start" : "Time (optional)"}
          <input type="time" required={event || draft.reminder !== null} value={draft.time}
            onChange={e => patch({ time: e.target.value })} />
        </label>
        {event && !moving && <label>Minutes<input type="number" min={1} max={1440} required
          value={draft.minutes || ""} onChange={e => patch({ minutes: Number(e.target.value) })} /></label>}
      </div>
      {event && draft.time && <p className="note">{minute(draft.time) + draft.minutes <= 1440 ?
        "Ends at " + clock(minute(draft.time) + draft.minutes) : "Choose an end by midnight."}</p>}
      {!moving && <>
        <div className="plan-fields">
          <label>Repeat<select value={draft.repeat} onChange={e => {
            const repeat = e.target.value as Fields["repeat"];
            patch({ repeat, day: recurring && !datePicked ? repeat === "none" ? item.day : item.start : draft.day });
          }}>
            {repeats.map(value => <option key={value} value={value}>{value === "none" ? "Doesn’t repeat" : value[0].toUpperCase() + value.slice(1)}</option>)}
          </select></label>
          <label>Remind me<select value={draft.reminder ?? ""} onChange={e => patch({
            reminder: e.target.value ? Number(e.target.value) : null,
            time: e.target.value && !draft.time ? "09:00" : draft.time,
          })}>
            <option value="">Off</option>
            {[...new Set([0, 5, 10, 15, 30, 60, 1440, draft.reminder ?? 0])].map(n =>
              <option key={n} value={n}>{!n ? "At the time" : n === 1440 ? "1 day before" : n + " min before"}</option>)}
          </select></label>
        </div>
        {draft.reminder !== null && <p className="note">Alrai will remind you while it’s open.</p>}
        {event && <div className="plan-colours">Colour
          {colours.map(colour => <button key={colour} type="button" aria-pressed={draft.colour === colour}
            className={"plan-colour " + colour} onClick={() => patch({ colour })}>{colour}</button>)}
        </div>}
        {item && <button type="button" className="btn plan-remove" onClick={() => setMode("delete")}>Delete…</button>}
      </>}
    </>}
  </Editor>;
}
