import { useState, type ComponentType, type ReactNode } from "react";
import type { Note } from "../index";
import { Icon } from "./List";

export type EditorComponent = ComponentType<{
  title: string; submit: string; children: ReactNode; save: () => Promise<void>;
  close: () => void; disabled?: boolean; dirty?: boolean; danger?: boolean;
}>;

export type Fields = Pick<Note, "title" | "tags" | "text">;

export function Edit({ Editor, note, tag, close, save }: {
  Editor: EditorComponent; note?: Note; tag: string; close: () => void;
  save: (values: Fields, original?: Note) => Promise<void>;
}) {
  const [title, setTitle] = useState(note?.title ?? "");
  const [text, setText] = useState(note?.text ?? "");
  const [tags, setTags] = useState(note?.tags ?? (tag ? [tag] : []));
  const [typing, setTyping] = useState("");
  const [copy, setCopy] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirty = title !== (note?.title ?? "") || text !== (note?.text ?? "") ||
    !!typing.trim() || JSON.stringify(tags) !== JSON.stringify(note?.tags ?? (tag ? [tag] : []));

  function addTags(value: string) {
    const next = [...tags];
    for (const tag of value.split(",").map(t => t.trim())) {
      if (tag && !next.some(t => t.toLowerCase() === tag.toLowerCase())) next.push(tag);
    }
    return next;
  }
  async function submit() {
    setSaving(true);
    try {
      await save({ title: title.trim(), tags: addTags(typing), text }, copy ? undefined : note);
    } catch (error) {
      setSaving(false);
      if (note && !copy && /note (changed|missing)/i.test(String(error))) {
        setCopy(true);
        throw new Error("The original changed. Save your draft as a new note or cancel to read the latest version.");
      }
      throw error;
    }
  }
  return <Editor title={copy ? "Save a copy" : note ? "Edit note" : "New note"} close={close} save={submit}
    dirty={dirty} disabled={saving || !title.trim() || (!dirty && !copy)} submit={copy ? "Save as new note" : "Save"}>
    <fieldset className="notes-fields" disabled={saving} onKeyDown={e => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "Enter")) {
        e.preventDefault();
        e.currentTarget.form?.requestSubmit();
      }
    }}>
      <label>Title<input placeholder="Note title" value={title} onChange={e => setTitle(e.target.value)} /></label>
      <div>
        <label htmlFor="notes-tags">Tags</label>
        <div className="notes-tags-input">
          {tags.map(tag => <button key={tag} type="button" className="notes-tag" aria-label={"Remove tag " + tag}
            onClick={() => setTags(tags.filter(t => t !== tag))}>{tag}<Icon name="close" /></button>)}
          <input id="notes-tags" placeholder={tags.length ? "Add a tag" : "Separate tags with commas"} value={typing}
            onChange={e => setTyping(e.target.value)}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey) return;
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                setTags(addTags(typing));
                setTyping("");
              }
            }} />
        </div>
      </div>
      <label><span>Note <small>Markdown</small></span>
        <textarea value={text} placeholder="Start writing…" onChange={e => setText(e.target.value)} />
      </label>
    </fieldset>
  </Editor>;
}
