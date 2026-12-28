import { localDay } from '@alrai/kit/day'

export type RecordInfo = {
  id: string, version: number, createdAt: string, updatedAt: string, deletedAt: string | null
}

type ClientFields = { name: string, kind: 'person' | 'company' | '', email: string, phone: string, notes: string }
export type Client = RecordInfo & ClientFields
export type ClientRow = Pick<Client, 'id' | 'version' | 'name' | 'kind'>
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
  | { command: 'add', title: string, client: string, stage?: Stage, version?: number } & Price & Dates
  | { command: 'edit', title?: string } & Target & Partial<Price> & Dates
  | { command: 'move', stage: Stage, followUp?: string } & Target
  | { command: 'follow-up', day: string, note?: string } & Target
  | { command: 'undo-follow-up', day: string, interaction: string } & Target
  | { command: 'log', client: string, note: string, version?: number }
  | { command: 'log-edit', note: string } & Target
  | { command: 'delete' | 'client-delete' | 'restore' } & Target
  | { command: 'export' }
export type Request = { id: string, summary: string, change: Change, session?: string, turn?: string }

// Never echo a bad field, a SQLite error or the member's path.
export class DealsError extends Error {}

export function text(value: unknown, label: string, limit = 200, optional = false) {
  if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > limit ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) || (limit <= 320 && /[\r\n\t]/.test(value)))
    throw new DealsError('Check ' + label + ' and use up to ' + limit + ' characters.')
  return value.trim()
}

export const matchName = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/gu, ' ')

export function clientFields(input: Partial<ClientFields>): ClientFields {
  const { kind = '', phone = '', email = '', notes = '' } = input
  if (kind !== '' && kind !== 'person' && kind !== 'company') throw new DealsError('Choose person or company.')
  const address = text(email, 'the email address', 320, true)
  if (address && !/^[^\s@]+@[^\s@]+$/.test(address)) throw new DealsError('Check the email address.')
  return { name: text(input.name, 'the client name'), kind, email: address,
    phone: text(phone, 'the phone number', 80, true), notes: text(notes, 'the notes', 5000, true) }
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

export function price(value: string, code: string): Money {
  if (typeof code !== 'string' || !/^[a-zA-Z]{3}$/.test(code)) throw new DealsError('Use a currency code such as USD.')
  const currency = code.toUpperCase()
  const scale = currencies.findIndex(list => list.has(currency))
  if (scale === -1) throw new DealsError('Choose a currency with defined minor units, such as USD.')
  if (typeof value !== 'string' || !/^\d{1,30}(?:\.\d+)?$/.test(value))
    throw new DealsError('Use a non-negative amount with up to 30 whole digits, such as 1500.00.')
  const [whole, fraction = ''] = value.split('.')
  if (fraction.length > scale) throw new DealsError('Use at most ' + scale + ' decimal places for this currency.')
  return { valueMinor: BigInt(whole + fraction.padEnd(scale, '0')).toString(), currency }
}

export function decimal({ valueMinor, currency }: Money) {
  const scale = currencies.findIndex(list => list.has(currency))
  const digits = valueMinor.padStart(scale + 1, '0')
  return scale ? digits.slice(0, -scale) + '.' + digits.slice(-scale) : digits
}

export function amount(money: Money) {
  return decimal(money) + ' ' + money.currency
}

export const closed = (stage: Stage) => stage === 'paid' || stage === 'lost'

export function deadlines(deal: Pick<Deal, 'stage' | keyof Dates>) {
  if (closed(deal.stage)) return []
  const dates = [
    { label: 'Follow up', day: deal.followUp },
    { label: 'Deliver', day: deal.stage === 'delivered' ? '' : deal.deliverBy },
    { label: 'Payment', day: deal.paymentDue },
  ]
  return dates.filter(d => d.day).sort((a, b) => a.day.localeCompare(b.day))
}

export function dueDeals(rows: DealRow[], today: string) {
  return rows.map(deal => ({ deal, day: deadlines(deal)[0]?.day ?? '' }))
    .filter(d => d.day && d.day <= today)
    .sort((a, b) => a.day.localeCompare(b.day)).map(d => d.deal)
}

export function pipeline(rows: DealRow[]): Group[] {
  return stages.map(stage => {
    const deals = rows.filter(deal => deal.stage === stage)
    const totals = new Map<string, bigint>()
    for (const { currency, valueMinor } of deals)
      totals.set(currency, (totals.get(currency) ?? 0n) + BigInt(valueMinor))
    return { stage, deals, totals: Array.from(totals, ([currency, sum]) => ({ currency, valueMinor: sum.toString() })) }
  })
}
