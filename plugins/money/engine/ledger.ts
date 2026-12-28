import { localDay } from '@alrai/kit'

export type Fields = {
  day: string, amountMinor: string, currency: string, direction: 'in' | 'out',
  kind: 'income' | 'spending' | 'refund' | 'transfer', status: 'planned' | 'done',
  category: string, party: string, note: string
}
export type Entry = Fields & { id: string, version: number, trashed: boolean }
export type Add = Pick<Fields, 'currency' | 'direction'> & { amount: string } &
  Partial<Omit<Fields, 'currency' | 'direction' | 'amountMinor'>>
export type Period = { month?: string, year?: string, from?: string, to?: string, soFar?: boolean }
export type Group = 'category' | 'party'
export type Total = {
  currency: string, category?: string, party?: string,
  incomeMinor: string, spendingMinor: string, netMinor: string,
  income: string, spending: string, net: string
}

export function validDay(value: string) {
  return typeof value === 'string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(value) && localDay(value + 'T12:00:00') === value
}

function day(value: string) {
  if (!validDay(value)) throw new Error('Use a real day in YYYY-MM-DD format.')
  return value
}

export function period(input: Period, today: string) {
  const { month, year, soFar, from, to } = input
  if ([month !== undefined, year !== undefined, soFar, from !== undefined || to !== undefined].filter(Boolean).length > 1)
    throw new Error('Choose a month, a year, a date range or this month so far.')
  if (soFar) return { from: today.slice(0, 7) + '-01', to: today }
  if (month !== undefined) {
    const first = day(month + '-01')
    const next = new Date(first + 'T12:00:00')
    next.setMonth(next.getMonth() + 1)
    return { from: first, to: localDay(next.getTime(), -1) }
  }
  if (year !== undefined) return { from: day(year + '-01-01'), to: year + '-12-31' }
  if (from !== undefined) day(from)
  if (to !== undefined) day(to)
  if (from && to && from > to) throw new Error('The first day must be on or before the last day.')
  return { from: from ?? '1000-01-01', to: to ?? '9999-12-31' }
}

// Intl supplies the currency scale only. Never pass a monetary value through Number.
const currencies = new Set(Intl.supportedValuesOf('currency'))
const scales = new Map<string, number>()
function scale(currency: string) {
  if (!currencies.has(currency)) throw new Error('Use a currency code such as USD, EUR or JPY.')
  if (!scales.has(currency)) scales.set(currency,
    new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().minimumFractionDigits!)
  return scales.get(currency)!
}

export function decimal(minor: string | bigint, currency: string) {
  const places = scale(currency)
  const digits = String(minor).replace(/^-/, '').padStart(places + 1, '0')
  return (String(minor).startsWith('-') ? '-' : '') +
    (places ? digits.slice(0, -places) + '.' + digits.slice(-places) : digits)
}

function units(amount: string, currency: string) {
  const places = scale(currency)
  if (typeof amount !== 'string' || !/^\d{1,19}(?:\.\d+)?$/.test(amount))
    throw new Error('Use a positive amount such as 49.99 and set the direction to in or out.')
  const [whole, fraction = ''] = amount.split('.')
  if (fraction.length > places) throw new Error(`Use at most ${places} decimal places for ${currency}.`)
  const minor = BigInt(whole + fraction.padEnd(places, '0'))
  if (!minor) throw new Error('The amount must be greater than zero.')
  if (minor > 9223372036854775807n) throw new Error('That amount is too large to record.')
  return String(minor)
}

function text(value = '') {
  if (typeof value !== 'string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))
    throw new Error('Use plain text for the category, party and note.')
  return value.trim()
}

export function fields(input: Partial<Add>, today: string, before?: Entry): Fields {
  const direction = input.direction ?? before?.direction
  if (direction !== 'in' && direction !== 'out') throw new Error('Choose in or out.')
  const normal = direction === 'in' ? 'income' : 'spending'
  const kind = input.kind ?? before?.kind ?? normal
  if (kind !== normal && kind !== 'refund' && kind !== 'transfer')
    throw new Error('Choose income for money in, spending for money out, or mark a refund or transfer.')
  const status = input.status ?? before?.status ?? 'done'
  if (status !== 'done' && status !== 'planned') throw new Error('Choose planned or done.')
  const currency = text(input.currency ?? before?.currency).toUpperCase()
  if (before && currency !== before.currency && input.amount === undefined)
    throw new Error('Enter the amount in the new currency. Money does not convert it.')
  const amountMinor = before && input.amount === undefined ? before.amountMinor : units(input.amount ?? '', currency)
  return { day: day(input.day ?? before?.day ?? today), amountMinor, currency, direction, kind, status,
    category: text(input.category ?? before?.category), party: text(input.party ?? before?.party),
    note: text(input.note ?? before?.note) }
}

export function totals(entries: Entry[], by?: Group): Total[] {
  if (by !== undefined && by !== 'category' && by !== 'party') throw new Error('Group by category or party.')
  const groups = new Map<string, { currency: string, label: string, income: bigint, spending: bigint }>()
  for (const entry of entries) {
    if (entry.status !== 'done' || entry.kind === 'transfer') continue
    const { currency } = entry
    const label = by ? entry[by] : ''
    const key = currency + ':' + label
    const group = groups.get(key) ?? { currency, label, income: 0n, spending: 0n }
    const amount = BigInt(entry.amountMinor)
    if (entry.kind === 'income') group.income += amount
    else if (entry.kind === 'spending') group.spending += amount
    else if (entry.direction === 'in') group.spending -= amount
    else group.income -= amount
    groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) => a.currency.localeCompare(b.currency) || a.label.localeCompare(b.label))
    .map(({ currency, label, income, spending }) => ({
      currency, ...(by === 'category' ? { category: label } : by === 'party' ? { party: label } : {}),
      incomeMinor: String(income), spendingMinor: String(spending), netMinor: String(income - spending),
      income: decimal(income, currency), spending: decimal(spending, currency), net: decimal(income - spending, currency),
    }))
}
