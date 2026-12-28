import { useState } from "react";
import { displayDate, displayTime, localDay } from "@alrai/kit/day";
import type { Piece, ScriptHistory } from "../content";
import { words } from "./Forms";
import { formats, Icon, Overdue, stages, useRead, type Controls, type ScreenProps } from "./ui";

type Props = Controls & {
  run: ScreenProps["run"]; item: Piece; revision: string; origin: string; today: string; back(): void;
};

// Only headings and bold are styled. Everything else stays literal text, including HTML.
function ScriptText({ text }: { text: string }) {
  return <div className="cs-copy" tabIndex={0}>{text.split(/\r?\n/).map((line, i) => {
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const words = (heading?.[2] ?? line).split(/\*\*([^*]+)\*\*/).map((part, j) =>
      j % 2 ? <strong key={j}>{part}</strong> : part);
    return heading ? <h4 key={i} aria-level={heading[1].length}>{words}</h4>
      : <div key={i}>{line ? words : <br />}</div>;
  })}</div>;
}

export function PieceView({ item, origin, back, run, revision, busy, open, move, today, focusStep }: Props) {
  const [version, select] = useState<number>();
  const { data, status } = useRead<ScriptHistory>(run, "script-history", { id: item.id, version }, revision);
  const text = data?.previous ?? data?.current.text ?? "";
  const dates = data?.versions.map(v => displayDate(localDay(v.at), today) + " · " + displayTime(new Date(v.at))) ?? [];
  const posted = item.stage === "posted";
  const scheduled = item.stage === "scheduled";
  const firstDraft = item.stage === "scripting" && data && !data.current.text.trim() && !version;
  const stage = item.stage === "idea" ? "Idea" : stages[item.stage];
  const action = (kind: "schedule" | "posted" | "edit" | "delete" | "unpost" | "unschedule") =>
    () => open({ kind, piece: item });
  return <div className="cs-focus" ref={root => focusStep(item, root?.querySelector("button.primary") ?? null)}>
    <div className="cs-focus-head">
      <div className="cs-row">
        <button className="cs-link" onClick={back}><Icon name="back" />{origin}</button>
        <button className="btn" disabled={busy || !data || !!version}
          title={version ? "Go back to the current script to copy it" : undefined}
          onClick={() => data && open({ kind: "copy", piece: item, script: data.current })}>Copy to another platform</button>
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
            <optgroup label="Previous versions">{data.versions.map((v, i) =>
              <option key={v.version} value={v.version}>{dates[i]}
                {(dates[i] === dates[i + 1] || dates[i] === dates[i - 1]) && " · #" + v.version}</option>)}</optgroup>
          </select>}
          {version && <button className="cs-link" onClick={() => select(undefined)}>Back to current</button>}
          {data && <button className={firstDraft ? "btn primary" : "btn"} disabled={busy || (!!version && text === data.current.text)}
            onClick={() => open({ kind: "script", piece: item, script: data.current, text, previous: version })}>
            <Icon name="edit" />{version ? "Restore version" : text.trim() ? "Edit script" : "Write script"}</button>}
        </div>
        {!data ? status : <>
          {version && <p className="cs-history">{text === data.current.text ? "This matches the current script." :
            "Previewing a previous version. Your current script is unchanged."}</p>}
          {text.trim() ? <ScriptText text={text} />
            : <div className="empty"><Icon name="post" /><strong>No script yet</strong>Write your first draft here or ask Alrai for help.</div>}
          <div className="cs-footnote"><span>{words(text)}</span>
            {!!data.versions.length && <span>{data.versions.length} previous {data.versions.length === 1 ? "version" : "versions"}</span>}
          </div>
        </>}
      </div>
      <aside className="cs-publishing">
        <h3 className="caption">Publishing</h3>
        <div className="cs-state" data-step={item.stage}><i className="diamond" />{stage}<Overdue piece={item} today={today} /></div>
        {item.plannedDay && <p>Planned for <strong>{displayDate(item.plannedDay)}</strong></p>}
        {item.postedDay && <p>Posted on <strong>{displayDate(item.postedDay)}</strong></p>}
        {item.link && <label>Published link<input readOnly value={item.link} onFocus={e => e.currentTarget.select()} /></label>}
        {item.stage === "scripting" && <button className={firstDraft || !data ? "btn" : "btn primary"}
          disabled={busy} onClick={() => move(item, "ready")}>Mark ready</button>}
        {!posted && <button className={item.stage === "ready" ? "btn primary" : "btn"} disabled={busy}
          onClick={action("schedule")}>{scheduled ? "Edit schedule" : "Schedule"}</button>}
        <button className={posted || scheduled ? "btn primary" : "btn"} disabled={busy}
          onClick={action("posted")}>{posted ? "Edit posted details" : "Mark as posted"}</button>
        {posted && <button className="cs-link" disabled={busy} onClick={action("unpost")}>Undo posted status</button>}
        {scheduled && <button className="cs-link" disabled={busy} onClick={action("unschedule")}>Remove from calendar</button>}
        {item.stage === "ready" && <button className="cs-link" disabled={busy} onClick={() => move(item, "scripting")}>Back to scripting</button>}
      </aside>
    </div>
  </div>;
}
