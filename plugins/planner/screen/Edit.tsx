import { useState, type ComponentType, type ReactNode } from "react";
import { displayDate, displayTime } from "@alrai/kit/day";
import { clock, colours, minute, repeats, type Change, type Entry, type Fields } from "../calendar";

export type EditorComponent = ComponentType<{
  title: string; submit: string; children: ReactNode; save: () => Promise<void>;
  close: () => void; disabled?: boolean; dirty?: boolean; danger?: boolean;
}>;

export function Edit({ item, day, today, start, todo, Editor, close, save }: {
  item?: Entry; day: string; today: string; start: string; todo: boolean; Editor: EditorComponent; close: () => void;
  save: (change: Change) => Promise<void>;
}) {
  const [mode, setMode] = useState<"edit" | "move" | "delete">("edit");
  const [series, setSeries] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [datePicked, setDatePicked] = useState(false);
  const [draft, setDraft] = useState<Fields>(item ? { ...item, day: item.start } : {
    title: "", day, kind: todo ? "todo" : "event", time: todo ? "" : start, minutes: 60,
    detail: "", colour: "steel", repeat: "none", reminder: null,
  });
  const [chosenEnd, setEnd] = useState<string>();
  const end = chosenEnd ?? clock(Math.min(1440, minute(draft.time || start) + draft.minutes) % 1440);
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
    if (target && deleting) return save({ command: "delete", ...target, series });
    if (target && moving) return save({ command: "move", ...target, day: draft.day, time: draft.time });
    const minutes = event ? (end === "00:00" ? 1440 : minute(end)) - minute(draft.time) : 0;
    if (event && minutes <= 0) throw new Error("Choose an end after the start, by midnight.");
    const { title, day, time, kind, repeat, colour, reminder, detail } = draft;
    const fields = { title, day, time, kind, repeat, colour, reminder, detail, minutes };
    return target ? save({ command: "edit", ...target, fields }) : save({ command: "add", fields });
  }
  return <Editor key={mode} title={title} close={close} save={submit} dirty={dirty && !deleting}
    danger={deleting} submit={deleting ? series ? "Delete series" : "Delete" : moving ? "Move it" : "Save"}>
    {deleting ? <>
      <p>Delete {item!.title}{series ? " on every date" : item!.day && " on " + displayDate(item!.day, today)}? This can’t be undone.</p>
      {recurring && <label className="plan-series"><input type="checkbox" checked={series}
        onChange={e => setSeries(e.target.checked)} /> Delete the entire series</label>}
    </> : <>
      {!moving && <>
        {!item && <div className="tabs">
          <button type="button" aria-pressed={event} onClick={() => patch({ kind: "event", time: draft.time || start, day: draft.day || day })}>Event</button>
          <button type="button" aria-pressed={!event} onClick={() => event && patch({ kind: "todo", time: "", reminder: null })}>To-do</button>
        </div>}
        {recurring && <div className="plan-scope">
          <span>{single ? `Stop repeating on ${displayDate(item.day, today)}. Keep this item and all earlier dates.` : "Changes apply to the whole series."}</span>
          <button type="button" className="btn" disabled={dirty} onClick={() => {
            setDraft({ ...item, day: item.day }); setMode("move");
          }}>Move just {displayDate(item.day, today)}</button>
        </div>}
        <label>Title<input data-error="Enter a title." required maxLength={200} value={draft.title}
          placeholder={event ? "What’s happening?" : "What needs doing?"} onChange={e => patch({ title: e.target.value })} /></label>
        <label>Details or location<input maxLength={500} value={draft.detail} onChange={e => patch({ detail: e.target.value })} /></label>
      </>}
      <div className="plan-fields">
        <label>{recurring && !moving && !single ? "First date" : event || single ? "Date" : "Due date"}
          <span className="date-field">{displayDate(draft.day, today)}
            <input type="date" data-error="Choose a valid date." min="1000-01-01" max="2999-12-31" value={draft.day}
              required={event || draft.repeat !== "none" || !!draft.time || draft.reminder !== null}
              onClick={e => e.currentTarget.showPicker()}
              onChange={e => { setDatePicked(true); patch({ day: e.target.value }); }} />
          </span>
        </label>
        <label>{event ? "Start" : draft.reminder !== null ? "Time for reminder" : "Time (optional)"}
          <input type="time" required={event || draft.reminder !== null} value={draft.time}
            data-error={event ? "Choose a start time." : "Choose a time for the reminder."}
            onChange={e => patch({ time: e.target.value })} />
        </label>
        {event && !moving && <label>End<input type="time" required value={end} data-error="Choose an end time."
          onChange={e => { setDirty(true); setEnd(e.target.value); }} /></label>}
      </div>
      {!event && !moving && draft.day && draft.repeat === "none" && <button type="button" className="subtle plan-clear"
        onClick={() => { setDatePicked(true); patch({ day: "", time: "", reminder: null }); }}>
          {draft.reminder !== null ? "Clear date, time and reminder" : draft.time ? "Clear date and time" : "Clear date"}
        </button>}
      {moving && event && draft.time && <p className="note">{minute(draft.time) + draft.minutes <= 1440 ?
        "Ends at " + displayTime(clock(minute(draft.time) + draft.minutes)) : "Choose an end by midnight."}</p>}
      {!moving && <>
        <div className="plan-fields">
          <label>Repeat<select value={draft.repeat} onChange={e => {
            const repeat = e.target.value as Fields["repeat"];
            patch({ repeat, day: recurring && !datePicked ? repeat === "none" ? item.day : item.start : draft.day });
          }}>
            {repeats.map(value => <option key={value} value={value}>{value === "none" ? "Doesn’t repeat" :
              value === "weekdays" ? "Weekdays (Mon–Fri)" : value[0].toUpperCase() + value.slice(1)}</option>)}
          </select></label>
          <label>Remind me<select value={draft.reminder ?? ""} onChange={e => patch({
            reminder: e.target.value ? Number(e.target.value) : null,
          })}>
            <option value="">Off</option>
            {[...new Set([0, 5, 10, 15, 30, 60, 1440, draft.reminder ?? 0])].map(n =>
              <option key={n} value={n}>{!n ? "At the time" : n === 1440 ? "1 day before" : n + " min before"}</option>)}
          </select></label>
        </div>
        {draft.reminder !== null && draft.day && draft.time && <p className="note">Alrai will remind you while it’s open.</p>}
        {event && <div className="plan-colours">Colour
          {colours.map(colour => <button key={colour} type="button" aria-pressed={draft.colour === colour}
            className={"plan-colour " + colour} onClick={() => patch({ colour })}>{colour}</button>)}
        </div>}
        {item && <button type="button" className="btn plan-remove" onClick={() => setMode("delete")}>Delete…</button>}
      </>}
    </>}
  </Editor>;
}
