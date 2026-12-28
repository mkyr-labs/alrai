import { useState } from "react"
import type { Entry, Fields, Suggestions } from "../index"
import { currencyCodes } from "../engine/currencies"
import { Amount, dayLabel, kindName, Mark, type ScreenProps } from "./shared"

const kinds = [
  ["Income", "in", "income"], ["Spending", "out", "spending"],
  ["Refund received", "in", "refund"], ["Refund paid", "out", "refund"],
  ["Transfer in", "in", "transfer"], ["Transfer out", "out", "transfer"],
] as const

export function editable({ day, direction, kind, status, amount, currency, category, party, note }: Entry) {
  return { day, direction, kind, status, amount, currency, category, party, note }
}

export function Currencies() {
  return <datalist id="money-codes">{currencyCodes.map(code => <option key={code} value={code} />)}</datalist>
}

export function Edit({ item, day, defaults, rows, close, save, Editor, busy }: {
  item?: Entry, day: string, defaults: Suggestions, rows: Entry[], close(): void,
  save(command: "add" | "edit" | "delete", args: Record<string, unknown>): Promise<void>,
  Editor: ScreenProps["Editor"], busy: boolean
}) {
  type Draft = Omit<Fields, "amountMinor">
  const [draft, setDraft] = useState<Draft>(() => item ? editable(item) : {
    day, currency: defaults?.currency ?? "", direction: defaults?.direction ?? "in", kind: defaults?.kind ?? "income",
    status: "done", amount: "", party: "", category: "", note: "",
  })
  const [customCategory, setCustomCategory] = useState(!!item)
  const [dirty, setDirty] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const patch = (change: Partial<Draft>) => { setDirty(true); setDraft({ ...draft, ...change }) }
  const target = item && { id: item.id, version: item.version }
  function suggestions(field: "party" | "category") {
    const options = !item && defaults ? field === "party" ? defaults.payees.map(([name]) => name) : defaults.categories
      : [...new Set(rows.map(row => row[field]).filter(Boolean))]
    return <datalist id={"money-" + field}>
      {options.slice(0, 100).map(text => <option key={text} value={text} />)}
    </datalist>
  }
  if (deleting && target) return <Editor key="delete" title="Move entry to trash?" submit="Move to trash"
    close={() => setDeleting(false)} save={() => save("delete", target)} disabled={busy} danger>
    <p>{item!.party || kindName(item!)} · {dayLabel(item!.day)} · <Amount item={item!} /></p>
    <p>You can restore this entry from the trash.</p>
  </Editor>

  return <Editor title={item ? "Edit entry" : "New entry"} submit={item ? "Save changes" : "Add entry"}
    save={() => save(item ? "edit" : "add", { ...target, ...draft })} close={close} disabled={busy} dirty={dirty}>
    <div className="money-fields">
      <label>Amount<input required inputMode="decimal" placeholder="0.00" value={draft.amount} pattern="(?!\s*(?:-|−)).*"
        data-error={draft.amount ? "Leave out the minus and choose Spending under Type." : "Enter a positive amount."}
        onChange={e => patch({ amount: e.target.value })} /></label>
      <label>Currency<input required list="money-codes" autoComplete="off" placeholder="e.g. EUR" maxLength={3}
        pattern="[A-Z]{3}" data-error="Choose a currency, like EUR."
        value={draft.currency} onChange={e => patch({ currency: e.target.value.toUpperCase() })} /></label>
      <Currencies />
      <label>Type<select value={kindName(draft)} onChange={e => {
        const [, direction, kind] = kinds.find(([name]) => name === e.target.value)!
        patch({ direction, kind })
      }}>{kinds.map(([name]) => <option key={name}>{name}</option>)}</select></label>
      <label>Date<input type="date" min="1000-01-01" max="9999-12-31" required
        value={draft.day} onChange={e => patch({ day: e.target.value })} /></label>
      <label>Paid to / from<input placeholder="Person or business" list="money-party" autoComplete="off"
        value={draft.party} onChange={e => {
          const party = e.target.value
          const match = defaults?.payees.find(([name]) => name.toLowerCase() === party.trim().toLowerCase())
          patch(customCategory ? { party } : { party, category: match?.[1] ?? "" })
        }} /></label>
      <label>Category{!customCategory && draft.category ? " · Suggested" : ""}
        <input placeholder="e.g. Software" list="money-category" autoComplete="off" value={draft.category}
          onChange={e => { setCustomCategory(true); patch({ category: e.target.value }) }} /></label>
      {suggestions("party")}{suggestions("category")}
    </div>
    <label>Note<textarea rows={2} placeholder="Optional details" value={draft.note}
      onChange={e => patch({ note: e.target.value })} /></label>
    <div className="money-edit-state">
      <div className="tabs" aria-label="Status">{(["done", "planned"] as const).map(status =>
        <button type="button" key={status} aria-pressed={draft.status === status} onClick={() => patch({ status })}>
          {status === "done" ? "Done" : "Planned"}
        </button>)}</div>
      {item && <button type="button" className="btn money-remove" onClick={() => setDeleting(true)}><Mark name="trash" />Delete</button>}
    </div>
    {draft.status === "planned" ? <p className="money-hint">Planned entries count only when marked done.</p>
      : draft.kind === "transfer" ? <p className="money-hint">Transfers between your own accounts have no effect on totals.</p>
      : draft.kind === "refund" && <p className="money-hint">This refund lowers {draft.direction === "in" ? "spending" : "income"} on the refund date.</p>}
  </Editor>
}
