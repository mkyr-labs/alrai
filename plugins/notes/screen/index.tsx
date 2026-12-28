import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { displayDate, localDay } from "@alrai/kit/day";
import type { Note, Summary } from "../index";
import { Edit, type EditorComponent, type Fields } from "./Edit";
import { Icon, List } from "./List";
import { Markdown } from "./Markdown";
import "./notes.css";

export type ScreenProps = {
  target?: string;
  openLink(url: string): Promise<void>;
  reveal(path: string): Promise<void>;
  run(command: string, args?: Record<string, unknown>): Promise<unknown>;
  at: string; refreshCount: number; busy: boolean; Editor: EditorComponent;
  refresh(): Promise<void>;
  confirmPurge(item: { id: string; title: string; purge(): Promise<unknown>; removed(): void }): void;
  setNotice(text: string): void;
  change(job: () => Promise<unknown>, message?: string, onError?: (message: string) => void): Promise<boolean>;
};
const views = ["Active", "Pinned", "Archived", "Trash"] as const;
type View = typeof views[number];
const empty = {
  Active: ["No notes yet", "Choose New note to save an idea, a meeting or a draft."],
  Pinned: ["No pinned notes", "Pin a note from Active to find it here."],
  Archived: ["No archived notes", "Archive a note to keep it out of your active list."],
  Trash: ["Trash is empty", "Notes you delete can be restored here."],
};

export default function Notes({ run, target, openLink, reveal: revealFile, at, refreshCount, refresh, change, busy,
  setNotice, setView: setCrumb, Editor, confirmPurge }: ScreenProps & { setView(label: string): void }) {
  const [view, setView] = useState<View>("Active");
  useLayoutEffect(() => setCrumb(view), [view, setCrumb]);
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [rows, setRows] = useState<Summary[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState(false);
  const [readError, setReadError] = useState(false);
  const [id, select] = useState("");
  const [detail, showDetail] = useState(false);
  const [current, setCurrent] = useState<Note>();
  const [editing, edit] = useState<Note | "new" | "quick">();
  const [focus, requestFocus] = useState<"pin" | "list" | "edit">();
  const [deleting, remove] = useState<Note>();
  const [revision, reload] = useState(0);
  const [notice, showNotice] = useState<{ text: string; undo?: () => void; error?: boolean }>();
  const search = useRef<HTMLInputElement>(null);
  const lastAction = useRef<{ x: number; y: number; at: number } | null>(null);
  const today = localDay(at);
  const trash = view === "Trash";
  const words = query.trim();

  function confirm(text: string, undo?: () => void) {
    setNotice("");
    showNotice({ text, undo });
  }
  function report(text: string) {
    setNotice("");
    showNotice({ text, error: true });
  }
  function update(job: () => Promise<unknown>) {
    return change(job, "", report);
  }
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => showNotice(undefined), notice.undo || notice.error ? 8000 : 3500);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!target) return;
    let active = true;
    run("read", { id: target }).then(item => {
      if (active) reveal(item as Note);
    }).catch(() => { if (active) report("That note is no longer available."); });
    return () => { active = false; };
  }, [run, target]);

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || !["f", "n"].includes(key) ||
          !search.current?.closest(".notes-screen")?.clientWidth || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      if (key === "n") {
        if (!busy && !event.repeat) edit("quick");
        return;
      }
      showDetail(false);
      requestAnimationFrame(() => search.current?.select());
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [busy]);

  useEffect(() => {
    // Chat approvals also use the hub's change lock. Reload when it clears,
    // including when the simulation clock is frozen.
    if (busy) return;
    let active = true;
    const load = () => {
      setLoading(true);
      const filters = trash ? { trash } : { archived: view === "Archived" };
      const request = words ? run("search", { ...filters, query: words }) : run("list", filters);
      request.then(result => {
        if (!active) return;
        const notes = result as Summary[];
        if (view === "Active") notes.sort((a, b) => Number(b.pinned) - Number(a.pinned));
        setRows(view === "Pinned" ? notes.filter(n => n.pinned) : notes);
        setListError(false);
      }).catch(() => { if (active) setListError(true); })
        .finally(() => { if (active) setLoading(false); });
    };
    const timer = setTimeout(load, words ? 95 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [run, refreshCount, revision, view, words, trash, busy]);

  const tags = useMemo(() => {
    const names = new Map<string, string>();
    for (const note of rows) for (const value of note.tags) names.set(value.toLowerCase(), value);
    if (tag) names.set(tag.toLowerCase(), tag);
    return [...names.values()].sort((a, b) => a.localeCompare(b));
  }, [rows, tag]);
  const items = useMemo(() => tag ? rows.filter(n => n.tags.some(t => t.toLowerCase() === tag.toLowerCase())) : rows, [tag, rows]);
  const index = Math.max(0, items.findIndex(n => n.id === id));
  const selected = items[index];
  useEffect(() => {
    if (!selected) { setCurrent(undefined); return; }
    let active = true;
    setReadError(false);
    if (selected.unreadable) {
      setCurrent({ ...selected, text: "" });
      return;
    }
    run("read", { id: selected.id, trash: selected.trash }).then(note => {
      if (active) setCurrent(note as Note);
    }).catch(() => { if (active) setReadError(true); });
    return () => { active = false; };
  }, [selected, run]);
  const note = current?.file === selected?.file ? current : undefined;

  // The button may be disabled or replaced while saving. Focus the new control
  // once it exists, or the list when an action removes the current note.
  useEffect(() => {
    if (!focus || busy || editing || deleting || loading) return;
    if (focus === "edit" && note?.id !== id && !listError && !readError) return;
    const root = search.current?.closest(".notes-screen");
    const selector = focus === "list" ? ".notes-list" :
      focus === "pin" ? ".notes-actions [aria-pressed]" : ".notes-actions .btn:enabled, .notes-warning .btn";
    const control = root?.querySelector<HTMLElement>(selector);
    (control?.clientWidth ? control : search.current)?.focus({ preventScroll: true });
    requestFocus(undefined);
  }, [focus, busy, editing, deleting, loading, note, id, listError, readError]);

  function browse(next: View, key = "") {
    if (view !== next || words) { setRows([]); setLoading(true); }
    setView(next); setQuery(""); setTag(""); select(key); showDetail(!!key);
  }
  function reveal(item: Note) {
    browse(item.trash ? "Trash" : item.archived ? "Archived" : view === "Pinned" && item.pinned ? "Pinned" : "Active", item.id);
    setCurrent(item);
  }
  async function save(fields: Fields, original?: Note) {
    const result = await (original
      ? run("edit", { ...fields, id: original.id, version: original.version })
      : run("add", fields)) as Note;
    reveal(result);
    await refresh();
    requestFocus("edit");
    confirm("Note saved.", () => void update(async () => {
      const target = { id: result.id, version: result.version };
      if (original) {
        reveal(await run("edit", { ...target, title: original.title, text: original.text, tags: original.tags }) as Note);
      } else {
        await run("delete", target);
        showDetail(false);
      }
    }).then(ok => { if (ok) confirm(original ? "Edit undone." : "Moved to trash."); }));
  }

  async function check(item: Note, text: string, undo = false) {
    let updated!: Note;
    if (!await update(async () => {
      updated = await run("edit", { id: item.id, version: item.version, text }) as Note;
    })) return;
    setCurrent(current => current?.file === item.file ? updated : current);
    if (undo) confirm("Change undone.");
    else confirm("Checklist saved.", () => check(updated, item.text, true));
  }

  type Action = "pin" | "archive" | "delete" | "restore";
  async function act(command: Action, item: Note | Summary, undo = false) {
    const args = { id: item.id, version: item.version,
      ...(command === "archive" && { archived: !item.archived }),
      ...(command === "pin" && { pinned: !item.pinned }) };
    let result!: Note;
    const job = async () => { result = await run(command, args) as Note; };
    if (command === "delete" && !undo) {
      await job();
      await refresh();
    } else if (!await update(job)) return;
    if (undo || command === "restore") {
      reveal(result);
      if (command === "restore") requestFocus("edit");
    } else if (command === "pin" && view !== "Pinned") {
      select(item.id);
      requestFocus("pin");
    } else {
      select((items[index + 1] ?? items[index - 1])?.id ?? "");
      showDetail(false);
      requestFocus("list");
    }
    const messages = { pin: item.pinned ? "Note unpinned." : "Note pinned.", archive: item.archived ?
      "Returned to active notes." : "Note archived.", delete: "Moved to trash.", restore: "Note restored." };
    const reverse = command === "delete" ? "restore" : command === "restore" ? "delete" : command;
    confirm(undo ? "Change undone." : messages[command], undo ? undefined : () => act(reverse, result, true));
  }

  function trashActions(item: Summary | Note, reader = false) {
    return <>
      <button className="btn" disabled={busy || !item.version} onClick={() => act("restore", item)}>Restore</button>
      <button className="btn" data-purge={reader ? undefined : item.id} disabled={busy || !item.version} onClick={() => confirmPurge({
        id: item.id, title: item.title,
        purge: () => run("purge", { id: item.id, version: item.version }),
        removed() {
          showNotice(undefined);
          const position = items.findIndex(row => row.id === item.id);
          select((items[position + 1] ?? items[position - 1])?.id ?? "");
          showDetail(false);
        },
      })}>Delete forever</button>
    </>;
  }

  const filtered = !!(words || tag);
  const noItems = !items.length || listError;
  const [heading, hint] = filtered ? ["No matching notes", "Try other words or clear the filters."] : empty[view];
  const retry = <div className="empty" role="alert"><strong>Couldn’t load {listError ? "your notes" : "this note"}.</strong>
    <button className="btn" onClick={() => reload(n => n + 1)}>Try again</button></div>;
  return <section className="card notes-screen" onMouseDownCapture={event => {
    // A second click on New note lands on the modal backdrop.
    if (editing === "new" && event.target instanceof HTMLDialogElement) event.preventDefault();
  }}>
    <header>
      <h1>Notes</h1>
      <div className="tabs">{views.map(name => <button key={name} aria-pressed={view === name}
        onClick={() => browse(name)}>{name}</button>)}</div>
      <button className="btn primary" aria-keyshortcuts="Control+n" title="New note (Ctrl+N)" disabled={busy} onClick={() => edit("new")}>+ New note</button>
    </header>
    <div className="notes-body" data-detail={detail && !noItems} onClickCapture={event => {
      // Replacing a note can put a different button under the pointer and
      // restart the browser's click count. Never suppress keyboard activation.
      if (!event.detail) return;
      const { clientX: x, clientY: y, timeStamp: at } = event;
      const last = lastAction.current;
      if (last && at - last.at < 500 && Math.hypot(x - last.x, y - last.y) < 6) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      lastAction.current = event.target instanceof Element && event.target.closest(".notes-actions button")
        ? { x, y, at } : null;
    }}>
      <aside>
        <div className="notes-tools">
          <div className="notes-search"><Icon name="search" />
            <input ref={search} aria-label="Search notes" aria-keyshortcuts="Control+f" placeholder="Search notes" value={query}
              onChange={e => { setQuery(e.target.value); select(""); showDetail(false); }}
              onKeyDown={e => { if (e.key === "Escape") setQuery(""); }} />
            {query && <button aria-label="Clear search" onClick={() => { setQuery(""); search.current?.focus(); }}><Icon name="close" /></button>}
          </div>
          <div>
            <Icon name="tag" />
            <select aria-label="Filter by tag" value={tag} onChange={e => { setTag(e.target.value); select(""); showDetail(false); }}>
              <option value="">All tags</option>
              {tags.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
            <span aria-live="polite">{!listError && (loading ? "Loading…" : items.length + (items.length === 1 ? " note" : " notes"))}</span>
          </div>
        </div>
        {listError ? retry : !items.length ? !loading && <div className="empty">
          <strong tabIndex={-1} data-trash-empty={trash || undefined}>{heading}</strong>{hint}
          {filtered && <button className="btn" onClick={() => browse(view)}>Clear filters</button>}
        </div> : <List items={items} actions={trash ? trashActions : undefined} selected={index} today={today} choose={(i, open) => {
          select(items[i].id); showDetail(open);
        }} />}
      </aside>
      <section className="notes-reader" key={selected?.file}>
        <button className="notes-back" onClick={() => showDetail(false)}><Icon name="back" /> Back to notes</button>
        {noItems ? <div className="notes-blank"><Icon name={filtered ? "search" : "note"} />
          {loading && <p>Loading notes…</p>}
          {!loading && !listError && !filtered && view === "Active" &&
            <button className="btn" disabled={busy} onClick={() => edit("new")}>Write your first note</button>}</div> :
          readError ? retry : !note ? <p className="notes-blank">Opening note…</p> :
          <article>
            <div className="notes-actions">
              <span>{note.trash ? "In trash" : note.archived ? "Archived" : note.created && displayDate(localDay(note.created), today)}</span>
              {note.trash ? <div className="notes-trash-detail">{trashActions(note, true)}</div> : <>
                <button className="icon-button" disabled={busy || !!note.problem} aria-pressed={note.pinned}
                  aria-label={note.pinned ? "Unpin" : "Pin"} title={note.pinned ? "Unpin" : "Pin"} onClick={() => act("pin", note)}><Icon name="pin" /></button>
                <button className="icon-button" disabled={busy || !!note.problem} aria-label={note.archived ? "Unarchive" : "Archive"}
                  title={note.archived ? "Unarchive" : "Archive"} onClick={() => act("archive", note)}><Icon name={note.archived ? "unarchive" : "archive"} /></button>
                <button className="icon-button notes-remove" disabled={busy || !note.version} aria-label="Move to trash"
                  title="Move to trash" onClick={() => remove(note)}><Icon name="delete" /></button>
                <button className="btn" disabled={busy || !!note.problem} onClick={() => edit(note)}><Icon name="edit" /> Edit</button>
              </>}
            </div>
            {note.problem && <div role="alert" className="notes-warning"><Icon name="warning" />
              <div>{note.unreadable ? <><strong>We couldn’t read this file.</strong>
                <p>Open it in a text editor. If the text looks right, save it as UTF-8.</p></> : <>
                <strong>We couldn’t read the details at the top of this file.</strong>
                <p>Your text is safe. Check the title, tags and date. Use true or false for pinned and archived.
                  Save the file to edit the note here again.</p></>}
                <button className="btn" onClick={() => revealFile(note.file.slice("notes/".length))
                  .catch(() => report("Couldn’t open the file. Check that it’s still in your Notes folder."))}>Open file</button>
              </div></div>}
            <h2>{note.title}</h2>
            {!!note.tags.length && <div className="notes-tags">
              {note.tags.map(t => <button className="notes-tag" key={t} aria-pressed={tag === t}
                onClick={() => { setTag(tag === t ? "" : t); showDetail(false); }}>{t}</button>)}
            </div>}
            {note.text.trim() ? <Markdown title={note.title} text={note.text} busy={busy}
              openLink={url => openLink(url).catch(() => report("Couldn’t open this web link."))}
              toggle={note.trash || note.problem ? undefined : text => check(note, text)} />
              : !note.unreadable && <p className="notes-no-text">No text in this note.</p>}
          </article>}
      </section>
    </div>
    <div className="notes-status" role={notice?.error ? "alert" : "status"}>
      {notice ? <>{notice.text}{notice.undo && <button className="btn" disabled={busy} onClick={notice.undo}>Undo</button>}</>
        : <><span>Ctrl+N New note</span><span>Ctrl+F Search notes</span></>}
    </div>
    {editing && <Edit Editor={Editor} run={run} tag={tag} quick={editing === "quick"} note={typeof editing === "string" ? undefined : editing}
      save={save} close={() => { edit(undefined); reload(n => n + 1); }} />}
    {deleting && <Editor title="Move to trash?" submit="Move to trash" danger
      close={() => { remove(undefined); reload(n => n + 1); }}
      save={async () => {
        try { await act("delete", deleting); }
        catch (error) {
          reload(n => n + 1);
          if (/note (changed|missing)/i.test(String(error))) {
            throw new Error("This note changed. Cancel to see the latest version before trying again.");
          }
          throw error;
        }
      }}>
      <p>You can restore “{deleting.title}” from Trash.</p>
    </Editor>}
  </section>;
}
