import { useState } from "react";
import type { Request } from "../index";
import type { ScreenProps } from "./index";

export default function NotesReview({ item, run, busy, change }: ScreenProps & { item: Request }) {
  const [expanded, setExpanded] = useState(false);
  const { id, summary, preview } = item;
  return <section className="card approval plan-review">
    <h3 className="caption">Needs your OK · Notes</h3>
    {preview && !expanded ? <>
      <p>{preview.title}</p>
      <p className="plugin-summary"><b>Before</b><br />{preview.before}</p>
      <p className="plugin-summary"><b>After</b><br />{preview.after}</p>
      {preview.shortened && preview.before === preview.after && <p>Open the full edit to see what changed.</p>}
    </> : <p className="plugin-summary">{summary || "This change has no preview. Cancel it and try again."}</p>}
    <div>
      {summary && <button className="btn primary" disabled={busy}
        onClick={() => change(() => run("approve", { id }), "Notes updated.")}>Approve</button>}
      <button className="btn" disabled={busy}
        onClick={() => change(() => run("cancel", { id }), "Cancelled. Nothing changed.")}>Cancel</button>
      {preview?.shortened && <button className="btn quiet" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? "Show less" : "Show full edit"}</button>}
    </div>
  </section>;
}
