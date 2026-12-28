import { useState } from "react";
import { displayDate } from "@alrai/kit/day";
import { commonPlatforms, type Change, type Format } from "../content";
import { formats, useRead, type Action, type ScreenProps } from "./ui";

type Props = {
  action: Action; today: string; Editor: ScreenProps["Editor"]; busy: boolean; run: ScreenProps["run"];
  save(change: Change): Promise<void>; close(): void; pipeline(): void;
};

function Suggestions({ run, select, value }: { run: ScreenProps["run"]; select(v: string): void; value: string }) {
  const { data = commonPlatforms } = useRead<string[]>(run, "platforms", {}, "");
  const custom = data.filter(v => !commonPlatforms.includes(v));
  const choices = [...custom.slice(-3), ...commonPlatforms].slice(0, 7);
  return <>
    <datalist id="cs-platforms">{data.map(v => <option key={v} value={v} />)}</datalist>
    <div className="cs-suggestions">{choices.map(v => <button key={v} type="button"
      aria-pressed={value.trim().toLowerCase() === v.toLowerCase()} onClick={() => select(v)}>{v}</button>)}</div>
  </>;
}

function publishedLink(input: string) {
  const link = input.trim();
  if (!link) throw new Error("Add the link to your post.");
  if (/^https?:\/\//i.test(link)) return link;
  if (!/^[\w-]+(?:\.[\w-]+)+(?:[/?#]|$)/.test(link))
    throw new Error("Paste the full link, starting with https://");
  return "https://" + link;
}

export function Form({ action, today, Editor, busy, save, close, pipeline, run }: Props) {
  const [selected, select] = useState("");
  const piece = action.kind === "plan" ? action.ready.find(p => p.id === selected)
    : action.kind === "idea" ? undefined : action.piece;
  const [title, setTitle] = useState(piece?.title ?? "");
  const [tag, setTag] = useState(piece?.tag ?? "");
  const [format, setFormat] = useState<Format>(piece?.format ?? "post");
  const [platform, setPlatform] = useState(piece?.platform ?? "");
  const [link, setLink] = useState(piece?.link ?? "");
  const [day, setDay] = useState(action.kind === "plan" ? action.day :
    (action.kind === "posted" ? piece?.postedDay : piece?.plannedDay) ?? today);
  const [text, setText] = useState(action.kind === "script" ? action.text : "");
  const details = <>
    <label>Title<input required pattern=".*\S.*" data-error={piece?.format ? "Give your piece a title." : "Give your idea a title."}
      maxLength={200} value={title} onChange={e => setTitle(e.target.value)}
      placeholder="What’s the idea?" /></label>
    <label>Tag (optional)<input maxLength={50} value={tag} onChange={e => setTag(e.target.value)}
      placeholder="For example, tutorials" /></label>
  </>;
  const channel = <label>Platform<input required pattern=".*\S.*" data-error="Choose a platform or type its name."
    list="cs-platforms" maxLength={50} placeholder="Choose or type a platform"
    value={platform} onChange={e => setPlatform(e.target.value)} /></label>;
  const suggestions = <Suggestions run={run} select={setPlatform} value={platform} />;
  const production = <div className="cs-fields">
    <label>Format<select value={format} onChange={e => setFormat(e.target.value as Format)}>
      {Object.entries(formats).map(([v, name]) => <option key={v} value={v}>{name}</option>)}
    </select></label>
    {channel}
  </div>;
  const date = <label>{action.kind === "posted" ? "Posted on" : "Planned day"}
    <span className="date-field">{displayDate(day)}
      <input required type="date" min="1000-01-01" max={action.kind === "posted" ? today : "2999-12-31"}
        data-error={action.kind === "posted" ? "Choose today or an earlier posting day." : "Choose a valid date."}
        value={day} onClick={e => e.currentTarget.showPicker()} onChange={e => setDay(e.target.value)} />
    </span>
  </label>;
  const heading = <p className="cs-subject">{piece?.title}</p>;
  const target = { id: piece?.id ?? "", version: piece?.version };
  const editor = { close, disabled: busy };
  switch (action.kind) {
    case "idea":
      return <Editor {...editor} title="New idea" submit="Save idea" dirty={!!(title || tag)}
        save={() => save({ command: "idea", title, ...(tag.trim() && { tag }) })}>{details}</Editor>;
    case "edit": {
      const idea = action.piece.stage === "idea";
      const changed = title !== action.piece.title || tag !== action.piece.tag ||
        (!idea && (format !== action.piece.format || platform !== action.piece.platform));
      return <Editor {...editor} title={idea ? "Edit idea" : "Edit details"} submit="Save changes"
        dirty={changed} disabled={busy || !changed}
        save={() => save({ command: "edit", ...target, title, tag, ...(!idea && { format, platform }) })}>
        {details}{!idea && production}{!idea && suggestions}
      </Editor>;
    }
    case "develop":
      return <Editor {...editor} title="Develop idea" submit="Start piece" dirty={!!platform || format !== "post"}
        save={() => save({ command: "develop", ...target, platform, format })}>
        {heading}{production}{suggestions}
      </Editor>;
    case "script": {
      const restoring = !!action.previous;
      return <Editor {...editor} title={restoring ? "Restore version " + action.previous : "Edit script"}
        dirty={text !== action.text} disabled={busy || !text.trim() || text === action.script.text}
        submit={restoring ? "Save as current" : "Save script"}
        save={() => save({ command: "script-write", id: action.piece.id, text, version: action.script.version })}>
        <label className="cs-write">{action.piece.title}
          <textarea value={text} onChange={e => setText(e.target.value)} placeholder="Write the script or post here…"
            onKeyDown={e => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") e.currentTarget.form?.requestSubmit();
            }} />
        </label>
        <div className="cs-footnote"><span>{action.script.text ? "Your current draft will stay in Previous versions." : "Saved as Markdown."}</span>
          <span>{words(text)}</span></div>
      </Editor>;
    }
    case "plan":
      if (!action.ready.length) return <Editor {...editor} title="No ready pieces here" submit="Go to Pipeline"
        save={async () => pipeline()}>
        <p className="cs-hint">Mark a piece ready in Pipeline or check your platform filter. Then choose a day to schedule it.</p>
      </Editor>;
      return <Editor {...editor} title="Schedule piece" submit="Save schedule" dirty={!!piece || day !== action.day}
        disabled={busy || !piece} save={() => save({ command: "schedule", ...target, day })}>
        <label>Ready piece<select required value={selected} onChange={e => select(e.target.value)}>
          <option value="" disabled>Choose a piece</option>
          {action.ready.map(p => <option key={p.id} value={p.id}>{p.title} · {p.platform} · {formats[p.format!]}</option>)}
        </select></label>
        {date}
        <p className="cs-hint">This adds the piece to your calendar. You’ll publish it yourself.</p>
      </Editor>;
    case "schedule": {
      const changed = day !== (action.piece.plannedDay ?? today) || platform !== action.piece.platform;
      return <Editor {...editor} title={action.piece.plannedDay ? "Edit schedule" : "Schedule piece"} submit="Save schedule"
        dirty={changed} disabled={busy || (!!action.piece.plannedDay && !changed)}
        save={() => save({ command: "schedule", ...target, day, platform })}>
        {heading}<div className="cs-fields">{date}{channel}</div>{suggestions}
        <p className="cs-hint">This adds the piece to your calendar. You’ll publish it yourself.</p>
      </Editor>;
    }
    case "posted": {
      const posted = action.piece.stage === "posted";
      const changed = link !== (action.piece.link ?? "") || day !== (action.piece.postedDay ?? today);
      return <Editor {...editor} title={posted ? "Edit posted details" : "Mark as posted"}
        submit={posted ? "Save changes" : "Mark as posted"}
        dirty={changed} disabled={busy || (posted && !changed)}
        save={() => save({ command: "posted", ...target, link: publishedLink(link), day })}>
        {heading}
        <label>Published link<input required inputMode="url" data-error="Add the link to your post." maxLength={2048} placeholder="https://"
          value={link} onChange={e => setLink(e.target.value)} /></label>
        {date}
      </Editor>;
    }
    case "unpost":
    case "unschedule":
      return <Editor {...editor} title={action.kind === "unpost" ? "Undo posted status?" : "Remove from calendar?"}
        submit="Move to ready" save={() => save({ command: "stage", ...target, stage: "ready" })}>
        {heading}<p className="cs-hint">{action.kind === "unpost"
          ? "This clears the posting date, link and any planned day in Content Studio. The public post stays untouched."
          : "This removes the planned day. Your script stays saved."}</p>
      </Editor>;
    case "delete":
      return <Editor {...editor} title="Move to trash?" submit="Move to trash" danger
        save={() => save({ command: "delete", ...target })}>
        {heading}<p className="cs-hint">You can restore this {action.piece.format ? "piece and its script" : "idea"} from Trash.</p>
      </Editor>;
  }
}

export function words(text: string) {
  const count = text.match(/\S+/g)?.length ?? 0;
  return count.toLocaleString() + (count === 1 ? " word" : " words");
}
