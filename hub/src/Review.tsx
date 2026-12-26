import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Proposal } from "../shared";
import { errorText, type Hub } from "./model";

export function Editor({ title, children, submit, close, save, danger, disabled }: {
  title: string; children: ReactNode; submit: string; close: () => void;
  save: () => Promise<void>; danger?: boolean; disabled?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("input,textarea")?.focus();
    return () => dialog.close();
  }, []);
  return <dialog className="card editor" ref={ref} aria-label={title}
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <form onSubmit={async event => {
      event.preventDefault();
      if (busy || disabled) return;
      setBusy(true);
      try { await save(); close(); }
      catch (e) { setError(errorText(e)); setBusy(false); }
    }}>
      <h2>{title}</h2>
      {children}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button>
        <button className={danger ? "btn danger" : "btn primary"} disabled={disabled || busy}>
          {busy ? "Saving…" : submit}
        </button>
      </footer>
    </form>
  </dialog>;
}

export function Review({ item, hub, detail = false }: { item: Proposal; hub: Hub; detail?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [line, setLine] = useState(item.afterText);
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
    {(detail || manual) && <p className="note">{item.reason}</p>}
    <div>
      {manual ? exists && <button className="btn primary" onClick={() => hub.open(item.about)}>Review page</button>
        : <>
          <button className="btn primary" disabled={hub.busy}
            onClick={() => hub.change(() => window.alrai.accept(item.id), "Saved to " + title)}>
            {item.action === "remove" ? "Remove" : item.action === "add" ? "Add" : "Accept"}
          </button>
          {item.action !== "remove" && <button className="btn" disabled={hub.busy} onClick={() => setEditing(true)}>Edit</button>}
        </>}
      <button className="btn quiet" disabled={hub.busy}
        onClick={() => hub.change(() => window.alrai.dismiss(item.id), "Suggestion dismissed")}>Dismiss</button>
    </div>
    {editing && <Editor title={verb + " " + title} submit="Save to Map" close={() => setEditing(false)}
      disabled={!line.trim()} save={async () => { await window.alrai.accept(item.id, line); await hub.refresh(); }}>
      {item.beforeText && <s>{item.beforeText}</s>}
      <input aria-label="Edited suggestion" value={line} onChange={event => setLine(event.target.value)} />
    </Editor>}
  </section>;
}
