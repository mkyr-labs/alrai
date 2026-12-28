import { useEffect, useState } from "react"
import { localDay } from "@alrai/kit/day"
import type { Entry, Exported, Group, Imported, Period, Total } from "../index"
import { Edit, editable } from "./Edit"
import { Import } from "./Import"
import { Dates, Ledger, Totals } from "./Views"
import { Mark, message, type ScreenProps } from "./shared"
import "./money.css"

const tabs = ["Ledger", "Totals", "Import CSV"] as const
type Tab = typeof tabs[number]
type Args = Record<string, unknown>
const target = (item: Entry) => ({ id: item.id, version: item.version })

export default function Money({ run, refresh, setNotice, busy, change, Editor, at }: ScreenProps) {
  const today = localDay(at)
  const [tab, select] = useState<Tab>("Ledger")
  const [period, setPeriod] = useState<Period>({})
  const [trash, setTrash] = useState(false)
  const [group, setGroup] = useState<Group>()
  const [entries, setEntries] = useState<Entry[]>([])
  const [totals, setTotals] = useState<Total[]>([])
  const [edit, setEdit] = useState<Entry | "new">()
  const [exporting, setExporting] = useState<Period>()
  const [file, setFile] = useState<Exported>()
  const [error, fail] = useState("")
  const [loading, setLoading] = useState(true)
  const [revision, update] = useState(0)
  const [ledgerKey, resetFilters] = useState(0)
  const reload = () => update(n => n + 1)

  useEffect(() => {
    if (busy || tab === "Import CSV") return
    let current = true
    fail("")
    const ledger = tab === "Ledger"
    const args = ledger ? { ...period, trash } : group ? { ...period, by: group } : period
    run(ledger ? "list" : "totals", args).then(data => {
      if (!current) return
      if (ledger) setEntries((data as Entry[]).reverse())
      else setTotals(data as Total[])
    }).catch(e => {
      if (!current) return
      fail(message(e))
      setEntries([])
      setTotals([])
    }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [run, at, tab, period, trash, group, revision, busy])

  function navigate(next: Tab) {
    if (next !== tab) {
      select(next)
      setTrash(false)
      fail("")
      setLoading(next !== "Import CSV")
    }
  }
  function showLedger() {
    navigate("Ledger")
    resetFilters(n => n + 1)
    setPeriod({})
    setTrash(false)
    reload()
  }
  function undo(command: string, args: Args) {
    return async () => {
      if (await change(() => run(command, args), "Change undone.")) reload()
    }
  }
  async function save(command: "add" | "edit" | "delete", args: Args) {
    const saved = await run(command, args).catch(error => {
      // Another client may have edited the entry while this dialog was open.
      reload()
      throw error
    }) as Entry
    await refresh()
    setEdit(undefined)
    if (command === "add") {
      showLedger()
      setNotice("Entry added.", undo("delete", target(saved)))
    } else if (command === "edit" && edit && edit !== "new") {
      reload()
      setNotice("Changes saved.", undo("edit", { ...target(saved), ...editable(edit) }))
    } else {
      reload()
      setNotice("Moved to trash.", undo("restore", target(saved)))
    }
  }
  async function restore(item: Entry) {
    let saved: Entry
    if (await change(async () => { saved = await run("restore", target(item)) as Entry })) {
      reload()
      setNotice("Entry restored.", undo("delete", target(saved!)))
    }
  }
  function imported({ imported, ids }: Imported) {
    showLedger()
    setNotice(imported === 1 ? "1 entry imported." : imported + " entries imported.",
      ids?.length ? undo("undoImport", { ids }) : undefined)
  }
  const dates = <Dates period={period} today={today} select={setPeriod} />
  const currencies = new Set(entries.map(row => row.currency))
  return <section className={"card money" + (trash ? " money-trash" : "")}>
    <header>
      <h1>Money</h1>
      <div className="tabs">{tabs.map(name =>
        <button key={name} disabled={busy} aria-pressed={tab === name} onClick={() => navigate(name)}>{name}</button>)}</div>
      {tab !== "Import CSV" && <div className="money-actions">
        <button disabled={busy} className="btn" onClick={() => setExporting(period)}><Mark name="download" />Export CSV</button>
        <button disabled={busy} className="btn primary" onClick={() => setEdit("new")}>+ New entry</button>
      </div>}
    </header>
    {file && <div className="money-info"><span>Saved {file.exported} {file.exported === 1 ? "entry" : "entries"} to {file.path}</span>
      <button className="btn" onClick={() => setFile(undefined)}>Dismiss</button></div>}
    {error && <div className="money-warning" role="alert">{error}
      <button className="btn" onClick={reload}>Try again</button></div>}
    {loading ? <div className="empty" role="status">Opening {tab.toLowerCase()}…</div>
      : tab === "Ledger" ? <Ledger key={ledgerKey} rows={entries} dates={dates} period={period} trash={trash} busy={busy}
        toggleTrash={() => { setTrash(!trash); setLoading(true) }} open={setEdit} restore={restore} reset={showLedger} />
      : tab === "Totals" ? <Totals rows={totals} group={group} select={setGroup} dates={dates} />
      : <Import run={run} change={change} busy={busy} finish={imported} />}
    {edit && <Edit item={edit === "new" ? undefined : edit} currency={currencies.size === 1 ? entries[0].currency : ""}
      day={today} rows={entries} save={save} close={() => setEdit(undefined)} Editor={Editor} busy={busy} />}
    {exporting && <Editor title="Export CSV" submit="Export CSV" disabled={busy} close={() => setExporting(undefined)}
      save={async () => {
        const saved = await run("export", exporting) as Exported
        setFile(saved)
        await refresh()
        setNotice("CSV saved.")
      }}>
      <p>Save every entry for this period in the Money folder, including notes and planned payments.
        Other filters won’t apply. Trash stays out.</p>
      <div className="money-toolbar"><Dates period={exporting} today={today} select={setExporting} /></div>
    </Editor>}
  </section>
}
