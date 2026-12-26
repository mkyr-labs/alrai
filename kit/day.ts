// Keep instants in UTC. Compare calendar days in the member's time zone, including DST.
export function localDay(at: string | number, offset = 0) {
  const date = new Date(at)
  if (offset) date.setDate(date.getDate() + offset)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
