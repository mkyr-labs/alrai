import { localDay, pathIn, save } from '@alrai/kit'
import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fields, validDay, type Add, type Entry, type Fields } from './ledger.ts'
import { currencyCodes } from './currencies.ts'

type Order = 'ymd' | 'mdy' | 'dmy'
type Decimal = 'dot' | 'comma'
type SignMix = 'positive' | 'negative' | 'mixed'
type Mapping = { dateColumn: string, amountColumn: string, descriptionColumn?: string, currencyColumn?: string }
export type Csv = Partial<Mapping> & {
  csv: string, currency?: string, dateOrder?: Order, decimal?: Decimal, keep?: string, skip?: string,
  positive?: 'in' | 'out', refunds?: string, transfers?: string, suggestCategories?: boolean
}
export type Question = {
  needs: 'dateOrder' | 'decimal' | 'currency' | 'columns' | 'positive', question: string, columns?: string[],
  negativeOnly?: boolean, examples?: { name: string, amount: string, currency: string }[]
}

export class FormatQuestion extends Error {
  details: Question
  constructor(needs: Question['needs'], question: string, columns?: string[]) {
    super(question)
    this.details = { needs, question, ...(columns && { columns }) }
  }
}

// Quoted fields may contain the delimiter, doubled quotes and line breaks.
function records(csv: string, separator: string) {
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false, closed = false
  for (let i = 0; i <= csv.length; i++) {
    const c = csv[i]
    if (quoted) {
      if (c === undefined) throw new Error('The CSV ends inside a quoted field.')
      if (c !== '"') cell += c
      else if (csv[i + 1] === '"') { cell += '"'; i++ }
      else { quoted = false; closed = true }
    } else if (c === separator || c === '\n' || c === '\r' || c === undefined) {
      row.push(cell.trim())
      cell = ''
      closed = false
      if (c !== separator) {
        if (row.some(Boolean)) rows.push(row)
        row = []
      }
    } else if (c === '"' && !cell && !closed) quoted = true
    else if (c === '"' || closed) throw new Error('Check the quotes in the CSV.')
    else cell += c
  }
  return rows
}

const notBank = "This doesn't look like a bank file. Choose a CSV with dates and amounts."

function columns(header: string[], data: string[][], input: Csv, home: string) {
  const names = header.map(name => name.toLowerCase().replace(/[\s_-]/g, ''))
  function find(...choices: string[]) {
    const matches = names.map((name, i) => choices.includes(name) ? i : -1).filter(i => i >= 0)
    if (matches.length > 1) throw new Error(`Keep one CSV column for ${choices[0]}.`)
    return matches[0] ?? -1
  }
  let date = find('day', 'date', 'transactiondate', 'bookingdate')
  let amount = find('amount', 'value')
  const party = find('party', 'payee', 'counterparty', 'merchant')
  let description = find('description', 'memo', 'details')
  const note = find('note', 'purpose', 'paymentpurpose', 'verwendungszweck', 'zahlungszweck')
  let currency = find('currency', 'currencycode')
  const debit = find('debit', 'moneyout', 'withdrawal')
  const credit = find('credit', 'moneyin', 'deposit')
  let mapping: Mapping | undefined
  const file = pathIn(home, 'money/columns-' + hash(header) + '.json')
  let saved: Partial<Mapping> & Pick<Csv, 'currency' | 'dateOrder' | 'positive'> & { signMix?: SignMix } = {}
  if (existsSync(file)) {
    try { saved = JSON.parse(readFileSync(file, 'utf8')) ?? {} } catch { /* Ask again for unreadable settings. */ }
  }
  if (input.dateColumn || input.amountColumn || date < 0 || (amount < 0 && (debit < 0 || credit < 0))) {
    const { dateColumn, amountColumn, descriptionColumn, currencyColumn } =
      input.dateColumn || input.amountColumn ? input : saved
    if (dateColumn && amountColumn) mapping = { dateColumn, amountColumn, descriptionColumn, currencyColumn }
    if (!mapping) {
      if (header.length < 2 || !data.some(row => row.some(cell => /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/.test(cell))
        && row.some(cell => /^[+-]?\d[\d.,]*$/.test(cell)))) throw new Error(notBank)
      throw new FormatQuestion('columns', 'Which columns does your bank use?', header)
    }
    date = header.indexOf(mapping.dateColumn)
    amount = header.indexOf(mapping.amountColumn)
    if (mapping.descriptionColumn !== undefined) description = mapping.descriptionColumn ? header.indexOf(mapping.descriptionColumn) : -1
    if (mapping.currencyColumn !== undefined) currency = mapping.currencyColumn ? header.indexOf(mapping.currencyColumn) : -1
    const mapped = [date, amount, description, currency].filter(i => i >= 0)
    if (date < 0 || amount < 0 || (mapping.descriptionColumn && description < 0) || (mapping.currencyColumn && currency < 0)
      || new Set(mapped).size !== mapped.length)
      throw new FormatQuestion('columns', 'Choose a different column for each field.', header)
  }
  if (amount >= 0 && (debit >= 0 || credit >= 0))
    throw new Error('Use either Amount or Debit and Credit in the CSV.')
  const col = { date, amount, debit, credit, currency, direction: find('direction'),
    kind: find('kind'), status: find('status'), category: find('category'), party: party < 0 ? description : party,
    note: note < 0 && party >= 0 ? description : note, bankId: find('transactionid'), moneyId: find('moneyid') }
  const fallback = data.some(row => !row[currency]) ? input.currency?.toUpperCase() ?? saved.currency : undefined
  function remember(dateOrder: Order, positive: Csv['positive'], signMix: SignMix) {
    const settings = JSON.stringify({ ...mapping, currency: fallback ?? saved.currency, dateOrder, positive, signMix })
    if (settings !== JSON.stringify(saved)) save(file, settings)
  }
  return { col, mapping, fallback, saved, remember }
}

function parseDay(raw: string, order: Order) {
  const parts = raw.split(/[./-]/)
  const [year, month, day] = ['y', 'm', 'd'].map(key => parts[order.indexOf(key)] ?? '') as [string, string, string]
  if (parts.length !== 3 || !/^[1-9]\d{3}$/.test(year) || !/^\d\d?$/.test(month) || !/^\d\d?$/.test(day)) return
  const iso = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-')
  if (validDay(iso)) return iso
}

function parseAmount(raw: string, decimal: Decimal) {
  const normalized = decimal === 'dot' ? raw : raw.replace(/[,.]/g, c => c === ',' ? '.' : ',')
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(normalized)) return
  return normalized.replaceAll(',', '').replace(/^[+-]/, '')
}

function hash(data: string[]) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex')
}

function fingerprint(item: Omit<Fields, 'amount'>) {
  return hash([item.day, item.direction, item.amountMinor, item.currency, item.status, item.party, item.note])
}

const unescapeCell = (value: string) => value.replace(/^'(?=['=+@-])/, '')

export function parseCsv(input: Csv & { command: 'preview' | 'import' }, home: string) {
  if ([input.keep, input.skip, input.refunds, input.transfers].some(list => list !== undefined && !/^[1-9]\d*(?:,\s*[1-9]\d*)*$/.test(list)))
    throw new Error('Use the row numbers from the preview, separated by commas, such as 4,7.')
  const csv = input.csv.replace(/^\uFEFF/, '')
  const header = csv.split(/[\r\n]/, 1)[0]!
  const separator = [';', '\t', ','].find(s => header.includes(s)) ?? ','
  const [first, ...data] = records(csv, separator)
  if (!first || !data.length) throw new Error(notBank)
  const { col, mapping, fallback, saved, remember } = columns(first, data, input, home)
  const used = new Set(Object.values(col))
  const unusedColumns = first.filter((name, i) => !used.has(i) &&
    /^(type|transactiontype|paymenttype|sign|flow|drcr|crdr|dc|debitcredit|creditdebit|creditdebitindicator|sollhaben|buchungsart)$/i
      .test(name.replace(/[\s/_-]/g, '')))
  const directionWarning = unusedColumns.length
    ? 'Check which payments came in and which went out because Money doesn’t use ' +
      unusedColumns.map(name => '“' + name + '”').join(' or ') + '.'
    : ''
  const rows = data.map((row, i) => {
    const record = i + 2
    if (row.length !== first.length) throw new Error(`Check the number of columns in CSV row ${record}. Quote amounts that contain the separator.`)
    const debit = row[col.debit], credit = row[col.credit]
    if (col.amount < 0 && !!debit === !!credit) throw new Error(`Fill in either Debit or Credit on CSV row ${record}.`)
    const raw = row[col.amount] ?? (debit || credit)!
    const direction = debit ? 'out' : credit ? 'in' : row[col.direction]?.toLowerCase() || (raw.startsWith('-') ? 'out' : 'in')
    if ((raw.startsWith('-') && direction !== 'out') || (raw.startsWith('+') && direction !== 'in') ||
        (row[col.direction] && row[col.direction]!.toLowerCase() !== direction))
      throw new Error(`The sign and direction disagree on CSV row ${record}.`)
    return { row, record, raw, direction }
  })
  // Test conventions across the whole file before removing even one thousands separator.
  let dates: Order[] = ['ymd', 'dmy', 'mdy']
  let formats: Decimal[] = input.decimal ? [input.decimal] : ['dot', 'comma']
  for (const { row, record, raw } of rows) {
    dates = dates.filter(order => parseDay(row[col.date]!, order))
    if (!dates.length || (input.dateOrder && !dates.includes(input.dateOrder)))
      throw new Error(`Row ${record} has an invalid date. Use the same date order and four-digit years throughout.`)
    formats = formats.filter(format => parseAmount(raw, format))
    if (!formats.length) throw new Error(`Row ${record} has an invalid amount. Use one number format throughout the file.`)
  }
  // Saved answers can fill the preview. A write must carry the choices the member reviewed.
  const defaults = input.command === 'preview' ? saved : {}
  const dateOrder = input.dateOrder ?? (dates.length === 1 ? dates[0] : defaults.dateOrder)
  if (!dateOrder || !dates.includes(dateOrder))
    throw new FormatQuestion('dateOrder', 'Does the day or the month come first in these dates?')
  const integers = rows.every(({ raw }) => /^[+-]?\d+$/.test(raw))
  if (!integers && formats.length > 1) throw new FormatQuestion('decimal', 'Does this file use a dot or a comma for decimal places?')
  const format = formats[0]!
  if (rows.some(({ row }) => !row[col.currency]) && !currencyCodes.includes(fallback ?? ''))
    throw new FormatQuestion('currency', input.currency ? 'Choose a currency code such as EUR, USD or JPY.' : 'Which currency is this account in?')
  const signed = col.amount >= 0 && rows.every(({ row }) => !row[col.direction] && !row[col.kind])
  const positiveOnly = rows.every(({ raw }) => !raw.startsWith('-'))
  const negativeOnly = rows.every(({ raw }) => raw.startsWith('-'))
  const signMix = positiveOnly ? 'positive' : negativeOnly ? 'negative' : 'mixed'
  let positive = input.positive
  let directionQuestion: Question | undefined
  let directionLabel: string | undefined
  if (signed) {
    // Bank deposits and card purchases can share headings and both be positive.
    if (!positive && defaults.signMix === signMix && (defaults.positive === 'in' || defaults.positive === 'out'))
      positive = defaults.positive
    const sign = negativeOnly ? 'negative' : 'positive'
    const question = new FormatQuestion('positive', `Are ${sign} amounts purchases (money out) or money in?`)
    question.details.negativeOnly = negativeOnly
    const examples = positiveOnly || negativeOnly ? rows.slice(0, 2)
      : [rows.find(r => !r.raw.startsWith('-'))!, rows.find(r => r.raw.startsWith('-'))!]
    question.details.examples = examples.map(({ row, raw }) => ({
      name: row[col.party] || row[col.note] || row[col.date]!,
      amount: raw.replace(/^-/, '−'), currency: row[col.currency] || fallback || '',
    }))
    if (!positive) throw question
    directionQuestion = question.details
    const incoming = negativeOnly ? positive === 'out' : positive === 'in'
    directionLabel = (negativeOnly ? 'Negative' : 'Positive') + ' amounts are ' + (incoming ? 'money in' : 'money out')
  }
  const refunds = new Set(input.refunds?.split(',').map(Number))
  const transfers = new Set(input.transfers?.split(',').map(Number))
  if (!signed && (input.positive || refunds.size || transfers.size))
    throw new Error('The file already specifies the direction of the payments.')
  if ([...refunds, ...transfers].some(n => n < 2 || n > rows.length + 1 || (refunds.has(n) && transfers.has(n))))
    throw new Error('Choose a refund or transfer only once per row. Check the preview and row numbers.')
  function provenDirection() {
    // Separate debit and credit columns can use positive numbers for both.
    // Only carry a sign rule forward if the explicit directions agree.
    const rules = new Set<Fields['direction']>()
    for (const { row, raw, direction } of rows) {
      if (col.amount >= 0 && !row[col.direction] && !/^(income|spending)$/i.test(row[col.kind] ?? '')) continue
      const positiveIn = raw.startsWith('-') ? direction === 'out' : direction === 'in'
      rules.add(positiveIn ? 'in' : 'out')
    }
    return rules.size === 1 ? [...rules][0] : undefined
  }
  return {
    dateOrder, canChangeDateOrder: dates.length > 1, decimal: integers ? 'whole numbers' : format,
    unusedColumns, directionWarning, positiveOnly, negativeOnly, signed, positive, directionQuestion, directionLabel,
    suggestCategories: input.suggestCategories, mapping, fallback, headers: first,
    remember: () => remember(dateOrder, positive ?? provenDirection(), signMix),
    keep: input.keep?.split(',').map(Number) ?? [], skip: input.skip?.split(',').map(Number) ?? [],
    rows: rows.map(({ row, record, raw, direction }) => {
      const cell = (index: number) => row[col.moneyId] ? unescapeCell(row[index] ?? '') : row[index] ?? ''
      try {
        const day = parseDay(row[col.date]!, dateOrder)!
        const reverse = (value: string) => value === 'in' ? 'out' : 'in'
        const normal = positive === 'out' ? reverse(direction) : direction as Add['direction']
        const refund = refunds.has(record)
        // Only a card file listing every amount as a positive purchase needs this correction.
        const flip = refund && positiveOnly && positive === 'out'
        const kind = refund ? 'refund' : transfers.has(record) ? 'transfer' : row[col.kind]?.toLowerCase() || undefined
        const item = fields({ day, direction: flip ? reverse(normal) : normal, amount: parseAmount(raw, format)!,
          currency: row[col.currency] || fallback, kind: kind as Add['kind'],
          status: (row[col.status]?.toLowerCase() || undefined) as Add['status'],
          category: cell(col.category), party: cell(col.party), note: cell(col.note) }, day)
        const source = row[col.bankId] ? 'bank:' + hash([row[col.bankId]!, item.currency, item.direction, item.amountMinor, item.status])
          : row[col.moneyId] ? 'money:' + row[col.moneyId] : fingerprint(item)
        return { record, item, source }
      } catch (error) {
        throw new Error(`CSV row ${record}: ${(error as Error).message}`)
      }
    }),
  }
}

export type Batch = ReturnType<typeof parseCsv>

type Saved = Entry & { source: string | null }

type BankRow = Batch['rows'][number]
type Match = { match: Entry, exact: boolean }
const offsets = [0, -1, 1, -2, 2, -3, 3]
const shop = (name: string) => name.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
const key = (item: Fields, day = item.day) =>
  [day, item.currency, item.direction, item.amountMinor, item.status].join(':')

function similar(a: string, b: string) {
  return !!a && !!b && (a.includes(b) || b.includes(a))
}

function matches(batch: Batch, existing: Saved[]) {
  const found = new Map<number, Match>()
  pair(batch.rows, existing.filter(entry => !entry.trashed), found)
  if (found.size < batch.rows.length)
    pair(batch.rows.filter(row => !found.has(row.record)), existing.filter(entry => entry.trashed), found)
  return found
}

// Reserve strong matches across the entire file first. A saved payment can cover just one row.
function pair(rows: BankRow[], existing: Saved[], found: Map<number, Match>) {
  if (!existing.length) return
  const days = new Map<string, Saved[]>()
  const buckets = new Map<string, Saved[]>()
  const owner = new Map<Saved, BankRow>()
  const names = new Map(existing.map(entry => [entry, shop(entry.party)]))
  function index(index: Map<string, Saved[]>, key: string, entry: Saved) {
    const group = index.get(key) ?? []
    group.push(entry)
    index.set(key, group)
  }
  for (const entry of existing) {
    if (entry.source) index(buckets, entry.source, entry)
    index(buckets, 'money:' + entry.id, entry)
    index(buckets, 'all:' + fingerprint(entry), entry)
    index(buckets, key(entry) + ':' + names.get(entry), entry)
    index(buckets, key(entry), entry)
    index(days, key(entry), entry)
  }
  const candidates = rows.map(row => ({
    row, name: shop(row.item.party), dates: offsets.map(offset =>
      key(row.item, offset ? localDay(row.item.day + 'T12:00:00', offset) : row.item.day)),
  }))
  const dates = new Map(candidates.map(({ row, dates }) => [row, dates]))
  function assign(row: BankRow, saved: Saved) {
    owner.set(saved, row)
    const { source, ...match } = saved
    const differentIds = source?.startsWith('bank:') && row.source.startsWith('bank:') && source !== row.source
    const sameName = source === row.source || !saved.party || similar(names.get(saved)!, shop(row.item.party))
    found.set(row.record, { match, exact: key(match) === key(row.item) && sameName && !differentIds })
  }
  function reserve(lookup: (candidate: typeof candidates[number]) => string, preferShop = false) {
    for (const candidate of candidates) {
      const { row, name } = candidate
      if (found.has(row.record)) continue
      const group = buckets.get(lookup(candidate))
      if (!group) continue
      while (group.length && owner.has(group.at(-1)!)) group.pop()
      const entry = preferShop ? group.find(item => !owner.has(item) && similar(names.get(item)!, name)) : group.pop()
      if (entry) assign(row, entry)
    }
  }
  reserve(({ row }) => row.source)
  reserve(({ row }) => 'all:' + fingerprint(row.item))
  for (const i of offsets.keys()) reserve(({ name, dates }) => dates[i] + ':' + name)
  for (const i of offsets.keys()) reserve(({ dates }) => dates[i]!, true)
  for (const i of offsets.keys()) reserve(({ dates }) => dates[i]!)

  // A later bank date may have just one candidate already claimed by a more
  // flexible row. Follow the shortest chain to a free payment and reassign it.
  function augment(start: BankRow) {
    const queue = [start]
    const seen = new Set<string>()
    const via = new Map<BankRow, { row: BankRow, saved: Saved }>()
    for (const row of queue) {
      for (const date of dates.get(row)!) {
        if (seen.has(date)) continue
        seen.add(date)
        for (const saved of days.get(date) ?? []) {
          const previous = owner.get(saved)
          if (previous) {
            // An overlapping export can contain the very same bank rows. Do
            // not move those confirmed sources to a different payment.
            if (previous.source === saved.source || previous.source === 'money:' + saved.id) continue
            via.set(previous, { row, saved })
            queue.push(previous)
            continue
          }
          let step: { row: BankRow, saved: Saved } | undefined = { row, saved }
          while (step) {
            assign(step.row, step.saved)
            step = via.get(step.row)
          }
          return
        }
      }
    }
  }
  for (const row of rows) if (!found.has(row.record)) augment(row)
}

export function preview(batch: Batch, existing: Saved[]) {
  const found = matches(batch, existing)
  const categories = new Map<string, string>()
  for (const row of existing) {
    if (row.party && row.category && !row.trashed) categories.set(row.party.toLowerCase(), row.category)
  }
  const keep = new Set(batch.keep), skip = new Set(batch.skip)
  const rows = batch.rows.map(({ record, item }) => {
    const pair = found.get(record)
    const kept = pair && keep.delete(record)
    const skipped = pair && !kept && skip.delete(record)
    const undecided = !!pair && !pair.exact && !kept && !skipped
    const suggestion = !item.category && categories.get((item.party || item.note).toLowerCase()) || ''
    return { record, ...item, suggestion, category: batch.suggestCategories && suggestion || item.category,
      duplicate: !!pair, match: pair?.match, exact: !!pair?.exact, undecided,
      skip: !!skipped || (!!pair?.exact && !kept) }
  })
  if (keep.size || skip.size) throw new Error('Choose keep or skip only once per matched row. Check the preview and row numbers.')
  const duplicates = rows.filter(row => row.duplicate).length
  const skipped = rows.filter(row => row.skip).length
  const pending = rows.filter(row => row.undecided).map(row => row.record)
  const inCount = rows.filter(row => row.direction === 'in').length
  // Keep choices can change after the member has checked these rows, but the matches cannot.
  const review = createHash('sha256').update(JSON.stringify([batch.rows, rows.map(row => [row.match, row.suggestion])])).digest('hex')
  return { review, dateOrder: batch.dateOrder, canChangeDateOrder: batch.canChangeDateOrder, decimal: batch.decimal,
    unusedColumns: batch.unusedColumns, directionWarning: batch.directionWarning,
    positive: batch.positive, directionQuestion: batch.directionQuestion, directionLabel: batch.directionLabel,
    positiveOnly: batch.positiveOnly, negativeOnly: batch.negativeOnly, signed: batch.signed,
    mapping: batch.mapping, fallback: batch.fallback, headers: batch.headers,
    inCount, outCount: rows.length - inCount, rows, duplicates, skipped, pending, newEntries: rows.length - skipped - pending.length }
}

function quote(cell: string) {
  // Neutralize spreadsheet formulas. Double the prefix on literal leading apostrophes.
  return '"' + cell.replace(/^(['=+@-])/, "'$1").replaceAll('"', '""') + '"'
}

export function asCsv(rows: Entry[]) {
  const header = 'day,amount,currency,direction,kind,category,party,note,status,money_id'
  return [header, ...rows.map(item => [item.day, item.amount, item.currency,
    item.direction, item.kind, item.category, item.party, item.note, item.status, item.id].map(quote).join(',')), ''].join('\r\n')
}
