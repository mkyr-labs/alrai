import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Proposal } from "../shared";
import { errorText, type Hub } from "./model";

// Refocusing can jump to the caret when the member has scrolled away to read.
function rememberPosition(dialog: HTMLDialogElement, field: HTMLElement | null) {
  const top = dialog.scrollTop;
  const text = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field : null;
  const start = text?.selectionStart, end = text?.selectionEnd, direction = text?.selectionDirection;
  const scroll = { top: field?.scrollTop, left: field?.scrollLeft };
  return () => {
    if (text && start != null && end != null) text.setSelectionRange(start, end, direction ?? undefined);
    field?.scrollTo(scroll);
    dialog.scrollTop = top;
  };
}

export function Editor({ title, children, submit, close, save, danger, disabled, dirty }: {
  title: string; children: ReactNode; submit: string; close: () => void;
  save: () => Promise<void>; danger?: boolean; disabled?: boolean; dirty?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const lastField = useRef<HTMLElement | null>(null);
  const restorePosition = useRef<(() => void) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [discard, setDiscard] = useState(false);
  function rememberField() {
    const field = document.activeElement;
    if (field instanceof HTMLElement && field.matches("input,textarea,select")) lastField.current = field;
  }
  function cancel() {
    if (busy) return;
    if (!dirty) return close();
    if (!discard) {
      rememberField();
      restorePosition.current = rememberPosition(ref.current!, lastField.current);
    }
    setDiscard(!discard);
  }
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    if (discard) return;
    const field = lastField.current?.isConnected ? lastField.current : ref.current?.querySelector<HTMLElement>("input,textarea");
    field?.focus({ preventScroll: !!restorePosition.current });
    restorePosition.current?.();
    restorePosition.current = null;
  }, [discard]);
  return <dialog className="card editor" ref={ref} aria-label={title}
    onKeyDown={e => {
      // Chromium can send a non-cancelable dialog cancel event on repeated Escape.
      // Handle the key first so a dirty editor never closes behind React's back.
      if (e.key !== "Escape" || e.nativeEvent.isComposing || e.defaultPrevented) return;
      e.preventDefault();
      if (!e.repeat) cancel();
    }}
    onCancel={e => { e.preventDefault(); cancel(); }}>
    {discard && <div className="discard">
      <h2>Discard your changes?</h2>
      <p>Your edits haven’t been saved.</p>
      <footer>
        <button className="btn primary" autoFocus onClick={cancel}>Keep editing</button>
        <button className="btn danger" onClick={close}>Discard</button>
      </footer>
    </div>}
    <form hidden={discard} onFocus={rememberField} onChange={() => setError("")} onClick={event => {
      if ((event.target as HTMLElement).closest("button[type=button]")) setError("");
    }} onInvalid={event => {
      event.preventDefault();
      const field = event.target as HTMLInputElement;
      if (field !== field.form?.querySelector(":invalid")) return;
      setError(field.dataset.error || field.validationMessage);
      field.focus();
    }} onSubmit={async event => {
      event.preventDefault();
      if (busy || disabled) return;
      setBusy(true);
      try { await save(); close(); }
      catch (e) { setError(errorText(e)); setBusy(false); }
    }}>
      <h2>{title}</h2>
      {children}
      <footer>
        {error && <p role="alert">{error}</p>}
        <button type="button" className="btn" disabled={busy} onPointerDown={rememberField} onClick={cancel}>Cancel</button>
        <button className={danger ? "btn danger" : "btn primary"} disabled={disabled || busy}>
          {busy ? "Saving…" : submit}
        </button>
      </footer>
    </form>
  </dialog>;
}

export function Review({ item, hub, detail = false, editPage }: {
  item: Proposal; hub: Hub; detail?: boolean; editPage?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [line, setLine] = useState(item.afterText);
  const uncertain = item.status === "unclear";
  const manual = item.action !== "add" && !item.beforeText;
  const exists = hub.data.pages.some(p => p.address === item.about);
  const verb = { add: "Add to", change: "Change in", remove: "Remove from" }[item.action];
  const title = hub.title(item.about);
  return <section className="card approval" aria-label="Needs your OK">
    <button className="source" onClick={() => hub.open(item.source)} disabled={hub.busy}>
      Memory suggestion · View chat
    </button>
    <p>{verb} {exists ? <button className="pageLink" onClick={() => hub.open(item.about)}>{title}</button> : <b>{title}</b>}<br />
      {item.beforeText && <s>{item.beforeText}</s>}
      {item.action === "change" && item.beforeText && " → "}
      {item.afterText}
    </p>
    {(detail || manual || uncertain || (item.action === "add" && !!item.correction)) && <p className="note">{item.reason}</p>}
    <div>
      {manual ? exists && <button className="btn primary" onClick={editPage ?? (() => hub.open(item.about))}>
        {editPage ? "Edit page" : "Review page"}</button>
        : <>
          <button className="btn primary" disabled={hub.busy}
            onClick={() => hub.change(() => window.alrai.accept(item.id), "Saved to " + title)}>
            {uncertain ? "Add as new" : item.action === "remove" ? "Remove" : item.action === "add" ? "Add" : "Accept"}
          </button>
          {item.action !== "remove" && <button className="btn" disabled={hub.busy} onClick={() => setEditing(true)}>Edit</button>}
        </>}
      <button className="btn quiet" disabled={hub.busy}
        onClick={() => hub.change(() => window.alrai.dismiss(item.id), "Suggestion dismissed")}>{uncertain ? "Same payment" : "Dismiss"}</button>
    </div>
    {editing && <Editor title={verb + " " + title} submit="Save to Map" close={() => setEditing(false)}
      dirty={line !== item.afterText} disabled={!line.trim()} save={async () => {
        await window.alrai.accept(item.id, line);
        await hub.refresh();
        hub.setNotice("Saved to " + title);
      }}>
      {item.beforeText && <s>{item.beforeText}</s>}
      <input aria-label="Edited suggestion" value={line} onChange={event => setLine(event.target.value)} />
    </Editor>}
  </section>;
}

export function AddAll({ hub }: { hub: Hub }) {
  const additions = hub.data.suggestions.filter(s => s.action === "add" && s.status !== "unclear");
  const [ids, setIds] = useState<string[]>([]);
  if (additions.length < 2 && !ids.length) return null;
  return <>
    <button className="btn primary" disabled={hub.busy} onClick={() => setIds(additions.map(s => s.id))}>
      Add all ({additions.length})
    </button>
    {ids.length > 0 && <Editor title={"Add " + ids.length + " suggestions to your Map?"}
      submit={"Add " + ids.length + " suggestions"} close={() => setIds([])} save={async () => {
        let added = 0;
        try {
          for (const id of ids) {
            await window.alrai.accept(id);
            added++;
          }
          hub.setNotice("Added " + added + " suggestions to your Map");
        } catch (e) {
          setIds([]);
          hub.setError("Added " + added + " of " + ids.length + ". " + errorText(e));
        } finally { await hub.refresh(); }
      }}>
      <p>This adds new notes only. You’ll still review changes and removals one at a time.</p>
    </Editor>}
  </>;
}
