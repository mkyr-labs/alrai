import { localDay } from '@alrai/kit/day'

export type RecordInfo = {
  id: string, version: number, createdAt: string, updatedAt: string, deletedAt: string | null
}

type ClientFields = { name: string, kind: 'person' | 'company' | '', email: string, phone: string, notes: string, followUp: string }
export type Client = RecordInfo & ClientFields
export type ClientRow = Pick<Client, 'id' | 'version' | 'name' | 'kind' | 'followUp'> & { hint?: string }
export const stages = ['lead', 'talking', 'agreed', 'delivering', 'delivered', 'paid', 'lost'] as const
export type Stage = typeof stages[number]
export type Money = { valueMinor: string, currency: string }
export type Deal = RecordInfo & Money & {
  title: string, client: string, stage: Stage, stageSince: string, deliverBy: string, paymentDue: string, followUp: string
}
export type DealRow = Deal & { clientName: string }
export type Interaction = RecordInfo & { client: string, note: string }
export type Entry = Client | Deal | Interaction
export type ClientDetail = Client & { deals: DealRow[], timeline: Interaction[] }
export type Group = { stage: Stage, deals: DealRow[], totals: Money[] }

type Target = { id: string, version?: number }
type Price = { value: string, currency: string }
type Dates = { deliverBy?: string, paymentDue?: string, followUp?: string }
export type Change =
  | { command: 'client-add', name: string } & Partial<ClientFields>
  | { command: 'client-edit' } & Target & Partial<ClientFields>
  | { command: 'add', title: string, client: string, stage?: Stage, version?: number } & Partial<Price> & Dates
  | { command: 'edit', title?: string } & Target & Partial<Price> & Dates
  | { command: 'move', stage: Stage, followUp?: string } & Target
  | { command: 'undo-move', stage: Stage, stageSince: string, followUp: string } & Target
  | { command: 'follow-up', day: string, note?: string } & Target
  | { command: 'undo-follow-up', day: string, interaction: string } & Target
  | { command: 'log', client: string, note: string, version?: number }
  | { command: 'log-edit', note: string } & Target
  | { command: 'delete' | 'client-delete' | 'restore' } & Target
  | { command: 'export' }
export type Request = {
  id: string, summary: string, change: Change, newClient?: boolean, restoreClient?: true,
  session?: string, turn?: string, stale?: string
}

// Never echo a bad field, a SQLite error or the member's path.
export class DealsError extends Error {}

export function text(value: unknown, label: string, limit = 200, optional = false) {
  if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > limit ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) || (limit <= 320 && /[\r\n\t]/.test(value)))
    throw new DealsError('Check ' + label + ' and use up to ' + limit + ' characters.')
  return value.trim()
}

// These letters do not decompose into a base letter and an accent.
const searchLetters: Record<string, string> = {
  ø: 'o', æ: 'ae', œ: 'oe', ß: 'ss', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i', ħ: 'h',
}
export const matchName = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[^\x00-\x7f]/gu, letter => searchLetters[letter] ?? letter).replace(/\s+/gu, ' ')

export function duplicateGroups<T>(rows: T[], label: (row: T) => string) {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const key = label(row)
    const group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  }
  return [...groups.values()].filter(group => group.length > 1)
}

export function clientFields(input: Partial<ClientFields>): ClientFields {
  const { kind = '', phone = '', email = '', notes = '' } = input
  if (kind !== '' && kind !== 'person' && kind !== 'company') throw new DealsError('Choose person or company.')
  const address = text(email, 'the email address', 320, true)
  if (address && !/^[^\s@]+@[^\s@]+$/.test(address)) throw new DealsError('Check the email address.')
  return { name: text(input.name, 'the client name'), kind, email: address,
    phone: text(phone, 'the phone number', 80, true), notes: text(notes, 'the notes', 5000, true),
    followUp: date(input.followUp ?? '') }
}

export function date(day: string) {
  if (day === '') return ''
  if (typeof day !== 'string' || !/^[12]\d{3}-\d\d-\d\d$/.test(day)
      || localDay(day + 'T12:00:00') !== day)
    throw new DealsError('Choose a valid date from 1000 to 2999 (YYYY-MM-DD).')
  return day
}

export function stage(value: Stage) {
  if (!stages.includes(value)) throw new DealsError('Choose a stage from ' + stages.join(', ') + '.')
  return value
}

// ISO 4217 minor units (SIX, List One). Display rounding in Intl can differ,
// e.g. for IQD. Keep the scale fixed across computers and runtime upgrades.
const currencies = [
  'BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF',
  '',
  'AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BMD BND BOB BOV BRL BSD BTN BWP BYN BZD CAD CDF CHE CHF ' +
  'CHW CNY COP COU CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL ' +
  'HTG HUF IDR ILS INR IRR JMD KES KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK MNT MOP MRU ' +
  'MUR MVR MWK MXN MXV MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PKR PLN QAR RON RSD RUB SAR SBD SCR ' +
  'SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD USN UYU UZS VED ' +
  'VES WST XAD XCD XCG YER ZAR ZMW ZWG',
  'BHD IQD JOD KWD LYD OMR TND',
  'CLF UYW',
].map(list => new Set(list.split(' ')))

export function price(value = '', code = ''): Money {
  if (!value && !code) return { valueMinor: '', currency: '' }
  const invalid = 'Enter an amount like 1500.00'
  if (!value) throw new DealsError(invalid)
  if (typeof code !== 'string' || !/^[a-zA-Z]{3}$/.test(code)) throw new DealsError('Use a currency code such as USD.')
  const currency = code.toUpperCase()
  const scale = currencies.findIndex(list => list.has(currency))
  if (scale === -1) throw new DealsError('Choose a currency with defined minor units, such as USD.')
  value = value.trim()
  // Distinguish decimal commas from thousands groups without floating point.
  if (/^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/.test(value) && !(scale >= 3 && /^\d+,\d{3}$/.test(value)))
    value = value.replaceAll(',', '')
  else if (/^\d+,\d+$/.test(value)) value = value.replace(',', '.')
  if (!/^\d{1,30}(?:\.\d+)?$/.test(value)) throw new DealsError(invalid)
  const [whole, fraction = ''] = value.split('.')
  if (fraction.length > scale) throw new DealsError(scale ? 'Use at most ' + scale + ' decimal places for ' + currency + '.'
    : 'Use a whole amount for ' + currency + ', with no decimals.')
  return { valueMinor: BigInt(whole + fraction.padEnd(scale, '0')).toString(), currency }
}

export function decimal({ valueMinor, currency }: Money) {
  if (!valueMinor) return ''
  const scale = currencies.findIndex(list => list.has(currency))
  const digits = valueMinor.padStart(scale + 1, '0')
  return scale ? digits.slice(0, -scale) + '.' + digits.slice(-scale) : digits
}

export function amount(money: Money) {
  if (!money.valueMinor) return 'No price yet'
  const [whole, fraction] = decimal(money).split('.')
  return whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction ? '.' + fraction : '') + ' ' + money.currency
}

export const closed = (stage: Stage) => stage === 'paid' || stage === 'lost'

type DatedRow = Pick<Deal, 'stage' | keyof Dates> | ClientRow
export function deadlines(row: DatedRow) {
  const dates = [{ label: 'Follow-up', day: row.followUp }]
  if ('stage' in row) {
    if (closed(row.stage)) return []
    if (row.stage !== 'delivered') dates.push({ label: 'Deliver', day: row.deliverBy })
    dates.push({ label: 'Payment', day: row.paymentDue })
  }
  return dates.filter(d => d.day).sort((a, b) => a.day.localeCompare(b.day))
}

export function dueRows<T extends DatedRow>(rows: T[], today: string) {
  return rows.map(row => ({ row, day: deadlines(row)[0]?.day ?? '' }))
    .filter(d => d.day && d.day <= today)
    .sort((a, b) => a.day.localeCompare(b.day)).map(d => d.row)
}

export function totalsByCurrency(deals: Money[]): Money[] {
  const totals = new Map<string, bigint>()
  for (const { currency, valueMinor } of deals)
    if (valueMinor) totals.set(currency, (totals.get(currency) ?? 0n) + BigInt(valueMinor))
  return Array.from(totals, ([currency, sum]) => ({ currency, valueMinor: sum.toString() }))
}

export function openTotals(deals: Deal[]) {
  return totalsByCurrency(deals.filter(deal => !closed(deal.stage)))
}

export function pipeline(rows: DealRow[]): Group[] {
  return stages.map(stage => {
    const deals = rows.filter(deal => deal.stage === stage)
    return { stage, deals, totals: totalsByCurrency(deals) }
  })
}
