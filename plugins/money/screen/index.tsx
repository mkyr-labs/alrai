import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { localDay } from "@alrai/kit/day"
import type { Entry, Exported, Group, Imported, Period, Suggestions, Total } from "../index"
import { Edit, editable } from "./Edit"
import { Import } from "./Import"
import { Dates, Ledger, Totals } from "./Views"
import { dayLabel, kindName, Mark, message, number, openFromButton, type ScreenProps } from "./shared"
import "./money.css"

const tabs = ["Entries", "Totals", "Import CSV"] as const
type Tab = typeof tabs[number]
type Args = Record<string, unknown>
const target = (item: Entry) => ({ id: item.id, version: item.version })
const periodKey = "alrai-money-period"

function initialPeriod(today: string): Period {
  const saved = localStorage.getItem(periodKey)
  if (saved === "all") return {}
  if (saved === "soFar") return { soFar: true }
  if (saved && /^\d{4}$/.test(saved)) return { year: saved }
  if (saved && /^\d{4}-\d{2}$/.test(saved)) return { month: saved }
  if (saved && /^\d{4}-\d\d-\d\d,\d{4}-\d\d-\d\d$/.test(saved)) {
    const [from, to] = saved.split(",")
    return { from, to }
  }
  return { month: today.slice(0, 7) }
}

export default function Money({ run, refresh, refreshCount, setNotice, busy, change, Editor, at, reveal, setView, confirmPurge, focusAfterTrash }: ScreenProps) {
  const today = localDay(at)
  const [tab, select] = useState<Tab>("Entries")
  const [period, setPeriod] = useState(() => initialPeriod(today))
  const [trash, setTrash] = useState(false)
  const [group, setGroup] = useState<Group>()
  const [entries, setEntries] = useState<Entry[]>([])
  const [first, setFirst] = useState(false)
  const [totals, setTotals] = useState<Total[]>([])
  const [edit, setEdit] = useState<Entry | "new">()
  const addButton = useRef<HTMLButtonElement>(null)
  const [defaults, setDefaults] = useState<Suggestions>()
  const [exporting, setExporting] = useState<Period>()
  const [file, setFile] = useState<Exported>()
  const [error, fail] = useState("")
  const [loading, setLoading] = useState(true)
  const [revision, update] = useState(0)
  const [ledgerKey, resetFilters] = useState(0)
  const reload = () => update(n => n + 1)
  const filename = file?.path.split(/[\\/]/).at(-1)
  const reversed = !trash && !!period.from && !!period.to && period.from > period.to
  useLayoutEffect(() => { setView(trash ? "Trash" : tab) }, [setView, tab, trash])
  useEffect(() => {
    if (!file) return
    const timer = setTimeout(() => setFile(undefined), 10000)
    return () => clearTimeout(timer)
  }, [file])

  function choosePeriod(next: Period) {
    setPeriod(next)
    if (next.from && next.to && next.from > next.to) return
    localStorage.setItem(periodKey, next.month ?? next.year ??
      (next.soFar ? "soFar" : next.from ? next.from + "," + next.to : "all"))
  }
  function showDates(days: string[]) {
    const outside = days.some(day => period.month ? !day.startsWith(period.month)
      : period.year ? !day.startsWith(period.year)
      : period.soFar ? !day.startsWith(today.slice(0, 7)) || day > today
      : (period.from && day < period.from) || (period.to && day > period.to))
    if (!outside) return
    const sorted = [...days].sort()
    const from = sorted[0]!, to = sorted.at(-1)!
    const month = from.slice(0, 7)
    choosePeriod(to.startsWith(month) ? { month } : { from, to })
    resetFilters(n => n + 1)
  }
  async function add() {
    try {
      setDefaults(await run("suggestions") as Suggestions)
      setEdit("new")
    } catch (e) { setNotice(message(e)) }
  }

  useEffect(() => {
    if (busy || tab === "Import CSV") return
    let current = true
    fail("")
    if (reversed) {
      setLoading(false)
      return
    }
    const ledger = tab === "Entries"
    const args = trash ? { trash: true } : ledger || !group ? period : { ...period, by: group }
    run(ledger ? "list" : "totals", args).then(async data => {
      if (!current) return
      if (ledger) {
        const rows = data as Entry[]
        const empty = !trash && !rows.length && !(await run("suggestions"))
        if (!current) return
        setFirst(empty)
        setEntries(rows.reverse())
      } else setTotals(data as Total[])
    }).catch(e => {
      if (!current) return
      fail(message(e))
      setEntries([])
      setTotals([])
    }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [run, refreshCount, tab, period, trash, group, revision, busy, reversed])

  function navigate(next: Tab) {
    if (next !== tab) {
      setFile(undefined)
      select(next)
      setTrash(false)
      fail("")
      setLoading(next !== "Import CSV")
    }
  }
  function showAll() {
    resetFilters(n => n + 1)
    choosePeriod({})
  }
  function undo(command: string, args: Args) {
    return async () => {
      await change(() => run(command, args), "Change undone.")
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
    // A first payment removes the empty-state button. A deleted row can also disappear.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) addButton.current?.focus({ preventScroll: true })
    })
    if (command === "add") {
      setTrash(false)
      showDates([saved.day])
      setNotice("Entry added.", undo("delete", target(saved)))
    } else if (command === "edit" && edit && edit !== "new") {
      setNotice("Changes saved.", undo("edit", { ...target(saved), ...editable(edit) }))
    } else {
      setNotice("Moved to trash.", undo("restore", target(saved)))
    }
  }
  async function restore(item: Entry) {
    const focusNext = focusAfterTrash(item.id)
    let saved: Entry
    if (await change(async () => { saved = await run("restore", target(item)) as Entry })) {
      focusNext()
      setNotice("Entry restored.", undo("delete", target(saved!)))
    }
  }
  function imported({ imported, ids }: Imported, days: string[]) {
    showDates(days)
    navigate("Entries")
    setNotice(imported === 1 ? "1 entry imported." : imported + " entries imported.",
      ids?.length ? undo("undoImport", { ids }) : undefined)
  }
  const dates = <Dates period={period} today={today} select={choosePeriod} />
  return <section className={"card money" + (trash ? " money-trash" : "")}>
    <header>
      <h1>Money</h1>
      <div className="tabs">{tabs.map(name =>
        <button key={name} disabled={busy} aria-pressed={tab === name} onClick={() => navigate(name)}>{name}</button>)}</div>
      {tab !== "Import CSV" && <div className="money-actions">
        <button disabled={busy} className="btn" onClick={openFromButton(() => setExporting(period))}><Mark name="download" />Export CSV</button>
        <button ref={addButton} disabled={busy} className="btn primary" onClick={openFromButton(add)}>+ New entry</button>
      </div>}
    </header>
    {file && filename && <div className="money-info" role="status">
      <span title={file.path}>Saved {file.exported} {file.exported === 1 ? "entry" : "entries"} to {filename}</span>
      <button className="btn" onClick={() => reveal(filename).catch(e => setNotice(message(e)))}>Show in folder</button>
      <button className="btn" onClick={() => setFile(undefined)}>Dismiss</button></div>}
    {error && !reversed && <div className="money-warning" role="alert">{error}
      <button className="btn" onClick={reload}>Try again</button></div>}
    {loading ? <div className="empty" role="status">Opening {tab.toLowerCase()}…</div>
      : tab === "Entries" ? <Ledger key={ledgerKey} rows={entries} dates={dates} period={period} trash={trash} busy={busy}
        first={first} reversed={reversed}
        add={add} upload={() => navigate("Import CSV")}
        purge={item => confirmPurge({
          id: item.id,
          title: [item.party || item.note || item.category || kindName(item),
            (item.direction === "in" ? "+" : "−") + number(item.amount) + " " + item.currency, dayLabel(item.day)].join(" · "),
          detail: item.fromImport ? "If you import this bank row again, Money will treat it as new or ask you." : undefined,
          purge: () => run("purge", target(item)),
        })}
        toggleTrash={() => { setTrash(!trash); setLoading(true) }} open={setEdit} restore={restore} reset={showAll} />
      : tab === "Totals" ? <Totals rows={totals} group={group} select={setGroup} dates={dates} reversed={reversed} />
      : <Import run={run} change={change} busy={busy} finish={imported} />}
    {edit && <Edit item={edit === "new" ? undefined : edit} defaults={defaults}
      day={today} rows={entries} save={save} close={() => setEdit(undefined)} Editor={Editor} busy={busy} />}
    {exporting && <Editor title="Export CSV" submit="Export CSV" disabled={busy} close={() => setExporting(undefined)}
      save={async () => {
        const saved = await run("export", exporting) as Exported
        setFile(saved)
        await refresh()
      }}>
      <p>Save every entry for this period in the Money folder, including notes and planned payments.
        Other filters won’t apply. Trash stays out.</p>
      <div className="money-toolbar"><Dates period={exporting} today={today} select={setExporting} /></div>
    </Editor>}
  </section>
}
