import { useRef, useState, type ComponentType, type ReactNode } from "react";
import {
  closed, decimal, matchName, stages, type Change, type Client, type ClientDetail, type ClientRow, type DealRow, type Entry, type Interaction, type Stage,
} from "../engine/fields";
import { Icon, matches, title } from "./Lists";

export type EditorComponent = ComponentType<{
  title: string; submit: string; children: ReactNode; save(): Promise<void>; close(): void;
  disabled?: boolean; dirty?: boolean; danger?: boolean;
}>;

export type Form =
  | { kind: "client"; client?: ClientDetail }
  | { kind: "deal"; deal?: DealRow; client?: ClientRow; stage?: Stage }
  | { kind: "log"; client: Client; entry?: Interaction }
  | { kind: "done" | "follow"; row: DealRow | ClientRow }
  | { kind: "delete"; row: Entry }
  | { kind: "export" };

export type Save = (change: Change, message: string, undo?: (saved: Entry) => Change, pick?: (c: ClientRow) => void) => Promise<void>;
export const target = ({ id, version }: Pick<Entry, "id" | "version">) => ({ id, version });

function Day({ label, value, set }: { label: string; value: string; set: (day: string) => void }) {
  return <label>{label}<input type="date" min="1000-01-01" max="2999-12-31" value={value}
    onChange={e => set(e.target.value)} /></label>;
}

export function Edit({ Editor, form, clients, labels, save, close, busy, lastCurrency = "" }: {
  Editor: EditorComponent; form: Form; clients: ClientRow[]; labels: Map<string, string>;
  save: Save; close: () => void; busy: boolean; lastCurrency?: string;
}) {
  const client = form.kind === "client" ? form.client : undefined;
  const deal = form.kind === "deal" ? form.deal : undefined;
  const [addingClient, setAddingClient] = useState(false);
  const [remove, setRemove] = useState(form.kind === "delete" ? form.row : undefined);
  const removed = useRef(false);
  const [note, setNote] = useState(form.kind === "log" ? form.entry?.note ?? "" : "");
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [selected, select] = useState(form.kind === "deal" ? form.client : undefined);
  const [name, setName] = useState(client?.name ?? "");
  const [kind, setKind] = useState(client?.kind ?? "");
  const [email, setEmail] = useState(client?.email ?? "");
  const [phone, setPhone] = useState(client?.phone ?? "");
  const [notes, setNotes] = useState(client?.notes ?? "");
  const [subject, setSubject] = useState(deal?.title ?? "");
  const [value, setValue] = useState(deal ? decimal(deal) : "");
  const [currency, setCurrency] = useState(deal?.currency || lastCurrency);
  const [stage, setStage] = useState(form.kind === "deal" ? form.stage || "lead" : "lead");
  const [deliverBy, setDelivery] = useState(deal?.deliverBy ?? "");
  const [paymentDue, setPayment] = useState(deal?.paymentDue ?? "");
  const [followUp, setFollowUp] = useState(form.kind === "follow" ? form.row.followUp : client?.followUp ?? deal?.followUp ?? "");
  const base = { close, disabled: busy };
  const followDate = <Day label="Follow-up" value={followUp} set={setFollowUp} />;
  const trash = (row: Entry) => <button type="button" className="dl-delete" onClick={() => setRemove(row)}>
    <Icon name="trash" />Move to trash</button>;

  if (addingClient) return <Edit Editor={Editor} form={{ kind: "client" }} clients={clients} labels={labels}
    busy={busy} close={() => setAddingClient(false)}
    save={(input, message, undo) => save(input, message, undo, c => { select(c); setQuery(""); })} />;

  if (remove) {
    const isClient = "name" in remove;
    const label = isClient ? labels.get(remove.id) ?? remove.name : "title" in remove ? remove.title : remove.note;
    return <Editor key="delete" title="Move to trash?" submit="Move to trash" danger disabled={busy}
      close={() => removed.current || form.kind === "delete" ? close() : setRemove(undefined)}
      save={async () => {
        await save({ command: isClient ? "client-delete" : "delete", ...target(remove) },
          "Moved to trash.", row => ({ command: "restore", ...target(row) }));
        removed.current = true;
      }}>
      <strong className="dl-copy">{label}</strong>
      <p>{isClient ? "The timeline stays with this client. Move any active deals to the trash first." : "You can restore this from Trash."}</p>
    </Editor>;
  }
  if (form.kind === "export") return <Editor {...base} title="Export CSV files?" submit="Export"
    save={() => save({ command: "export" }, "")}>
    <p>Save a copy of your deals, clients and interactions in your Deals folder on this PC.</p>
    <strong>These files contain contact details and notes.</strong>
  </Editor>;

  if (form.kind === "client") {
    const dirty = name !== (client?.name ?? "") || kind !== (client?.kind ?? "") ||
      phone !== (client?.phone ?? "") || email !== (client?.email ?? "") || notes !== (client?.notes ?? "") ||
      followUp !== (client?.followUp ?? "");
    const fields = { name, kind, email, phone, notes, followUp };
    return <Editor {...base} disabled={busy || !!client && !dirty} title={client ? "Edit client" : "New client"} submit={client ? "Save changes" : "Add client"}
      dirty={dirty} save={() => client
        ? save({ command: "client-edit", ...target(client), ...fields }, "Client updated.", row => ({
          command: "client-edit", ...target(row), name: client.name, kind: client.kind,
          email: client.email, phone: client.phone, notes: client.notes, followUp: client.followUp,
        }))
        : save({ command: "client-add", ...fields }, "Client added.", row => ({ command: "client-delete", ...target(row) }))}>
      <div className="dl-fields client-fields">
        <label>Name<input value={name} onChange={e => setName(e.target.value)} required maxLength={200} data-error="Enter a client name." /></label>
        <label>Type<select value={kind} onChange={e => setKind(e.target.value as Client["kind"])}>
          <option value="">Unspecified</option><option value="person">Person</option><option value="company">Company</option>
        </select></label>
      </div>
      {!client && name && clients.some(c => matchName(c.name) === matchName(name.trim())) && <p className="dl-hint">This name is in use. Saving creates a separate client.</p>}
      <div className="dl-fields">
        <label>Email<input value={email} onChange={e => setEmail(e.target.value)} inputMode="email" maxLength={320} /></label>
        <label>Phone<input value={phone} onChange={e => setPhone(e.target.value)} type="tel" maxLength={80} /></label>
      </div>
      <label>Notes<textarea value={notes} onChange={e => setNotes(e.target.value)} rows={4} maxLength={5000} /></label>
      <Day label="Client follow-up (optional)" value={followUp} set={setFollowUp} />
      {client && (client.deals.length ? <div className="dl-blocked">
        <button type="button" className="dl-delete" disabled><Icon name="trash" />Move to trash</button>
        <span>Has {client.deals.length} {client.deals.length === 1 ? "deal" : "deals"}. Move {client.deals.length === 1 ? "it" : "them"} to trash first.</span>
      </div> : trash(client))}
    </Editor>;
  }

  if (form.kind === "log") {
    const entry = form.entry;
    return <Editor {...base} title={entry ? "Edit interaction" : "Log interaction"} submit={entry ? "Save changes" : "Add to timeline"}
      dirty={note !== (entry?.note ?? "")} disabled={busy || note === entry?.note}
      save={() => entry
        ? save({ command: "log-edit", ...target(entry), note }, "Interaction updated.",
            row => ({ command: "log-edit", ...target(row), note: entry.note }))
        : save({ command: "log", client: form.client.id, version: form.client.version, note },
            "Added to timeline.", row => ({ command: "delete", ...target(row) }))}>
      <b>{labels.get(form.client.id) ?? form.client.name}</b>
      <label>What happened?<textarea rows={5} required maxLength={5000} value={note} onChange={e => setNote(e.target.value)}
        placeholder="Call, message or meeting notes" data-error="Enter a note about this interaction." /></label>
    </Editor>;
  }

  if (form.kind === "done") {
    const d = form.row;
    return <Editor {...base} title="Complete follow-up" submit="Done" dirty={!!note || !!followUp}
      save={() => save({ command: "follow-up", ...target(d), day: followUp, note },
        followUp ? "Next follow-up saved." : "Follow-up completed.", row =>
          "interaction" in row && typeof row.interaction === "string"
            ? { command: "undo-follow-up", ...target(row), day: d.followUp, interaction: row.interaction }
            : { command: "follow-up", ...target(row), day: d.followUp })}>
      <p>{subjectLine(d, labels)}</p>
      <label>What happened? (optional)<textarea rows={3} maxLength={5000} value={note}
        placeholder="Add a note to the client’s timeline" onChange={e => setNote(e.target.value)} /></label>
      <Day label="Next follow-up (optional)" value={followUp} set={setFollowUp} />
    </Editor>;
  }

  if (form.kind === "follow") {
    const d = form.row;
    return <Editor {...base} title="Follow-up" submit={followUp || !d.followUp ? "Save date" : "Clear follow-up"}
      dirty={followUp !== d.followUp} disabled={busy || followUp === d.followUp}
      save={() => save({ command: "follow-up", ...target(d), day: followUp },
        followUp ? "Follow-up saved." : "Follow-up cleared.", row => ({ command: "follow-up", ...target(row), day: d.followUp }))}>
      <p>{subjectLine(d, labels)}</p>{followDate}
      {followUp && <button className="btn dl-clear" type="button" onClick={() => setFollowUp("")}>Clear date</button>}
    </Editor>;
  }

  if (form.kind !== "deal") return null;
  const options = query ? clients.filter(c => matches(c.name, query)) : clients;
  const shown = options.slice(0, showAll ? options.length : 60);
  if (selected && !shown.some(c => c.id === selected.id)) shown.unshift(selected);
  const priceOptional = deal ? deal.stage === "lead" || !deal.valueMinor : stage === "lead";
  const dirty = deal ? subject !== deal.title || value !== decimal(deal) || !!value && currency !== deal.currency ||
    deliverBy !== deal.deliverBy || paymentDue !== deal.paymentDue || followUp !== deal.followUp
    : !!(subject || value || currency !== lastCurrency || deliverBy || paymentDue || followUp || query || selected && selected !== form.client || stage !== (form.stage || "lead"));
  function saveDeal() {
    const fields = { title: subject, value, currency: value ? currency : "", deliverBy, paymentDue, followUp: closed(deal?.stage ?? stage) ? "" : followUp };
    if (deal) return save({ command: "edit", ...target(deal), ...fields }, "Deal updated.", row => ({
      command: "edit", ...target(row), title: deal.title, value: decimal(deal), currency: deal.currency,
      deliverBy: deal.deliverBy, paymentDue: deal.paymentDue, followUp: deal.followUp,
    }));
    if (!selected) throw new Error("Choose a client.");
    return save({ command: "add", ...fields, stage, client: selected.id, version: selected.version }, "Deal added.",
      row => ({ command: "delete", ...target(row) }));
  }
  return <Editor {...base} title={deal ? "Edit deal" : "New deal"} submit={deal ? "Save changes" : "Add deal"}
    dirty={dirty} disabled={busy || !!deal && !dirty} save={saveDeal}>
    <label>Deal name<input required value={subject} maxLength={200} data-error="Enter a deal name."
      onChange={e => setSubject(e.target.value)} placeholder="Q1 sponsorship" /></label>
    {deal ? <p>{labels.get(deal.client) ?? deal.clientName} · {title(deal.stage)}</p> : <>
      {clients.length > 60 && <div className="dl-find">
        <label>Find client<input type="search" value={query} placeholder="Search by name"
          onChange={e => { setQuery(e.target.value); setShowAll(false); select(undefined); }} /></label>
        {shown.length < options.length && <button className="btn" type="button" onClick={() => setShowAll(true)}>
          Show all {options.length}
        </button>}
      </div>}
      <div className="dl-fields client-fields">
        <label>Client<select required value={selected?.id ?? ""} data-error="Choose a client."
          onChange={e => select(clients.find(c => c.id === e.target.value))}>
          <option value="">{options.length ? "Choose a client" : "No matching clients"}</option>
          {shown.map(c => <option value={c.id} key={c.id}>{labels.get(c.id) ?? c.name}
            {c.hint ? " · " + c.hint : c.kind && " · " + title(c.kind)}</option>)}
        </select></label>
        <label>Stage<select value={stage} onChange={e => setStage(e.target.value as Stage)}>
          {stages.map(s => <option key={s} value={s}>{title(s)}</option>)}
        </select></label>
      </div>
      <div className="dl-pick">
        <button type="button" className="btn" onClick={() => setAddingClient(true)}>+ New client</button>
        {selected && clients.find(c => c.id === selected.id)?.hint}
      </div>
    </>}
    <div className="dl-fields client-fields">
      <label>Value{priceOptional && " (optional)"}<input required={!priceOptional} value={value} inputMode="decimal" placeholder={priceOptional ? "No price yet" : "1500.00"}
        data-error="Enter an amount like 1500.00" onChange={e => setValue(e.target.value)} /></label>
      <label>Currency<input required={!!value} value={currency} maxLength={3} placeholder="USD" autoComplete="off"
        data-error="Enter a currency code." onChange={e => setCurrency(e.target.value.toUpperCase())} /></label>
    </div>
    <div className="dl-fields dates">
      <Day label="Deliver by" value={deliverBy} set={setDelivery} />
      <Day label="Payment due" value={paymentDue} set={setPayment} />
      {!closed(deal?.stage ?? stage) && followDate}
    </div>
    {deal && trash(deal)}
  </Editor>;
}

function subjectLine(row: DealRow | ClientRow, labels: Map<string, string>) {
  return "name" in row ? labels.get(row.id) ?? row.name : row.title + " · " + (labels.get(row.client) ?? row.clientName);
}
