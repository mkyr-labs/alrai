// Keep instants in UTC. Compare calendar days in the member's time zone, including DST.
export function localDay(at: string | number, offset = 0) {
  const date = new Date(at)
  if (offset) date.setDate(date.getDate() + offset)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

// Calendar dates stay local. Keep the weekday visible and add the year across years.
export function displayDate(day: string, today?: string) {
  if (!day) return 'No date'
  return new Date(day + 'T12:00:00').toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric',
    year: today && day.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric',
  })
}

let shortTime = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })

// Electron's UI language can differ from the PC's regional settings.
export function clockStyle() {
  const { locale, hour12 } = shortTime.resolvedOptions()
  return { locale, hour12 }
}

export function setClockStyle({ locale, hour12 }: ReturnType<typeof clockStyle>) {
  const current = clockStyle()
  if (current.locale !== locale || current.hour12 !== hour12)
    shortTime = new Intl.DateTimeFormat(locale, { timeStyle: 'short', hour12 })
}

export function displayTime(time: string | Date) {
  if (!time) return ''
  return shortTime.format(time instanceof Date ? time :
    new Date(2000, 0, 1, Number(time.slice(0, 2)), Number(time.slice(3))))
}
