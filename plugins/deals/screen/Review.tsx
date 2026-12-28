import type { Request } from "../engine/fields";
import type { ScreenProps } from "./index";

type Props = Pick<ScreenProps, "run" | "change" | "busy" | "setNotice"> & { item: Request };

export default function Review({ item, run, change, busy, setNotice }: Props) {
  async function approve() {
    const deal = item.change.command === "add";
    let message = "Deals & clients updated.";
    if (item.restoreClient) message = deal ? "Client restored and deal added." : "Client restored.";
    else if (item.change.command === "client-edit") message = "Client updated.";
    else if (item.newClient && deal) message = "Client and deal added.";
    const saved = await change(async () => {
      const result = await run("approve", { id: item.id });
      if (item.change.command === "export") message = (result as { message: string }).message;
    });
    if (saved) setNotice(message);
  }
  return <section className="card approval plan-review">
    <h3 className="caption">Needs your OK · Deals &amp; clients</h3>
    <p className="plugin-summary">{item.summary || "This change has no preview. Cancel it and try again."}</p>
    {item.stale && <p>Out of date: {item.stale} Cancel it, or ask again in chat if you still need it.</p>}
    <div>
      {!item.stale && <button className="btn primary" disabled={busy || !item.summary} onClick={approve}>Approve</button>}
      <button className="btn" disabled={busy}
        onClick={() => change(() => run("cancel", { id: item.id }), "Cancelled. Nothing changed.")}>Cancel</button>
    </div>
  </section>;
}
