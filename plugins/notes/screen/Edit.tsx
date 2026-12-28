import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import type { Note, Summary } from "../index";
import { Icon } from "./List";

export type EditorComponent = ComponentType<{
  title: string; submit: string; children: ReactNode; save: () => Promise<void>;
  close: () => void; disabled?: boolean; dirty?: boolean; danger?: boolean;
}>;

export type Fields = Pick<Note, "title" | "tags" | "text">;

export function Edit({ Editor, note, quick, tag, close, save, run }: {
  run(command: string, args?: Record<string, unknown>): Promise<unknown>;
  Editor: EditorComponent; note?: Note; quick: boolean; tag: string; close: () => void;
  save: (values: Fields, original?: Note) => Promise<void>;
}) {
  const [title, setTitle] = useState(note?.title ?? "");
  const [text, setText] = useState(note?.text ?? "");
  const [tags, setTags] = useState(note?.tags ?? (tag ? [tag] : []));
  const [typing, setTyping] = useState("");
  const [known, setKnown] = useState<string[]>();
  const body = useRef<HTMLTextAreaElement>(null);
  const tagInput = useRef<HTMLInputElement>(null);
  const [copy, setCopy] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirty = title !== (note?.title ?? "") || text !== (note?.text ?? "") ||
    !!typing.trim() || JSON.stringify(tags) !== JSON.stringify(note?.tags ?? (tag ? [tag] : []));

  useEffect(() => {
    // The shared dialog starts in Title. Quick capture and editing start in the text.
    if (!note && !quick) return;
    const field = body.current!;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
    field.scrollTop = field.scrollHeight;
  }, []);

  async function loadTags() {
    if (known) return;
    try {
      const lists = await Promise.all([run("list"), run("list", { archived: true })]) as Summary[][];
      const names = new Map<string, string>();
      for (const n of lists.flat()) for (const t of n.tags) names.set(t.toLowerCase(), t);
      setKnown([...names.values()].sort((a, b) => a.localeCompare(b)));
    } catch { /* The member can still type a new tag. */ }
  }
  const prefix = typing.trim().toLowerCase();
  const suggestions = prefix ? known?.filter(t => t.toLowerCase().startsWith(prefix) &&
    !tags.some(existing => existing.toLowerCase() === t.toLowerCase())).slice(0, 6) : [];

  function addTags(value: string) {
    const next = [...tags];
    for (const tag of value.split(",").map(t => t.trim())) {
      if (tag && !next.some(t => t.toLowerCase() === tag.toLowerCase())) next.push(tag);
    }
    return next;
  }
  async function submit() {
    const name = title.trim() || text.trim().split(/\r?\n/, 1)[0].replace(/\t/g, " ").trim();
    if (!name) throw new Error("Write a note or give it a title.");
    setSaving(true);
    try {
      await save({ title: name, tags: addTags(typing), text }, copy ? undefined : note);
    } catch (error) {
      setSaving(false);
      if (note && !copy && /note (changed|missing)/i.test(String(error))) {
        setTitle(name + " (my draft)");
        setCopy(true);
        throw new Error("The original changed. Save your draft as a new note or cancel to read the latest version.");
      }
      throw error;
    }
  }
  return <Editor title={copy ? "Save a copy" : note ? "Edit note" : "New note"} close={close} save={submit}
    dirty={dirty} disabled={saving || (!!note && !dirty && !copy)} submit={copy ? "Save as new note" : "Save"}>
    <fieldset className="notes-fields" disabled={saving} onKeyDown={e => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "Enter")) {
        e.preventDefault();
        e.currentTarget.form?.requestSubmit();
      }
    }}>
      <label>Title<input placeholder="Leave blank to use the first line" value={title} onChange={e => setTitle(e.target.value)} /></label>
      <label>Note
        <textarea ref={body} value={text} placeholder="Start writing…" onChange={e => setText(e.target.value)} />
      </label>
      <div>
        <label htmlFor="notes-tags">Tags</label>
        <div className="notes-tags-input">
          {tags.map(tag => <button key={tag} type="button" className="notes-tag" aria-label={"Remove tag " + tag}
            onClick={() => setTags(tags.filter(t => t !== tag))}>{tag}<Icon name="close" /></button>)}
          <input id="notes-tags" ref={tagInput} onFocus={loadTags} autoComplete="off"
            placeholder={tags.length ? "Add a tag" : "Separate tags with commas"} value={typing}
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
        {!!suggestions?.length && <div className="notes-tags" aria-label="Suggested tags">
          {suggestions.map(value => <button key={value} type="button" className="notes-tag" onClick={() => {
            setTags([...tags, value]); setTyping(""); tagInput.current?.focus();
          }}>+ {value}</button>)}
        </div>}
      </div>
    </fieldset>
  </Editor>;
}
