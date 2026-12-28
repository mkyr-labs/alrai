import { useState } from "react";
import { displayDate } from "@alrai/kit/day";
import type { Piece, ScriptHistory } from "../content";
import { words } from "./Forms";
import { formats, Icon, Overdue, stages, useRead, type Controls, type ScreenProps } from "./ui";

type Props = Controls & {
  run: ScreenProps["run"]; item: Piece; revision: string; origin: string; today: string; back(): void;
};

export function PieceView({ item, origin, back, run, revision, busy, open, move, today }: Props) {
  const [version, select] = useState<number>();
  const { data, status } = useRead<ScriptHistory>(run, "script-history", { id: item.id, version }, revision);
  const text = data?.previous ?? data?.current.text ?? "";
  const posted = item.stage === "posted";
  const scheduled = item.stage === "scheduled";
  const stage = item.stage === "idea" ? "Idea" : stages[item.stage];
  const action = (kind: "schedule" | "posted" | "edit" | "delete" | "unpost" | "unschedule") =>
    () => open({ kind, piece: item });
  return <div className="cs-focus">
    <div className="cs-focus-head">
      <div className="cs-row">
        <button className="cs-link" onClick={back}><Icon name="back" />{origin}</button>
        <button className="btn" disabled={busy} onClick={action("edit")}><Icon name="edit" /> Edit details</button>
        <button className="icon-button cs-delete" disabled={busy} onClick={action("delete")}
          aria-label="Move to trash" title="Move to trash"><Icon name="trash" /></button>
      </div>
      <h2>{item.title}</h2>
      <div className="cs-meta"><span>{item.platform}</span>{item.format && <><Icon name={item.format} />{formats[item.format]}</>}
        {item.tag && <span className="cs-tag">#{item.tag}</span>}
      </div>
    </div>
    <div className="cs-work">
      <div className="cs-script">
        <div className="cs-row">
          <h3>Script</h3>
          {!!data?.versions.length && <select aria-label="Previous versions" value={version ?? ""}
            onChange={e => select(Number(e.target.value) || undefined)}>
            <option value="">Current script</option>
            <optgroup label="Previous versions">{data.versions.map(v =>
              <option key={v} value={v}>Version {v}</option>)}</optgroup>
          </select>}
          {version && <button className="cs-link" onClick={() => select(undefined)}>Back to current</button>}
          {data && <button className="btn primary" disabled={busy || (!!version && text === data.current.text)}
            onClick={() => open({ kind: "script", piece: item, script: data.current, text, previous: version })}>
            <Icon name="edit" />{version ? "Restore version" : text ? "Edit script" : "Write script"}</button>}
        </div>
        {!data ? status : <>
          {version && <p className="cs-history">{text === data.current.text ? "This matches the current script." :
            "Previewing a previous version. Your current script is unchanged."}</p>}
          {text ? <div className="cs-copy" tabIndex={0}>{text}</div>
            : <div className="empty"><Icon name="post" /><strong>No script yet</strong>Write your first draft here or ask Alrai for help.</div>}
          <div className="cs-footnote"><span>{words(text)}</span>
            <span>{data.versions.length ? data.versions.length + (data.versions.length === 1 ? " previous version" : " previous versions") : "Markdown"}</span>
          </div>
        </>}
      </div>
      <aside className="cs-publishing">
        <h3 className="caption">Publishing</h3>
        <div className="cs-state" data-step={item.stage}><i className="diamond" />{stage}<Overdue piece={item} today={today} /></div>
        {item.plannedDay && <p>Planned for <strong>{displayDate(item.plannedDay)}</strong></p>}
        {item.postedDay && <p>Posted on <strong>{displayDate(item.postedDay)}</strong></p>}
        {item.link && <label>Published link<input readOnly value={item.link} onFocus={e => e.currentTarget.select()} /></label>}
        {item.stage === "scripting" && <button className="btn" disabled={busy} onClick={() => move(item, "ready")}>Mark ready</button>}
        {!posted && <button className="btn" disabled={busy} onClick={action("schedule")}>{scheduled ? "Edit schedule" : "Schedule"}</button>}
        <button className="btn" disabled={busy} onClick={action("posted")}>{posted ? "Edit posted details" : "Mark as posted"}</button>
        {posted && <button className="cs-link" disabled={busy} onClick={action("unpost")}>Undo posted status</button>}
        {scheduled && <button className="cs-link" disabled={busy} onClick={action("unschedule")}>Remove from calendar</button>}
        {item.stage === "ready" && <button className="cs-link" disabled={busy} onClick={() => move(item, "scripting")}>Back to scripting</button>}
      </aside>
    </div>
  </div>;
}
