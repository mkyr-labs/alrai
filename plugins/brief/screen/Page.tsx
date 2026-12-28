import { displayDate, displayTime, localDay } from '@alrai/kit/day'
import type { View } from '../index'
import { labels } from '../sections'

const paths = {
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 6v6l4 2',
  settings: 'M3 7h3m6 0h9M3 17h9m6 0h3M12 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0M18 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  sunrise: 'M2 16h20M6 20h12M6 16a6 6 0 0 1 12 0M12 3v3M3.5 7.5l2 2M20.5 7.5l-2 2',
  link: 'M6 18 18 6M6 6h12v12',
  calendar: 'M4 5h16v16H4zM8 3v4M16 3v4M4 10h16M8 14h2M14 14h2M8 17h2',
  task: 'M20 12v8H4V4h11M9 10l3 3 9-9',
  approval: 'M4 4h16v16H4zM8 12l3 3 5-6',
  memory: 'M12 2l10 10-10 10L2 12zM12 9l3 3-3 3-3-3z',
}

export function SymbolIcon({ name }: { name: keyof typeof paths }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name]} /></svg>
}

type Props = { view: View, today: string, busy: boolean, create(): void, open(address: string): void }
const dateFormat = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })

function rowContent(text: string, section: string, current: boolean) {
  if (section === labels.today && /^\d\d:\d\d · /.test(text)) {
    const [title, reminder] = text.slice(8).split(/ · Reminder at (?=\d\d:\d\d$)/)
    return <><time>{displayTime(text.slice(0, 5))}</time><span>{title}</span>
      {reminder && <small>Reminder at {displayTime(reminder)}</small>}</>
  }
  if (section === labels.todos && /^(Due today|Overdue) · /.test(text)) {
    const [state, ...parts] = text.split(' · ')
    const late = state === 'Overdue'
    const day = late ? parts.shift() : undefined
    const time = parts.length > 1 && /^\d\d:\d\d$/.test(parts[0]) ? displayTime(parts.shift()!) : ''
    return <><span className={current && late ? 'brief-overdue' : 'brief-due'}>{current || late ? state : 'Due that day'}</span>
      <span>{parts.join(' · ')}</span>{(day || time) && <small>{[day, time].filter(Boolean).join(' · ')}</small>}</>
  }
  return <><i aria-hidden="true" /><span>{text}</span></>
}

function entries({ view, open, current }: Pick<Props, 'view' | 'open'> & { current: boolean }) {
  let section = ''
  return view.markdown!.split(/\r?\n/).map((line, i) => {
    if (!line.trim() || (i === 0 && line.startsWith('# Daily brief · '))) return null
    if (line.startsWith('## ')) {
      section = line.slice(3)
      const icon = section === labels.today ? 'calendar' : section === labels.todos ? 'task'
        : section === labels.approvals ? 'approval' : 'memory'
      let title = section === labels.today ? 'Events and reminders' : section
      if (!current && section === labels.approvals) title = 'Approvals at the time'
      if (!current && section === labels.learned)
        title = 'What Alrai learned on ' + displayDate(localDay(view.day + 'T12:00:00', -1), view.day)
      return <h3 key={i}><SymbolIcon name={icon} />{title}</h3>
    }
    if (!line.startsWith('- ')) {
      const attention = current && section === labels.approvals && /^[1-9]/.test(line)
      const note = !current && section === labels.approvals
        ? line.replace(/^(\d+ changes) are waiting/, '$1 were waiting').replace(/^1 change is waiting/, '1 change was waiting')
        : line
      return <p className={attention ? 'brief-attention' : 'brief-note'} key={i}>{note}</p>
    }
    const text = line.slice(2).replace(/\\([\\`*_[\]<>])/g, '$1')
    const source = view.links[i]
    const content = rowContent(text, section, current)
    if (!source) return <div key={i} className="brief-row">{content}</div>
    const target = source.day ? 'Planner' : 'Alrai’s memory'
    return <button key={i} className="brief-row" title={'Open in ' + target}
      aria-label={text + '. Open in ' + target} onClick={() => open((source.day ? 'planner:' : 'memory:') + source.id)}>
      {content}<SymbolIcon name="link" />
    </button>
  })
}

export function Page({ view, today, busy, create, open }: Props) {
  const current = view.day === today
  const saved = view.markdown !== null
  return <article className="brief-scroll">
    <div className="brief-paper">
      <div className="brief-date">
        <h2>{dateFormat.format(new Date(view.day + 'T12:00:00'))}</h2>
        {saved && view.created && <span>Saved at {displayTime(new Date(view.created))}</span>}
      </div>
      {saved ? view.markdown!.trim() ? entries({ view, current, open }) : <p className="brief-note">This saved page is empty.</p>
        : <div className="brief-empty">
          <SymbolIcon name="sunrise" />
          <h3>{!current ? 'No brief saved for this day' : view.skipped ? 'Today’s brief was moved to the trash'
            : 'Your brief is scheduled for ' + displayTime(view.settings.time)}</h3>
          {current && <>
            <p>{view.skipped ? 'You can create it again. The next automatic brief is tomorrow.'
              : 'Alrai will save it while open. You can also create it now.'}</p>
            <button className="btn primary" disabled={busy} onClick={create}>Create today’s brief</button>
          </>}
        </div>}
    </div>
  </article>
}
