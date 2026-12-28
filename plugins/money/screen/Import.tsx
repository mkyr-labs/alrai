import { useRef, useState } from "react"
import type { Csv, Imported, Preview, Question } from "../index"
import { Currencies } from "./Edit"
import { Amount, dayLabel, kindName, Mark, message, Rows, type ScreenProps } from "./shared"

export function Import({ run, change, busy, finish }: Pick<ScreenProps, "run" | "change" | "busy"> & {
  finish(result: Imported): void
}) {
  const file = useRef<HTMLInputElement>(null)
  const [name, setName] = useState("")
  const [input, setInput] = useState<Csv>({ csv: "" })
  const [result, setResult] = useState<Preview | Question>()
  const [error, setError] = useState("")
  const [reading, setReading] = useState(false)
  const [currency, setCurrency] = useState("")
  const [choices, setChoices] = useState(new Map<number, string>())
  const locked = busy || reading
  const preview = result && "rows" in result ? result : undefined
  const matches = preview?.rows.filter(row => row.duplicate) ?? []
  const decision = (row: Preview["rows"][number]) => choices.get(row.record) ?? (row.exact ? "skip" : "")
  const undecided = matches.filter(row => !decision(row)).length
  const kept = matches.filter(row => decision(row) === "keep").map(row => row.record)
  const skipped = matches.filter(row => !row.exact && decision(row) === "skip").map(row => row.record)
  const count = preview ? preview.rows.length - matches.length + kept.length : 0
  async function inspect(next: Csv) {
    setReading(true)
    setInput(next)
    setResult(undefined)
    setChoices(new Map())
    setError("")
    try { setResult(await run("preview", next) as Preview | Question) }
    catch (e) { setError(message(e)) }
    finally { setReading(false) }
  }
  async function open(chosen: File) {
    setReading(true)
    setName(chosen.name)
    setCurrency("")
    setResult(undefined)
    setError("")
    try {
      const csv = new TextDecoder("utf-8", { fatal: true }).decode(await chosen.arrayBuffer())
      await inspect({ csv })
    } catch {
      setError("Couldn’t read this file. Save it as a UTF-8 CSV and try again.")
      setInput({ csv: "" })
      setReading(false)
    }
  }
  async function save() {
    if (!preview || !count || locked || undecided) return
    let response: Imported
    const saved = await change(async () => {
      response = await run("import", { ...input, review: preview.review,
        ...(kept.length ? { keep: kept.join(",") } : {}),
        ...(skipped.length ? { skip: skipped.join(",") } : {}) }) as Imported
    }, "", setError)
    if (saved) finish(response!)
  }
  const choose = <button className="btn" disabled={locked} onClick={() => file.current?.click()}>
    <Mark name="upload" />{name ? "Choose another file" : "Choose CSV file"}</button>
  return <section className="money-import">
    <input type="file" ref={file} hidden accept=".csv,text/csv" onChange={event => {
      const chosen = event.target.files?.[0]
      event.target.value = ""
      if (chosen) void open(chosen)
    }} />
    {!name ? <div className="empty">
      <Mark name="upload" /><strong>Import a bank statement</strong>
      Choose a CSV with a date and amount, or separate debit and credit columns.<br />
      You’ll review the entries before anything is saved.
      <div>{choose}</div>
    </div> : <>
      <div className="money-file"><strong title={name}>{name}</strong>{choose}</div>
      {reading && <p role="status">Reading the statement…</p>}
      {error && <p className="money-warning" role="alert">{error}</p>}
      {result && "needs" in result && <div className="money-question">
        <h2>{result.question}</h2>
        <div>{(result.needs === "dateOrder"
          ? [["Day first · 31/01", "dmy"], ["Month first · 01/31", "mdy"]]
          : [["Dot · 1,234.56", "dot"], ["Comma · 1.234,56", "comma"]]).map(([label, choice]) =>
          <button key={choice} disabled={locked} className="btn"
            onClick={() => inspect({ ...input, [result.needs]: choice })}>{label}</button>)}</div>
      </div>}
      {error && input.csv && !preview && <form className="money-retry" onSubmit={e => {
        e.preventDefault()
        void inspect({ csv: input.csv, ...(currency ? { currency } : {}) })
      }}>
        <label>Currency for rows without one<input list="money-codes" placeholder="e.g. EUR" maxLength={3}
          value={currency} onChange={e => setCurrency(e.target.value.toUpperCase())} /></label>
        <Currencies /><button className="btn" disabled={locked}>Check again</button>
      </form>}
      {preview && <>
        <div className="money-overview">
          <strong>{preview.rows.length} {preview.rows.length === 1 ? "row" : "rows"} · Money in {preview.inCount} · Money out {preview.outCount}</strong>
          <span>{{ dmy: "Day first", mdy: "Month first", ymd: "Year first" }[preview.dateOrder]} · {
            preview.decimal === "whole numbers" ? "Whole numbers" : preview.decimal === "dot" ? "Decimal point" : "Decimal comma"}
            {input.currency && " · Missing currencies use " + input.currency}</span>
          <button className="btn" disabled={locked} onClick={() => inspect({ csv: input.csv, ...(currency ? { currency } : {}) })}>Review again</button>
        </div>
        {!!preview.unusedColumns.length && <p className="money-warning">Unused columns: {preview.unusedColumns.join(", ")}.
          Check payments marked as money in before you import.</p>}
        {!!preview.duplicates && <div className="money-matches">
          <span><b>{matches.length} possible {matches.length === 1 ? "match" : "matches"}.</b> Keep both only for separate payments.
            {!!undecided && " Choose Keep or Skip for " + undecided + (undecided === 1 ? " row." : " rows.")}</span>
          <button className="btn" disabled={locked} onClick={() => setChoices(new Map(matches.map(row =>
            [row.record, kept.length === matches.length ? "skip" : "keep"])))}>
            {kept.length === matches.length ? "Skip matches" : "Keep all"}</button>
        </div>}
        <div className="money-preview-grid money-head"><span>Row</span><span>Statement</span><span>Saved entry</span><span>Amount</span><span>Import</span></div>
        <Rows items={preview.rows} height={84} label="CSV preview" render={row =>
          <div className={"money-preview-grid money-row" + (row.duplicate && decision(row) === "skip" ? " money-skip" : "")}>
            <span>{row.record}</span>
            <span className="money-name" title={[dayLabel(row.day), kindName(row), row.status, row.party, row.category, row.note].filter(Boolean).join(" · ")}>
              <b>{row.party || row.note || row.category || kindName(row)}</b>
              <small>{dayLabel(row.day)} · {kindName(row)}{row.status === "planned" ? " · Planned" : ""}
                {row.category && " · " + row.category}{row.note && row.party && " · " + row.note}</small>
            </span>
            <span className="money-name money-saved">
              {row.match && <Saved item={row.match} />}
            </span>
            <Amount item={row} />
            {row.duplicate ? <select disabled={locked} aria-label={"Import row " + row.record} value={decision(row)}
              onChange={e => setChoices(new Map(choices).set(row.record, e.target.value))}>
              {!row.exact && <option value="" disabled>Choose</option>}
              <option value="skip">Skip</option><option value="keep">Keep</option>
            </select> : <span>New</span>}
          </div>} />
        <footer className="money-confirm">
          <span>{count} to import · {preview.rows.length - count - undecided} to skip{undecided ? " · " + undecided + " to review" : ""}</span>
          <button className="btn primary" disabled={!count || locked || !!undecided} onClick={save}>
            {undecided ? "Review matches" : count === 0 ? "Nothing to import" : count === 1 ? "Import 1 entry" : "Import " + count + " entries"}
          </button>
        </footer>
      </>}
    </>}
  </section>
}

function Saved({ item }: { item: NonNullable<Preview["rows"][number]["match"]> }) {
  const name = item.party || item.note || item.category || kindName(item)
  return <>
    <b title={[name, item.category, item.note].filter(Boolean).join(" · ")}>
      <span className="money-compact">Saved · </span>{item.trashed && "In trash · "}{name}
    </b>
    <small>{dayLabel(item.day)} · {kindName(item)}{item.note && item.party && " · " + item.note}</small>
  </>
}
