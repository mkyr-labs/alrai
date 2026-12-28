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
  const [suggest, setSuggest] = useState(true)
  const [choices, setChoices] = useState(new Map<number, string>())
  const [jump, setJump] = useState<{ index: number, record: number }>()
  const locked = busy || reading
  const statement = result && "rows" in result ? result : undefined
  const askDirection = statement?.signed && !input.positive
  const preview = askDirection ? undefined : statement
  const matches = preview?.rows.filter(row => row.duplicate) ?? []
  const decision = (row: Preview["rows"][number]) => choices.get(row.record) ?? (row.exact ? "skip" : "")
  const pending = matches.filter(row => !decision(row))
  const undecided = pending.length
  const next = pending.find(row => row.record > (jump?.record ?? 0)) ?? pending[0]
  const kept = matches.filter(row => decision(row) === "keep").map(row => row.record)
  const skipped = matches.filter(row => !row.exact && decision(row) === "skip").map(row => row.record)
  const count = preview ? preview.rows.length - matches.length + kept.length : 0
  function classify(record: number, kind: string) {
    const next = { ...input }
    for (const key of ["refunds", "transfers"] as const) {
      const selected = new Set(next[key]?.split(",").map(Number))
      if (kind === key) selected.add(record)
      else selected.delete(record)
      if (selected.size) next[key] = [...selected].join(",")
      else delete next[key]
    }
    void inspect(next, true)
  }
  async function inspect(next: Csv, preserveChoices = false) {
    setReading(true)
    if (!preserveChoices) {
      setInput(next)
      setResult(undefined)
      setChoices(new Map())
      setJump(undefined)
    }
    setError("")
    try {
      const data = await run("preview", next) as Preview | Question
      if (preserveChoices && preview && "rows" in data) {
        setChoices(new Map([...choices].filter(([record]) =>
          data.rows[record - 2]?.match?.id === preview.rows[record - 2]?.match?.id)))
      }
      setInput(next)
      setResult(data)
    }
    catch (e) { setError(message(e)) }
    finally { setReading(false) }
  }
  async function open(chosen: File) {
    setReading(true)
    setName(chosen.name)
    setCurrency("")
    setSuggest(true)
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
      response = await run("import", { ...input, review: preview.review, suggestCategories: suggest,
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
        {result.needs === "columns" ? <Mapping columns={result.columns!} current={input} locked={locked} answer={values => inspect({ ...input, ...values })} />
          : result.needs === "currency" ? <form className="money-retry" onSubmit={e => {
            e.preventDefault()
            void inspect({ ...input, currency })
          }}>
            <input list="money-codes" aria-label="Account currency" required placeholder="e.g. EUR" maxLength={3}
              value={currency} onChange={e => setCurrency(e.target.value.toUpperCase())} />
            <Currencies /><button className="btn" disabled={locked}>Check again</button>
          </form> : <div>{(result.needs === "dateOrder"
          ? [["Day first · 31/01", "dmy"], ["Month first · 01/31", "mdy"]]
          : [["Dot · 1,234.56", "dot"], ["Comma · 1.234,56", "comma"]]).map(([label, choice]) =>
          <button key={choice} disabled={locked} className="btn"
            onClick={() => inspect({ ...input, [result.needs]: choice })}>{label}</button>)}</div>}
      </div>}
      {askDirection && <div className="money-question">
        <h2>{statement.positiveOnly || statement.negativeOnly ? "Are these purchases (money out) or money in?"
          : "Are positive amounts purchases (money out) or money in?"}</h2>
        <p>{statement.positiveOnly ? "All amounts are positive." : statement.negativeOnly ? "All amounts are negative." :
          "Negative amounts will go the other way."} You can mark refunds and transfers in the preview.</p>
        <button className="btn" disabled={locked} onClick={() => inspect({ ...input, positive: statement.negativeOnly ? "in" : "out" })}>Purchases (money out)</button>
        <button className="btn" disabled={locked} onClick={() => inspect({ ...input, positive: statement.negativeOnly ? "out" : "in" })}>Money in</button>
      </div>}
      {preview && <>
        <div className="money-overview">
          <strong>{preview.rows.length} {preview.rows.length === 1 ? "row" : "rows"} · Money in {preview.inCount} · Money out {preview.outCount}</strong>
          <span>{{ dmy: "Day first", mdy: "Month first", ymd: "Year first" }[preview.dateOrder]} · {
            preview.decimal === "whole numbers" ? "Whole numbers" : preview.decimal === "dot" ? "Decimal point" : "Decimal comma"}</span>
          {preview.fallback && <span className="money-fallback">
            Account currency · {preview.fallback}
            <button type="button" className="btn" disabled={locked} onClick={() => {
              setCurrency(preview.fallback!)
              setResult({ needs: "currency", question: "Which currency is this account in?" })
            }}>Change</button>
          </span>}
          <button className="btn" disabled={locked} onClick={() => inspect(input, true)}>Check again</button>
        </div>
        {preview.mapping && <div className="money-mapping">
          <span>Date · {preview.mapping.dateColumn}</span><span>Amount · {preview.mapping.amountColumn}</span>
          {preview.mapping.descriptionColumn && <span>Description · {preview.mapping.descriptionColumn}</span>}
          {preview.mapping.currencyColumn && <span>Currency · {preview.mapping.currencyColumn}</span>}
          <button className="btn" disabled={locked} onClick={() => {
            setInput({ ...input, ...preview.mapping })
            setResult({ needs: "columns", question: "Which columns does your bank use?", columns: preview.headers })
          }}>Change columns</button>
        </div>}
        {preview.directionWarning && <p className="money-warning">{preview.directionWarning}</p>}
        {(input.positive || preview.rows.some(row => row.suggestion)) && <div className="money-options">
          {input.positive && <button className="btn" disabled={locked} onClick={() => {
            const { positive, refunds, transfers, ...rest } = input
            void inspect(rest)
          }}>Change direction</button>}
          {preview.rows.some(row => row.suggestion) && <label><input type="checkbox" checked={suggest} disabled={locked}
            onChange={e => setSuggest(e.target.checked)} />Use suggested categories from past entries</label>}
        </div>}
        {!!preview.duplicates && <div className="money-matches">
          <span><b>{matches.length} possible {matches.length === 1 ? "match" : "matches"}.</b> Keep both only for separate payments.
            {!!undecided && " Choose Keep or Skip for " + undecided + (undecided === 1 ? " row." : " rows.")}</span>
          <button className="btn" disabled={locked} onClick={() => setChoices(new Map(matches.map(row =>
            [row.record, kept.length === matches.length ? "skip" : "keep"])))}>
            {kept.length === matches.length ? "Skip matches" : "Keep all"}</button>
        </div>}
        <div className="money-preview-grid money-head"><span>Row</span><span>Statement</span><span>Saved entry</span><span>Amount</span><span>Import</span></div>
        <Rows items={preview.rows} height={preview.signed ? 116 : 84} jump={jump} label="CSV preview" render={row =>
          <div className={"money-preview-grid money-row" + (row.duplicate && decision(row) === "skip" ? " money-skip" : "")}>
            <span>{row.record}</span>
            <span className="money-name" title={[dayLabel(row.day), kindName(row), row.status, row.party, row.category, row.note].filter(Boolean).join(" · ")}>
              <b>{row.party || row.note || row.category || kindName(row)}</b>
              <small>{dayLabel(row.day)} · {kindName(row)}{row.status === "planned" ? " · Planned" : ""}
                {row.category && " · " + row.category}{row.note && row.party && " · " + row.note}</small>
              {suggest && row.suggestion && <small className="money-suggestion" title={row.suggestion}>Suggested · {row.suggestion}</small>}
              {preview.signed && <select aria-label={"Type on row " + row.record} disabled={locked}
                value={row.kind === "refund" ? "refunds" : row.kind === "transfer" ? "transfers" : ""}
                onChange={e => classify(row.record, e.target.value)}>
                <option value="">Payment</option><option value="refunds">Refund</option><option value="transfers">Transfer</option>
              </select>}
            </span>
            <span className="money-name money-saved">
              {row.match && <Saved item={row.match} />}
            </span>
            <Amount item={row} />
            {row.duplicate ? <select className="money-decision" disabled={locked} aria-label={"Import row " + row.record} value={decision(row)}
              onChange={e => setChoices(new Map(choices).set(row.record, e.target.value))}>
              {!row.exact && <option value="" disabled>Choose</option>}
              <option value="skip">Skip</option><option value="keep">Keep</option>
            </select> : <span>New</span>}
          </div>} />
        <footer className="money-confirm">
          <span>{count} to import · {preview.rows.length - count - undecided} to skip{undecided ? " · " + undecided + " to check" : ""}</span>
          {next ? <button className="btn primary" disabled={locked}
            onClick={() => setJump({ index: preview.rows.indexOf(next), record: next.record })}>
            Review matches
          </button> : <button className="btn primary" disabled={!count || locked} onClick={save}>
            {count === 0 ? "Nothing to import" : count === 1 ? "Import 1 entry" : "Import " + count + " entries"}
          </button>}
        </footer>
      </>}
    </>}
  </section>
}

function Mapping({ columns, current, answer, locked }: {
  columns: string[], current: Csv, answer(value: Partial<Csv>): void, locked: boolean
}) {
  const fields = ["dateColumn", "amountColumn", "descriptionColumn", "currencyColumn"] as const
  return <form className="money-columns" onSubmit={e => {
    e.preventDefault()
    answer(Object.fromEntries(new FormData(e.currentTarget)))
  }}>
    <p>Money will remember these columns for files with the same headings after you import.</p>
    {["Date", "Amount", "Description", "Currency"].map((label, index) =>
      <label key={label}>{label}
        <select required={index < 2} name={fields[index]}
          defaultValue={current[fields[index]] ?? columns.find(name => name.toLowerCase() === label.toLowerCase()) ?? ""}>
          <option value="">{index < 2 ? "Choose a column" : "No column"}</option>
          {columns.map((name, i) => <option key={i}>{name}</option>)}
        </select>
      </label>)}
    <button className="btn primary" disabled={locked}>Continue</button>
  </form>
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
