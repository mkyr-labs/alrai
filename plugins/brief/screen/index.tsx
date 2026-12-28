import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { displayTime, localDay } from '@alrai/kit/day'
import type { Settings, View } from '../index'
import { labels, type Section } from '../sections'
import { Page, SymbolIcon } from './Page'
import './brief.css'

type Props = {
  at: string
  refreshCount: number
  busy: boolean
  run(command: string, args?: Record<string, unknown>): Promise<unknown>
  open(address: string): void
  refresh(): Promise<void>
  change(job: () => Promise<unknown>, message?: string, onError?: (message: string) => void): Promise<boolean>
  setNotice(text: string, undo?: () => void): void
  Editor: ComponentType<{
    title: string, submit: string, children: ReactNode, save(): Promise<void>, close(): void,
    disabled?: boolean, dirty?: boolean, danger?: boolean,
  }>
}

const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' })
const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long' })
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
const date = (day: string) => new Date(day + 'T12:00:00')

function History({ view, today, select, browse }: {
  view: View, today: string, select(day: string): void, browse(month: string): void,
}) {
  const { month, months, days } = view
  const position = months.indexOf(month)
  const dates = today.startsWith(month) && !days.includes(today) ? [today, ...days] : days
  const yesterday = localDay(+date(today), -1)
  return <aside className="brief-history" aria-label="Brief history">
    <h2>History</h2>
    <div className="brief-month">
      <button aria-label="Previous month" disabled={position >= months.length - 1} onClick={() => browse(months[position + 1])}>‹</button>
      <select aria-label="History month" value={month} onChange={event => browse(event.target.value)}>
        {months.map(value => <option key={value} value={value}>{monthName.format(date(value + '-01'))}</option>)}
      </select>
      <button aria-label="Next month" disabled={position <= 0} onClick={() => browse(months[position - 1])}>›</button>
    </div>
    <div className="brief-days" key={month}>
      {dates.map(day => <button key={day} aria-current={day === view.day ? 'date' : undefined} onClick={() => select(day)}>
        {day === today ? 'Today' : day === yesterday ? 'Yesterday' : weekday.format(date(day))}
        <time dateTime={day}>{shortDate.format(date(day))}</time>
      </button>)}
      {!days.length && <p>No saved briefs this month.</p>}
    </div>
  </aside>
}

const options: Record<Section, string> = {
  today: 'Events and reminders', todos: 'To-dos due or overdue',
  approvals: 'Changes waiting for your OK', learned: labels.learned,
}

function SettingsEditor({ current, save, close, Editor }: {
  current: Settings, save(next: Settings): Promise<void>, close(): void, Editor: Props['Editor'],
}) {
  const [time, setTime] = useState(current.time)
  const [sections, setSections] = useState(current.sections)
  const order = [...new Set([...current.sections, ...Object.keys(options) as Section[]])]
  const dirty = time !== current.time || sections.join() !== current.sections.join()
  function toggle(key: Section) {
    setSections(old => order.filter(k => k === key ? !old.includes(k) : old.includes(k)))
  }
  return <Editor title="Daily brief settings" submit="Save settings" close={close} dirty={dirty}
    disabled={!dirty || !time || !sections.length} save={() => save({ time, sections, version: current.version })}>
    <div className="brief-settings">
      <label>Brief time
        <input type="time" required value={time} onChange={event => setTime(event.target.value)} />
      </label>
      {time ? <p>Alrai saves your brief at this local time. If Alrai is closed, it catches up when you open it later that day.</p>
        : <p role="alert">Choose a time for your brief.</p>}
      <fieldset>
        <legend>Sections</legend>
        {order.map(key => <label key={key}>
          <input type="checkbox" checked={sections.includes(key)} onChange={() => toggle(key)} />
          {options[key]}
        </label>)}
      </fieldset>
      {sections.length ? <p>Changes apply to your next brief.</p>
        : <p role="alert">Choose at least one section.</p>}
    </div>
  </Editor>
}

export default function Brief({ at, refreshCount, busy, run, refresh, setNotice, change, open, Editor }: Props) {
  const today = localDay(at)
  const [selected, setSelected] = useState('')
  const [browse, setBrowse] = useState('')
  const [view, setView] = useState<View>()
  const [editing, setEditing] = useState<Settings>()
  const settingsButton = useRef<HTMLButtonElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  const [revision, setRevision] = useState(0)
  const day = selected || today
  const month = browse || day.slice(0, 7)
  const reload = () => setRevision(n => n + 1)
  function select(value: string) {
    setSelected(value === today ? '' : value)
    setBrowse('')
  }

  useEffect(() => {
    if (busy) return
    let active = true
    run('view', { day, month }).then(result => {
      if (active) { setView(result as View); setFailed(false) }
    }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [run, day, month, at, refreshCount, revision, busy])

  useEffect(() => { body.current?.scrollTo(0, 0) }, [view?.day])

  // The host schedules creation. Recheck the local clock at the due time
  // so the waiting message changes even between two scheduler ticks.
  useEffect(() => {
    if (!view || view.day !== today || view.markdown !== null || view.skipped) return
    const remaining = Date.parse(today + 'T' + view.settings.time) - Date.parse(view.at)
    if (remaining <= 0) return
    const timer = setTimeout(refresh, remaining)
    return () => clearTimeout(timer)
  }, [today, view?.day, view?.at, view?.settings.time, view?.markdown, view?.skipped, refresh])

  function closeSettings() {
    setEditing(undefined)
    requestAnimationFrame(() => settingsButton.current?.focus())
  }

  async function create(onError: () => void) {
    let receipt: { day: string, token?: string } | undefined
    const saved = await change(async () => {
      receipt = await run('create') as { day: string, token?: string }
    }, undefined, onError)
    if (!saved) return
    select(today)
    reload()
    if (receipt?.token) setNotice('Today’s brief is ready.', () => {
      void change(() => run('undo', receipt), 'Brief moved to the trash.').then(reload)
    })
  }

  async function save(next: Settings) {
    const previous = editing!
    let saved: Settings
    try { saved = await run('configure', next) as Settings }
    finally { reload() }
    await refresh()
    setNotice('Daily brief settings saved.', () => {
      void change(() => run('configure', { ...previous, version: saved.version }), 'Previous settings restored.').then(reload)
    })
  }

  return <section className="card brief-screen">
    <header>
      <h1>Daily brief</h1>
      {view && <div>
        {(day !== today || !today.startsWith(month)) && <button className="btn" onClick={() => select(today)}>Today</button>}
        <span className="brief-time"><SymbolIcon name="clock" /> Daily at {displayTime(view.settings.time)}</span>
        <button ref={settingsButton} className="btn" disabled={busy} onClick={() => setEditing(view.settings)}>
          <SymbolIcon name="settings" />Settings
        </button>
      </div>}
    </header>
    {failed ? <div className="brief-failure" role="alert">
      <p>Couldn’t open this brief. Check that the Daily brief folder is available.</p>
      <button className="btn" onClick={reload}>Try again</button>
      {selected && <button className="btn" onClick={() => select(today)}>Back to today</button>}
    </div> : !view ? <p className="brief-failure" role="status">Opening your brief…</p> :
      <div className="brief-body" ref={body}>
        <Page key={view.day} view={view} today={today} open={open} busy={busy} create={create} />
        <History view={view} today={today} select={select} browse={setBrowse} />
      </div>}
    {editing && <SettingsEditor current={editing} close={closeSettings} save={save} Editor={Editor} />}
  </section>
}
