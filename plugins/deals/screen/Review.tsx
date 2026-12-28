import type { Request } from "../engine/fields";
import type { ScreenProps } from "./index";

export default function Review({ item, run, change, busy, setNotice }: ScreenProps & { item: Request }) {
  async function approve() {
    let message = "Deals & clients updated.";
    const saved = await change(async () => {
      const result = await run("approve", { id: item.id });
      if (item.change.command === "export") message = (result as { message: string }).message;
    });
    if (saved) setNotice(message);
  }
  return <section className="card approval plan-review">
    <h3 className="caption">Needs your OK · Deals &amp; clients</h3>
    <p className="plugin-summary">{item.summary || "This change has no preview. Cancel it and try again."}</p>
    <div>
      <button className="btn primary" disabled={busy || !item.summary} onClick={approve}>Approve</button>
      <button className="btn" disabled={busy}
        onClick={() => change(() => run("cancel", { id: item.id }), "Cancelled. Nothing changed.")}>Cancel</button>
    </div>
  </section>;
}
