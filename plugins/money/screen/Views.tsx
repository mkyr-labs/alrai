import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import type { Entry, Group, Period, Total } from "../index"
import { Amount, dayLabel, kindName, Mark, number, openFromButton, Rows } from "./shared"

export function Dates({ period, today, select }: { period: Period, today: string, select(value: Period): void }) {
  const [draft, setDraft] = useState(period)
  useEffect(() => setDraft(period), [period])
  function choose(next: Period) {
    setDraft(next)
    if (next.year !== undefined && !/^[1-9]\d{3}$/.test(next.year)) return
    if (next.from !== undefined && (!/^[1-9]\d{3}-/.test(next.from) || !/^[1-9]\d{3}-/.test(next.to ?? ""))) return
    select(next)
  }
  const mode = period.month !== undefined ? "month" : period.year !== undefined ? "year" :
    period.soFar ? "soFar" : period.from !== undefined ? "range" : "all"
  const first = today.slice(0, 7)
  return <>
    <select aria-label="Period" value={mode} onChange={e => {
      const mode = e.target.value
      choose(mode === "month" ? { month: first } : mode === "year" ? { year: today.slice(0, 4) } :
        mode === "soFar" ? { soFar: true } : mode === "range" ? { from: first + "-01", to: today } : {})
    }}>
      <option value="all">All dates</option><option value="soFar">This month so far</option>
      <option value="month">Month</option><option value="year">Year</option><option value="range">Date range</option>
    </select>
    {mode === "month" && <input type="month" aria-label="Month" min="1000-01" max="9999-12" value={period.month}
      onChange={e => e.target.validity.valid && e.target.value && choose({ month: e.target.value })} />}
    {mode === "year" && <input type="number" aria-label="Year" required min="1000" max="9999" value={draft.year}
      onBlur={() => setDraft(period)} onChange={e => choose({ year: e.target.value })} />}
    {mode === "range" && <>
      <input type="date" aria-label="From" required min="1000-01-01" max="9999-12-31" value={draft.from}
        onBlur={() => setDraft(period)} onChange={e => choose({ ...draft, from: e.target.value })} />
      <span>to</span>
      <input type="date" aria-label="Through" required min="1000-01-01" max="9999-12-31" value={draft.to}
        onBlur={() => setDraft(period)} onChange={e => choose({ ...draft, to: e.target.value })} />
    </>}
  </>
}

const rangeError = <p role="alert" className="money-warning">The first day must be on or before the last day.</p>

export function Ledger({ rows, dates, trash, toggleTrash, open, restore, purge, busy, reset, period, add, upload, first, reversed }: {
  rows: Entry[], dates: ReactNode, trash: boolean, toggleTrash(): void, busy: boolean,
  add(): void, upload(): void, first: boolean, reversed: boolean,
  open(item: Entry): void, restore(item: Entry): void, purge(item: Entry): void, reset(): void, period: Period
}) {
  const toolbar = useRef<HTMLDivElement>(null)
  const [compact, setCompact] = useState(false)
  useLayoutEffect(() => {
    if (!trash) return
    const container = toolbar.current!.closest(".money")!
    const observer = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width <= 480))
    observer.observe(container)
    return () => observer.disconnect()
  }, [trash])
  const [query, search] = useState("")
  const [filters, expand] = useState(false)
  const [kind, pickKind] = useState("")
  const [status, pickStatus] = useState("")
  const [currency, pickCurrency] = useState("")
  const currencies = useMemo(() => [...new Set(rows.map(r => r.currency))].sort(), [rows])
  const text = query.trim().toLowerCase()
  const active = [kind, status, currency].filter(Boolean).length
  const items = useMemo(() => rows.filter(row => (!kind || row.kind === kind) && (!status || row.status === status) &&
    (!currency || currency === row.currency) && (!text ||
      [row.party, kindName(row), row.category, row.note, row.amount, number(row.amount), row.currency]
        .join(" ").toLowerCase().includes(text))), [rows, kind, status, currency, text])
  function clear() { search(""); pickKind(""); pickStatus(""); pickCurrency("") }
  const limited = text || active || (!trash && !first && Object.keys(period).length > 0)
  return <>
    <div ref={toolbar} className="money-toolbar">
      {trash ? <strong>All dates</strong> : dates}
      <label className="money-search"><Mark name="search" /><input type="search" aria-label="Search entries"
        placeholder="Search" value={query} onChange={e => search(e.target.value)} /></label>
      <button className="btn" aria-expanded={filters} onClick={() => expand(!filters)}>
        <Mark name="filters" />Filters{active ? " · " + active : ""}</button>
      <button className="btn" aria-pressed={trash} onClick={toggleTrash}>
        <Mark name="trash" />{trash ? "Exit trash" : "Trash"}</button>
    </div>
    {filters && <div className="money-toolbar money-filters">
      <select aria-label="Type" value={kind} onChange={e => pickKind(e.target.value)}>
        <option value="">All types</option><option value="income">Income</option><option value="spending">Spending</option>
        <option value="refund">Refunds</option><option value="transfer">Transfers</option>
      </select>
      <select aria-label="Status" value={status} onChange={e => pickStatus(e.target.value)}>
        <option value="">Any status</option><option value="done">Done</option><option value="planned">Planned</option>
      </select>
      <select aria-label="Currency" value={currency} onChange={e => pickCurrency(e.target.value)}>
        <option value="">All currencies</option>
        {[...new Set([...currencies, currency])].filter(Boolean).map(c => <option key={c}>{c}</option>)}
      </select>
      <button className="btn" onClick={clear} disabled={!text && !active}>Clear filters</button>
    </div>}
    {trash && <p className="money-info">Trash · These entries are excluded from totals and exports.</p>}
    {reversed ? rangeError : !items.length ? <div className="empty">
      <Mark name={trash ? "trash" : "ledger"} />
      <strong tabIndex={-1} data-trash-empty={trash || undefined}>{text || active ? "No matching entries" : trash ? "Trash is empty" : limited ? "No entries for this period" : "No entries yet"}</strong>
      {first && !text && !active && <p>Add your first payment or import a bank file.</p>}
      {!trash && !text && !active && <div className="money-start">
        <button className="btn primary" disabled={busy} onClick={openFromButton(add)}>+ New entry</button>
        <button className="btn" disabled={busy} onClick={upload}><Mark name="upload" />Import CSV</button>
      </div>}
      {limited && <button className="btn" onClick={() => { clear(); if (!trash) reset() }}>
        {trash ? "Clear filters" : "Show all dates and entries"}</button>}
    </div> : <>
      <div className="money-grid money-head"><span>Date</span><span>Details</span><span>Category</span>
        <span>Amount</span><span /></div>
      <Rows key={[query, kind, currency, status, JSON.stringify(period)].join("/")} items={items} height={trash ? compact ? 128 : 80 : 64} label="Entries"
        render={item => {
          const title = [item.party, item.category, item.note].filter(Boolean).join(" · ")
          const details = <>
            <time dateTime={item.day}>{dayLabel(item.day)}</time>
            <span className="money-detail">
              <i className={"money-symbol " + item.kind}><Mark name={item.kind === "refund" || item.kind === "transfer" ? item.kind : item.direction} /></i>
              <span className="money-name">
                <small className="money-mobile-date">{dayLabel(item.day)}</small>
                <b>{item.party || item.note || item.category || kindName(item)}</b>
                <small>{item.status === "planned" && <em>Planned · </em>}{kindName(item)}
                  {item.category && <span className="money-compact"> · {item.category}</span>}{item.note && item.party && " · " + item.note}</small>
              </span>
            </span>
            <span className="money-category">{item.category || "—"}</span>
            <Amount item={item} />
          </>
          return trash ? <div className="money-grid money-row" title={title}>
            {details}
            <span className="money-actions">
              <button className="btn" disabled={busy} onClick={() => restore(item)}>Restore</button>
              <button className="btn" data-purge={item.id} disabled={busy} onClick={openFromButton(() => purge(item))}>Delete forever</button>
            </span>
          </div> : <button className="money-grid money-row" disabled={busy} onClick={openFromButton(() => open(item))}
            title={title ? title + " · Edit entry" : "Edit entry"}>
            {details}<span className="money-open">›</span>
          </button>
        }} />
      <div className="money-count">{items.length}{items.length !== rows.length && " of " + rows.length} {rows.length === 1 ? "entry" : "entries"}
        <span>Newest first</span></div>
    </>}
  </>
}

export function Totals({ rows, group, select, dates, reversed }: {
  rows: Total[], group?: Group, select(group?: Group): void, dates: ReactNode, reversed: boolean
}) {
  const sorted = useMemo(() => {
    if (group !== "category") return rows
    const magnitude = (value: bigint) => value < 0n ? -value : value
    const size = (row: Total) => magnitude(BigInt(row.incomeMinor)) + magnitude(BigInt(row.spendingMinor))
    return [...rows].sort((a, b) => a.currency.localeCompare(b.currency) || (size(a) === size(b) ? 0 : size(a) > size(b) ? -1 : 1))
  }, [rows, group])
  return <>
    <div className="money-toolbar">{dates}
      <div className="tabs" aria-label="Group totals">
        {([undefined, "category", "party"] as const).map(by =>
          <button key={by ?? "all"} aria-pressed={group === by} onClick={() => select(by)}>
            {by === "category" ? "Category" : by === "party" ? "Paid to / from" : "Overview"}
          </button>)}
      </div>
    </div>
    {reversed ? rangeError : !rows.length ? <div className="empty"><Mark name="totals" /><strong>No completed payments for this period</strong>
      Planned entries and transfers stay out of totals.
    </div> : <>
      <div className="money-total-grid money-head">
        <span>{group === "category" ? "Category" : group === "party" ? "Paid to / from" : "Currency"}</span>
        <span>Income</span><span>Spending</span><span>Left over</span>
      </div>
      <Rows key={group ?? "all"} label="Totals by currency" items={sorted} height={group ? 60 : 78} render={row =>
        <div className={"money-total-grid money-row" + (group ? "" : " money-summary")}>
          <span className="money-name"><b title={group && row[group]}>{group ? row[group] ||
            (group === "party" ? "No name" : "No category") : row.currency}</b>{group && <small>{row.currency}</small>}</span>
          <span title={number(row.income) + " " + row.currency}>{number(row.income)}</span>
          <span title={number(row.spending) + " " + row.currency}>{number(row.spending)}</span>
          <b title={number(row.net) + " " + row.currency}>{number(row.net)}</b>
        </div>} />
      <div className="money-count">Completed entries only. Refunds reduce income or spending. Transfers are excluded.</div>
    </>}
  </>
}
