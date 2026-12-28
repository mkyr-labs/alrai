import { label, localDay, terms } from '@alrai/kit'
import { itemWords, matchesProperty } from './items.ts'
import { locales, lookupText, period, receiptDescription, selectVersions, spelledCount } from './dates.ts'
import { statements } from './statements.ts'
import type { Context, Fact, Observation, Query } from './types.ts'

const units: Record<string, string> = { '£': 'GBP', '€': 'EUR', '$': 'USD' }
const codes = new Set(Intl.supportedValuesOf('currency'))
const common = new Set(['USD', 'EUR', 'GBP', 'CHF'])

const names = new Intl.DisplayNames('en', { type: 'currency' })
const currencyNames = new Map<string, string>()
for (const code of codes) {
  const name = names.of(code)?.toLowerCase()
  if (name && name !== code.toLowerCase()) {
    currencyNames.set(name, code)
    currencyNames.set(name + 's', code)
  }
}

// Learn currency nouns and their actual plurals from the calendar locales.
function unitNames(locale: string, code: string) {
  const format = new Intl.NumberFormat(locale, { style: 'currency', currency: code,
    currencyDisplay: 'name', minimumFractionDigits: 0, maximumFractionDigits: 0 })
  return [1, 2].map(n => format.formatToParts(n).find(p => p.type === 'currency')!.value.toLowerCase().replaceAll('-', ' '))
}
const qualifiers = new Map<string, Set<string>>()
for (const code of common) for (const locale of locales) {
  for (const name of unitNames(locale, code)) {
    const prefix = ['en', 'de', 'nl'].includes(locale)
    const noun = name.split(' ').at(prefix ? -1 : 0)!
    currencyNames.set(name, code)
    currencyNames.set(noun, code)
    if (!prefix && noun !== name) {
      const languages = qualifiers.get(noun) ?? new Set<string>()
      languages.add(locale)
      qualifiers.set(noun, languages)
    }
  }
}

function namedCurrency(word: string, next?: string) {
  const first = word.toLowerCase()
  if (next) {
    // Check full names before short forms. Only load the remaining
    // names when a noun could have a qualifier ("dólares canadienses").
    const phrase = first + ' ' + next.toLowerCase()
    if (currencyNames.has(phrase)) return currencyNames.get(phrase)
    for (const locale of qualifiers.get(first) ?? []) {
      for (const code of codes) for (const name of unitNames(locale, code)) {
        if (name.startsWith(first + ' ')) currencyNames.set(name, code)
      }
    }
    qualifiers.delete(first)
    const full = currencyNames.get(phrase)
    if (full) return full
  }
  if (/^reais$/i.test(word)) return 'BRL'
  return currencyNames.get(first)
}

// Never split R$ or A$ into a word and a US dollar sign. Only build
// the wider symbol index if we encounter a nonstandard symbol.
const symbols = new Map<string, string>()
function symbolCurrency(symbol: string) {
  if (units[symbol]) return units[symbol]
  if (!symbols.size) for (const locale of locales) for (const code of codes) {
    const format = new Intl.NumberFormat(locale, { style: 'currency', currency: code })
    const part = format.formatToParts(1).find(p => p.type === 'currency')
    if (part && /\p{Sc}/u.test(part.value)) symbols.set(part.value, code)
  }
  return symbols.get(symbol)
}

// A standalone clarification must contain only the unit, not another
// fact that would be discarded when completing the receipt.
export function currencyReply(text: string, known: ReadonlySet<string>) {
  const unit = text.trim().replace(/^(?:it (?:was|is) |it's )?(?:in )?/i, '').replace(/[.!]$/, '').trim()
  const code = unit.toUpperCase()
  if (/\p{Sc}/u.test(unit)) return symbolCurrency(unit)
  if (codes.has(code) && (unit === code || common.has(code) || known.has(code))) return code
  const local = [...known].filter(code => codes.has(code) &&
    names.of(code)?.toLowerCase().split(' ').at(-1) === unit.toLowerCase().replace(/s$/, ''))
  return local.length === 1 ? local[0] : namedCurrency(unit)
}

export function currencies(text: string, known?: ReadonlySet<string>, suggested?: string) {
  // ALL, TOP and TRY are valid ISO codes. In lowercase require a
  // familiar or labelled code next to the amount.
  const found = new Set<string>()
  for (const [raw] of text.matchAll(/\b[A-Z]{3}\b|(?<=\d\s*)[a-zA-Z]{3}\b|\b[a-zA-Z]{3}(?=\s*\d)/g)) {
    const code = raw.toUpperCase()
    if (codes.has(code) && (raw === code || common.has(code) || known?.has(code) || code === suggested)) found.add(code)
  }
  for (const [symbol] of text.matchAll(/(?<!\p{L})\p{L}{1,2}\p{Sc}|\p{Sc}(?:\p{L}{1,2}(?!\p{L}))?/gu)) {
    const code = symbolCurrency(symbol)
    if (code) found.add(code)
  }
  // A comma can separate the amount from a short clause ("500, in pounds").
  for (const [phrase, first, second] of text.matchAll(/\d[\d.,]*\s+(\p{L}+)(?:[ -](\p{L}+))?/gu)) {
    const unit = namedCurrency(first!, second) ?? (second && /,\s/.test(phrase) ? namedCurrency(second) : undefined)
    if (unit) found.add(unit)
  }
  return [...found]
}

// An unfamiliar lowercase ISO code or an unrecognised symbol is a
// reason to leave the unit open, never to substitute the main currency.
export function possibleCurrency(text: string) {
  return /\p{Sc}/u.test(text) || currencies(text, codes).length > 0
}

// A currency label may span a main clause and a separate exception.
// Only an explicit majority in the member's own words disambiguates
// multiple codes without a selected ISO field.
export function majorityCurrency(text: string) {
  const clauses = text.split(/[,;]/)
  const stated = clauses.flatMap(c => {
    const unit = c.match(/\b(?:most of my [\p{L} ]+ is|my [\p{L} ]+ is mostly(?: in)?)\s+([\p{L}]+)[.!]?\s*$/iu)?.[1]
    return unit ? [currencyReply(unit, new Set())] : []
  })
  if (stated.length === 1) return stated[0]
}

export function quotedCurrency(pages: Context['pages'], about: unknown, source: string, code: string) {
  if (!code || /\d/.test(source) || !currencies(source).includes(code) || !itemWords(source, code).length) return false
  return pages.some(p => p.address === about && statements(p.text).some(s => s.source === source))
}

export function currencyFor(facts: Fact[], pages: Context['pages'] = []) {
  for (const f of facts) {
    if (f.kind === 'currency' && f.currency) return f.currency
    // Older extractions called an explicit majority a preference.
    if (f.kind === 'preference' && terms(f.key.replaceAll('_', ' ')).includes('currency')) {
      const stated = majorityCurrency(f.text)
      if (stated) return stated
    }
  }
  // Only a dedicated Map field is self-describing. Free prose needs
  // a currency label, never a count of the member's past payments.
  const fields = pages.flatMap(p => statements(p.text).flatMap(({ source }) => {
    const value = source.match(/^(?:[-*•]\s+)?(?:Main )?currency:\s*([A-Z]{3})[.!]?$/i)?.[1]
    return value ? currencies(value.toUpperCase()) : []
  }))
  const choices = new Set(fields)
  return choices.size === 1 ? fields[0]! : ''
}

export const usualCurrencyNote = ' (your usual currency)'

// Parse punctuation, never the meaning of the surrounding sentence. Canonical
// integer strings survive both SQLite and JSON without any precision loss.
export function minor(input: string) {
  const value = input.replace(/[£€$\s]/g, '')
  if (!/^(?:\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]\d{1,2})?$/.test(value) || value.length > 30) return
  const fraction = value.match(/[.,](\d{1,2})$/)?.[1] ?? ''
  const whole = (fraction ? value.slice(0, -fraction.length - 1) : value).replace(/[.,]/g, '')
  return BigInt(whole + fraction.padEnd(2, '0')).toString()
}

export function numbers(text: string) {
  return [...text.matchAll(/\d+(?:[.,]\d+)*/g)].map(m => {
    const suffix = text.slice(m.index + m[0].length)
    const unit = suffix.match(/^(?:\s*(%|(?:mm|cm|km|kg|mg|ml|gb|mb|pm|am)\b)|([\p{L}]+))/iu)
    return { raw: m[0], index: m.index, amount: minor(m[0]), unit: (unit?.[1] ?? unit?.[2] ?? '').toLowerCase() }
  })
}

export function display(amount: string | bigint, currency = ''): string {
  const symbol = Object.keys(units).find(u => units[u] === currency) ?? (currency ? currency + ' ' : '')
  if (BigInt(amount) < 0n) return '−' + display(-BigInt(amount), currency)
  const cents = BigInt(amount)
  return symbol + (cents / 100n).toLocaleString('en-GB') + (cents % 100n ? '.' + String(cents % 100n).padStart(2, '0') : '')
}

export function measureText(f: Pick<Fact, 'text' | 'amount' | 'currency'>, fallback: string) {
  const currency = f.currency || fallback
  if (!f.amount || !currency || currencies(f.text).length) return f.text
  const value = numbers(f.text).find(v => v.amount === f.amount && !v.unit)
  return value ? f.text.replace(value.raw, display(f.amount, currency)) : f.text
}

export function sameAmount(fact: Pick<Fact, 'amount' | 'currency'>, text: string) {
  const units = currencies(text)
  if (!fact.amount || units.length && fact.currency && !units.includes(fact.currency)) return false
  const amounts = numbers(text.replace(/\b\d{4}-\d\d-\d\d\b/g, '')).filter(n => !n.unit).map(n => n.amount)
  const amount = fact.amount.replace(/^-/, '')
  return amounts.includes(amount)
}

export const financeNotice = 'For totals, use the Money plugin.'
export const unknownPrice = 'I don’t have a confirmed price for that.'

const translations = {
  de: {
    choose: 'Welche Zahlung meinst du?',
    pending: 'Freigabe ausstehend',
    waiting: 'warten noch auf deine Antwort.',
    heading: 'Gespeicherte Zahlungen', none: 'Keine passenden Zahlungen gefunden.', unknown: 'Währung unbekannt',
    income: 'Von', expense: 'An', refund: 'Erstattung von', returned: 'Erstattung an',
    total: 'Für Summen nutze das Money-Plugin.',
    price: 'Dafür habe ich keinen bestätigten Preis.'
  },
  es: {
    choose: '¿A qué pago te refieres?',
    pending: 'Pendiente de aprobación',
    waiting: 'más pendientes de tu respuesta.',
    heading: 'Pagos que recuerdo', none: 'No recuerdo ningún pago que coincida.', unknown: 'moneda desconocida',
    income: 'Recibido de', expense: 'Pagado a', refund: 'Reembolso de', returned: 'Reembolso a',
    total: 'Para calcular los totales, usa el plugin Money.',
    price: 'No tengo un precio confirmado.'
  },
  nl: {
    choose: 'Welke betaling bedoel je?',
    pending: 'Wacht op goedkeuring',
    waiting: 'wachten nog op je antwoord.',
    heading: 'Betalingen die ik onthouden heb', none: 'Ik heb geen bijpassende betalingen gevonden.', unknown: 'valuta onbekend',
    income: 'Ontvangen van', expense: 'Betaald aan', refund: 'Teruggekregen van', returned: 'Terugbetaald aan',
    total: 'Gebruik de Money-plugin voor totalen.',
    price: 'Ik heb daar geen bevestigde prijs voor.'
  },
  fr: {
    choose: 'De quel paiement s’agit-il ?',
    pending: 'En attente d’approbation',
    waiting: 'en attente de ta réponse.',
    heading: 'Paiements mémorisés', none: 'Aucun paiement correspondant.', unknown: 'devise inconnue',
    income: 'Reçu de', expense: 'Payé à', refund: 'Remboursement de', returned: 'Remboursement à',
    total: 'Pour les totaux, utilise le plugin Money.',
    price: 'Je n’ai pas de tarif confirmé.'
  },
  pt: {
    choose: 'A que pagamento te referes?',
    pending: 'Aguardando aprovação',
    waiting: 'a aguardar a tua resposta.',
    heading: 'Pagamentos registados', none: 'Nenhum pagamento correspondente.', unknown: 'moeda desconhecida',
    income: 'Recebido de', expense: 'Pago a', refund: 'Reembolso de', returned: 'Reembolso a',
    total: 'Para os totais, usa o plugin Money.',
    price: 'Não tenho um preço confirmado.'
  }
}
const translation = (q: Query) => q.language && Object.hasOwn(translations, q.language)
  ? translations[q.language as keyof typeof translations] : undefined

function* figures(text: string) {
  for (const [raw] of text.matchAll(/(?:(?:[£€$]|\b[A-Z]{3})\s*)?\d+(?:[.,]\d+)*(?:\s*(?:[£€$]|[A-Z]{3}\b))?/gi)) {
    const currency = currencies(raw)[0]
    const amount = numbers(raw)[0]?.amount
    if (currency && amount) yield { currency, amount, raw }
  }
}

// Approval is an explicit correction. Prefer one currency-marked amount.
// Without a currency, allow the original quantity alongside the payment
// (e.g. "180 for 3 sessions"). Never guess between competing amounts.
export function editedAmount(fact: Fact, line: string) {
  const stripDates = (text: string) => text.replace(/\b\d{4}-\d\d-\d\d\b/g, '')
  const text = stripDates(line)
  const codes = currencies(text)
  const marked = [...figures(text)]
  const values = numbers(text).filter(v => !v.unit && v.amount)
  const original = fact.amount?.replace(/^-/, '')
  const previous = numbers(stripDates(fact.text)).filter(v => v.amount !== original)
  const candidates = values.filter(v => !previous.some(other => other.amount === v.amount))
  const possible = marked.length ? marked.filter(v => !previous.some(other => other.amount === v.amount)) :
    values.length === 1 ? values : candidates
  const amount = possible[0]?.amount
  if (codes.length > 1 || possible.length !== 1 || !amount) {
    throw new Error('Enter one clear payment amount and currency before accepting.')
  }
  return { amount: fact.amount?.startsWith('-') ? '-' + amount : amount, currency: codes[0] ?? fact.currency ?? null }
}

// Learn the local spelling of "/hour" and "per hour" from the same
// locales as the calendar. A bare calendar noun isn't a billing unit.
const durations = ['hour', 'day', 'week', 'month', 'year']
const aliases = new Map<string, string>()
aliases.set('an hour', 'hour')
for (const unit of durations) aliases.set('a ' + unit, unit)
for (const locale of locales) {
  const name = (unit: string, unitDisplay: 'long' | 'narrow' = 'long') =>
    new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay }).format(1).toLowerCase()
  for (const unit of durations) {
    const suffix = name('liter-per-' + unit).slice(name('liter').length).trim()
    if (suffix) aliases.set(suffix, unit)
    for (const style of ['long', 'narrow'] as const) aliases.set('/' + name(unit, style).slice(1).trim(), unit)
  }
}
function duration(text: string) {
  const normalized = ' ' + text.toLowerCase().replace(/\s*\/\s*/g, ' /').replace(/[^\p{L}’/]+/gu, ' ') + ' '
  for (const [phrase, unit] of aliases) if (normalized.includes(' ' + phrase + ' ')) return unit
  return qualifier(text)?.slice(0, -2)
}

// Legacy agreements and member edits may have only the approved text.
// Don't infer an amount from a date, percentage or competing figures.
export function debtTerms(f: Pick<Fact, 'text' | 'amount' | 'currency'>) {
  // A delay before a one-off payment ("in a week") isn't a billing unit.
  if (duration(f.text.replace(/\bin (?:a|an) \p{L}+\b/giu, ''))) return
  const body = f.text.replace(/\b\d{4}-\d\d-\d\d\b/g, '')
  const codes = currencies(body)
  if (codes.length > 1) return
  const marked = [...figures(body)]
  const values = marked.length ? marked : numbers(body).filter(n => n.amount && !n.unit)
  const amount = f.amount ?? (values.length === 1 ? values[0]!.amount : null)
  if (amount && BigInt(amount) > 0n) return { amount, currency: f.currency ?? codes[0] }
}

// Older markers omit unit entirely. Keep an explicit modifier (e.g.
// yearly) as a qualifier, never infer a frequency from a calendar noun.
function qualifier(text: string) {
  return terms(text).find(w => w.endsWith('ly') && durations.includes(w.slice(0, -2)))
}

export function withoutParty(message: string, party?: string | null) {
  if (!party) return message
  const index = message.toLowerCase().indexOf(party.toLowerCase())
  return index < 0 ? message : message.slice(0, index) + message.slice(index + party.length)
}

type Receipt = Pick<Fact, 'person' | 'text' | 'amount' | 'flow' | 'validFrom'>

function isRefund(f: Receipt) {
  return f.flow === 'refund' || !!f.amount?.startsWith('-')
}

// Legacy providers can reply in prose without identifying a refund.
const refundWord = /\b(?:refund\w*|back|zurück|erstattung\w*|rembours\w*)\b/iu

// A provider may give a figure instead of the payment lookup marker.
// Check for a new monetary amount, never an unrelated time, date or count.
export function possibleTotal(question: string, draft: string, facts: Context['facts'], at: string) {
  // Don't mistake an estimate or a writing task for a payment question.
  // Look for a period, a named party or receipts cited in the answer.
  const range = period(question, at, true)
  const payments = facts.filter(f => f.kind === 'payment' &&
    (!range?.from || localDay(f.validFrom) >= range.from) && (!range?.until || localDay(f.validFrom) <= range.until))
  if (!range && !payments.some(f => f.person && question.toLowerCase().includes(f.person.toLowerCase()) ||
    f.amount && sameAmount(f, draft))) return false
  for (const { currency, amount } of figures(draft)) {
    if (numbers(question).some(n => n.amount === amount)) continue
    if (facts.some(f => f.amount === amount || numbers(f.text).some(n => n.amount === amount))) continue
    const flows = payments.filter(f => f.currency === currency).map(f => f.flow)
    if (new Set(flows).size < flows.length) return true
  }
  return false
}

function namesParty(text: string, name: string) {
  const tokens = (s: string) => ' ' + s.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ') + ' '
  return tokens(text).includes(tokens(name))
}

// A near match is not proof of a price. Check unsupported monetary
// claims against their source, even if the provider skipped its marker.
export function verifyAmount(message: string, draft: string, versions: Fact[], at: string, pages: Context['pages']) {
  if (/\b(?:should|could) I (?:charge|price)\b/i.test(message)) return
  const active = selectVersions(versions, at)
  const lines = mapPrices(pages, versions, active)
  const unit = duration(message)
  const differentBasis = (text: string) => {
    const saved = duration(text)
    return !!unit && !!saved && saved !== unit
  }
  const keywords = new Set(itemWords(message))
  const related = (f: Fact) => itemWords(f.text).some(w => keywords.has(w))
  const source = numbers(message)
  const bare = !currencies(message).length && !/[?？]/.test(message) && !currencyFor(active)
  let reply = draft
  for (const { currency, amount, raw } of figures(draft)) {
    if (source.some(v => !v.unit && v.amount === amount)) {
      // Do not put an invented unit on the member's own bare amount.
      if (bare && !lines.some(l => sameAmount({ amount, currency }, l.text) && currencies(l.text).includes(currency) &&
          itemWords(l.text).some(w => keywords.has(w)))) {
        reply = reply.replace(raw, raw.replace(/[£€$]|\b[A-Z]{3}\b/gi,
          token => (units[token] ?? token.toUpperCase()) === currency ? '' : token).trim())
      }
      continue
    }
    const map = lines.map(l => l.text).filter(text => sameAmount({ amount, currency }, text) &&
      itemWords(text).some(w => keywords.has(w)))
    const cited = active.filter(f => f.amount?.replace(/^-/, '') === amount && f.currency === currency && related(f))
    const prices = [...map, ...cited.filter(f => f.kind === 'rate').map(f => f.text)]
    if (prices.length) {
      if (prices.every(differentBasis)) return unknownPrice
      continue
    }
    if (cited.some(f => !isRefund(f))) continue
    if (versions.some(f => f.kind === 'rate' && f.amount === amount && f.currency === currency &&
        related(f) && differentBasis(f.text))) return unknownPrice
    const old = versions.find(f => f.kind === 'payment' && f.replacedBy && f.amount === amount && f.currency === currency &&
      related(f) && (!f.person || namesParty(message, f.person)))
    if (old) {
      const current = active.find(f => f.kind === 'payment' && f.person === old.person && f.flow === old.flow)
      return current ? answerFromMemory({ operation: old.flow === 'income' ? 'income' : 'expense',
        subject: current.person ?? '', scope: 'party' }, versions, at, message, '')?.answer : 'That payment was corrected.'
    }
    // A pending receipt is corrected in place. There is no superseded
    // amount to look up. Only check a direct answer naming the same payer.
    const corrected = active.filter(f => f.corrected && f.kind === 'payment' && !isRefund(f) &&
      f.person && f.currency === currency && namesParty(message, f.person) && namesParty(draft, f.person))
    if (corrected.length === 1 && corrected[0] && !source.length && /[?？]/.test(message)) {
      const current = corrected[0]
      return answerFromMemory({ operation: current.flow === 'income' ? 'income' : 'expense',
        subject: current.person!, scope: 'party' }, versions, at, message, '')?.answer
    }
    if (refundWord.test(message)) continue
    // A provider can also explicitly cite a refund as its only source,
    // even when an older receipt has no structured payment direction.
    const inferred = /\b(?:based on|going by|from) (?:\w+ ){0,2}refund\b/i.test(draft)
    if (!inferred && refundWord.test(draft)) continue
    const refunds = active.filter(f => isRefund(f) &&
      f.amount?.replace(/^-/, '') === amount && f.currency === currency)
    if (refunds.some(f => f.person && draft.toLowerCase().includes(f.person.toLowerCase()))) continue
    // Older providers omit [DRAFT]. A direct price assertion is different
    // from a caption with an opening exclamation or a letter's salutation.
    const addressed = /^[^\n!]+!\s|^\p{Lu}\p{L}* \p{Lu}[\p{L}’-]*,/u.test(draft)
    if (inferred || refunds.length && !addressed) return unknownPrice
  }
  if (reply !== draft) return reply
}

// A price can share a sentence with a capacity or other limit. Match
// exactly one cited price and replace only those digits on the card.
export function priceChange(body: string, item: Pick<Observation, 'amount' | 'currency' | 'text' | 'quote' | 'oldLine' | 'key'> & { action?: string }, future: boolean) {
  if (!item.amount) return
  let old = item.oldLine
  if (future && !old) {
    // The old price can be supplied separately from the new price,
    // without an ID for the handwritten offer. Require both the old
    // amount and the full item heading in the member's message.
    const values = numbers(item.quote).filter(n => n.amount && !n.unit && n.amount !== item.amount)
    const names = itemWords(item.quote)
    const offers = statements(body).filter(({ source }) => {
      const heading = source.match(/^([^:\d]+):\s+/)?.[1]
      const words = heading && itemWords(heading)
      return words && words.length && words.every(w => names.includes(w)) &&
        values.length === 1 && [...figures(source)].some(n => n.amount === values[0]!.amount)
    })
    if (item.action !== 'add' && offers.length === 1) old = offers[0]!.source
    if (!old) {
      // A single unpriced heading and its bare amount can also be the
      // previous offer. Require the exact service, not just a shared word.
      const bare = statements(body).filter(({ source }) => {
        const offer = plainOffer(source)
        const heading = offer && itemWords(offer.name)
        return heading && heading.length && heading.every(w => names.includes(w)) &&
          heading.join(' ') === itemWords(item.key.replaceAll('_', ' ')).join(' ')
      })
      if (bare.length === 1) {
        const before = bare[0]!.source
        return { before, currency: item.currency ?? null, text: before.replace(/\d+(?:[.,]\d+)*(?=[.!?]?$)/, display(item.amount)) }
      }
    }
  }
  if (!old) return
  const [picked, second] = [...figures(old)]
  if (!picked || second || item.currency && picked.currency !== item.currency) return
  const hits = statements(body).filter(p => p.source.includes(old.replace(/[.!?]$/, '')) &&
    [...figures(p.source)].length === 1)
  if (hits.length !== 1) return
  const before = hits[0]!.source
  if (!future && !/[,|]/.test(before) || duration(before) !== duration(item.text)) return
  const values = numbers(before).filter(n => n.amount === picked.amount)
  if (values.length !== 1) return
  const raw = values[0]!.raw
  return { before, currency: picked.currency,
    text: before.replace(/\d+(?:[.,]\d+)*/g, n => n === raw ? display(item.amount!) : n) }
}

// A page can mix products, rates, appointments and receipts in one
// paragraph. Only complete, independently verified statements qualify.
type PricePage = Context['pages'][number] & { scheduled?: Map<string, string> }
function mapPrices(pages: PricePage[], versions: Fact[], active: Fact[], overview = false, offers: string[] = []) {
  const recorded = new Set(versions.flatMap(f => statements(f.text)
    .filter(p => f.kind !== 'rate' || f.previousOffer || sameAmount(f, p.source) || f.validFrom > f.created && /^\d/.test(p.source))
    .map(p => p.source)))
  const ratePages = new Set(versions.filter(f => f.kind === 'rate').map(f => f.about))
  const picked = new Set(offers.map(line => line.trim().replace(/[.!;]$/, '')))
  return pages.flatMap(page => {
    const sheet = ratePages.has(page.address) || /(?:^|[:/])(?:prices|products|offers)(?:\/|$)/.test(page.address)
    const parts = statements(page.text)
    // Handwritten menus can name the currency on just the first price.
    // Require adjoining, labelled services with the same billing basis.
    const grouped = new Set<string>()
    const anchors = new Map<string, string>()
    for (const { source, line } of parts) {
      if (recorded.has(source) || !/^[^:\d]+:\s*(?:[£€$]|[A-Z]{3}\s*)?\d/.test(source)) continue
      const unit = basis(source, { operation: 'rate' })
      if (unit && anchors.get(line) === unit) grouped.add(line)
      if (unit && !figures(source).next().done) anchors.set(line, unit)
    }
    return parts.flatMap(({ source, line }) => {
      if (recorded.has(source)) return []
      const successor = versions.find(f => f.previousOffer === source && f.about === page.address)
      if (successor && active.includes(successor)) return []
      const selected = picked.has(source.replace(/[.!;]$/, ''))
      const bare = plainOffer(source)
      // Pack sizes and validity periods are terms, not competing prices.
      if (sheet && /^\d+[-‑]\p{L}+\s+\d+(?:[.,]\d+)?\s*,/u.test(source)) {
        return [{ text: source, about: page.address, selected, menu: true, next: undefined }]
      }
      const own = source.includes(': ') && bare?.name.toLowerCase() === label(page.address).split(' → ').at(-1)?.toLowerCase()
      const menu = grouped.has(line) && (source.includes(': ') && basis(source, { operation: 'rate' }) === anchors.get(line) ||
        /^\D+\d+(?:[.,]\d+)?\s*%/.test(source))
      if (!selected && overview && !sheet && !own && !menu) return []
      // A trailing abbreviated qualifier can look like a sentence break.
      const whole = overview && line.trim().startsWith(source) && /,\s*\p{L}{1,4}\.$/u.test(source)
      const entry = { text: whole ? line.trim() : source, about: page.address, selected, menu, next: page.scheduled?.get(source) ?? successor?.id }
      if (menu || !figures(source).next().done || numbers(source).some(n => !n.unit) && duration(source)) return [entry]
      if (bare && (sheet || selected || own || source.includes(': ') && !overview)) return [entry]
      // An offer can describe a billing basis without quoting a figure.
      // A selected page introduction alone is not a service or a price.
      if (selected && overview && !/[:\d]/.test(source) && basis(source, { operation: 'rate' })) {
        return [{ ...entry, text: label(page.address) + ' — ' + source }]
      }
      return []
    })
  })
}

// Never interpolate the model's prose into an amount. Format the
// stored value and the confirmed billing unit in the requested language.
function basis(line: string, query: Query) {
  const unit = duration(line)
  if (!unit) {
    const phrase = line.match(/\bper\s+\p{L}+/iu)?.[0]
    return phrase && (!query.language || query.language === 'en') ? ' ' + phrase : ''
  }
  const language = locales.includes(query.language ?? '') ? query.language : 'en'
  const name = new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'long' })
    .formatToParts(1).find(p => p.type === 'unit')?.value ?? unit
  return '/' + name
}

function rateLabel(f: Fact, query: Query, currency: string) {
  const line = statements(measureText(f, currency)).find(p => sameAmount(f, p.source))?.source ?? f.text
  const heading = query.scope === 'all' && line.match(/^([\p{L} -]+?)\s+[£€$]?\d/u)?.[1]
  const subject = f.person || (query.scope !== 'all' && query.subject) ||
    (heading && itemWords(heading).join(' ') === itemWords(f.key.replaceAll('_', ' ')).join(' ') && heading) ||
    label(f.about).split(' → ').at(-1)
  const amount = display(f.amount!, f.currency || currency)
  return { text: line, answer: subject + ' — ' + amount + basis(line, query) }
}

// Preserve the product in a short unmarked price line. A bare amount
// needs support from a selected offer, a price sheet or its own heading.
function plainOffer(line: string) {
  const part = line.trim().replace(/[.!;]$/, '')
  const match = part.match(/^(.{1,100}?)\s+(\d+(?:[.,]\d+)*)$/u)
  if (!match || !/\p{L}/u.test(match[1]!) || /[£€$]/.test(match[1]!)) return
  const name = match[1]!.split(/:\s+/).at(-1)!.trim()
  const amount = minor(match[2]!)
  if (!amount || !/\p{L}/u.test(name) || /\d{4}-\d\d-\d\d|\d.*[,;]/.test(name)) return
  return { name, amount }
}

// A price sheet may have an introductory heading and several services
// in one paragraph. Preserve the service and its unit, omit trailing notes.
function offerLabel(line: string, query: Query) {
  const part = line.replace(/[.!;]$/, '')
  const amounts = [...figures(part)]
  const first = amounts.at(0)
  const bare = !first && plainOffer(line)
  if (bare) return numbers(bare.name).length ? line : bare.name + ' — ' + display(bare.amount)
  const unit = duration(part)
  const plain = unit ? numbers(part).filter(n => !n.unit) : []
  const amount = first?.amount ?? (plain.length === 1 ? plain[0]?.amount : undefined)
  if (!amount || amounts.length > 1 || query.scope === 'all' && numbers(part).length > 1) return line
  const value = part.split(/,\s+/).find(s => numbers(s).some(n => n.amount === amount)) ?? part
  const heading = part.split(/\s*[:,]\s*/).filter(x => x && !/\d/.test(x))
  const subject = heading.length ? heading.slice(heading.length > 2 ? 1 : 0).join(' · ') :
    value.split(/[£€$\d]/)[0]!.trim()
  const price = display(amount, first?.currency)
  if (!/\p{L}/u.test(subject) || heading.length > 1 && part.includes('. ')) return line
  let terms = !basis(part, query) && part.match(/,\s*(\d+\s+\p{L}[^,]*)$/u)?.[1]
  if (terms && query.language && locales.includes(query.language)) {
    const minutes = terms.match(/^(\d+)\s*min\.?$/i)
    if (minutes) terms = new Intl.NumberFormat(query.language, { style: 'unit', unit: 'minute', unitDisplay: 'long' }).format(Number(minutes[1]))
  }
  return subject + ' — ' + price + basis(part, query) + (terms ? ', ' + terms : '')
}

function prices(query: Query, facts: Fact[], lines: ReturnType<typeof mapPrices>, message: string, currency: string, future: Fact[]) {
  // A minimum is a negotiating rule, even when labelled as a rate.
  // Keep the property available to direct questions about that rule.
  const rates = facts.filter(f => f.kind === 'rate' && f.amount)
  const rules = rates.filter(f => terms(f.key.replaceAll('_', ' ')).includes('minimum'))
  const asked = new Set(itemWords(message))
  const relevant = rules.filter(f => {
    const selected = query.matches?.includes(f.id) && asked.has('minimum')
    return selected || (asked.has('minimum') || translation(query)) && matchesProperty(f.key, asked)
  })
  // The key is only a name when the member used the same words.
  // Otherwise repeat what they said, so a minimum never looks like a price.
  const minimum = (rule: Fact) => {
    const property = terms(rule.key.replaceAll('_', ' '))
    const name = property.join(' ')
    const words = terms(rule.text)
    return { ids: [rule.id], answer: property.every(w => words.includes(w))
      ? name[0]!.toUpperCase() + name.slice(1) + ' — ' + display(rule.amount!, rule.currency || currency)
      : measureText(rule, currency) }
  }
  if ((!query.scope || query.scope === 'topic') && relevant.length === 1) return minimum(relevant[0]!)
  // Only fold a handwritten price into a fact when the same page,
  // property, unit and amount identify it. Equal prices alone are common.
  const typed = rates.filter(f => !rules.includes(f)).map(f => {
    const property = terms(f.key.replaceAll('_', ' '))
    const matches = lines.filter(l => l.about === f.about && sameAmount(f, l.text) &&
      duration(l.text) === duration(f.text) && property.length && property.every(w => terms(l.text).includes(w)))
    const link = matches.length === 1 ? matches[0] : undefined
    const unit = link && currencies(link.text)[0]
    return { ...rateLabel(f, query, unit || currency), id: f.id, person: f.person, link, next: f.replacedBy ?? link?.next }
  })
  const entries = [
    ...typed,
    ...lines.filter(l => !typed.some(t => t.link === l))
      .map(link => ({ text: link.text, answer: link.menu ? link.text : offerLabel(link.text, query),
        id: '', person: '', link, next: link.next }))
  ]
  const party = query.scope === 'party' && query.subject
  const unit = query.unit ?? duration(message)
  // Validate a single pick against the active typed records first.
  // The model can translate or paraphrase the name of the service.
  const matched = entries.filter(e => e.id && query.matches?.includes(e.id))
  const result = (selected: typeof entries) => {
    if (!selected.length) {
      const picked = query.scope === 'topic' ? rules.filter(f => query.matches?.includes(f.id)) : []
      return picked.length === 1 ? minimum(picked[0]!) : { answer: translation(query)?.price ?? unknownPrice, ids: [] }
    }
    const ids = selected.flatMap(e => e.id ? [e.id] : [])
    const text = [...new Set(selected.map(e => {
      if (query.scope !== 'all' || query.from || !e.next) return e.answer
      const next = future.find(f => f.id === e.next)
      if (!next?.amount) return e.answer
      ids.push(next.id)
      return e.answer + ' (' + display(next.amount, next.currency || currency) + ' from ' + localDay(next.validFrom) + ')'
    }))].join('\n')
    const title = query.language === 'de' ? (selected.length > 1 ? 'Preise' : 'Preis') + ' — ' : ''
    return { answer: title + text, ids }
  }
  const compatible = (entry: typeof entries[number]) => !unit || (duration(entry.text) ?? unit) === unit
  if (query.scope !== 'all' && matched.length === 1) return result(matched.filter(compatible))
  const chosen = entries.filter(e => e.link?.selected)
  if (query.scope === 'topic' && chosen.length === 1 && !basis(query.subject ?? '', query)) return result(chosen.filter(compatible))
  if (/\b(?:should|could) I (?:charge|price)\b/i.test(message)) {
    return { answer: 'What’s included, how long will it take and what would you like to earn per hour?', ids: [] }
  }
  const candidates = entries.filter(e => (!party || (e.person || e.text).toLowerCase().includes(party.toLowerCase())) &&
    compatible(e))
  const topic = query.scope === 'topic' && query.subject
  const words = itemWords(topic || message, [party || '', query.period].join(' ')).filter(w => !qualifier(w))
  const all = query.scope === 'all' || !words.length && (party || unit || /\b(?:prices|rates)\b/i.test(message))
  const exact = candidates.filter(e => {
    const description = itemWords(e.text)
    return words.length && words.every(w => description.some(d => d === w || d.length >= 4 && w.startsWith(d)))
  })
  // A translated subject can retain the original service name even
  // when the other words differ. Only one dated price may match it.
  if (!exact.length && topic && translation(query) && query.from) {
    const linked = candidates.filter(e => e.id && words.some(w => w.length >= 5 && itemWords(e.text).includes(w)))
    if (linked.length === 1) return result(linked)
  }
  const soleParty = party && candidates.length === 1 && !qualifier(message) &&
    (!unit || duration(candidates[0]!.text) === unit)
  return result(all || soleParty ?
    candidates : exact.length ? exact : matched.filter(e => candidates.includes(e)))
}

// Use a quoted count and unit price only when they reconcile with the
// receipt. The stated payment always stands, even with other discounts.
export function orderTerms(f: Pick<Fact, 'text' | 'amount'>) {
  const text = f.text.replace(/\b\d{4}-\d\d-\d\d\b/g, '')
  const values = numbers(text)
  const [count, price, third, fourth, other] = values.filter(v => !v.unit)
  const total = fourth ?? third
  const discount = values.find(v => v.unit === '%')
  if (other || !count || !/^\d{1,9}$/.test(count.raw) || !price?.amount || !total?.amount || total.amount !== f.amount) return
  const fixed = fourth && third?.amount
  if (fixed && discount) return
  const factor = 10000n - BigInt(discount?.amount ?? 0)
  if (BigInt(count.raw) * BigInt(price.amount) * factor !== (BigInt(f.amount) + BigInt(fixed ?? 0)) * 10000n) return
  return { count: count.raw, unit: price.amount, discount: discount?.raw, fixed, item: itemWords(text.slice(count.index, price.index)) }
}

export function answerFromMemory(query: Query, versions: Fact[], at: string, message: string, currency: string,
  pages: PricePage[] = [], open: Receipt[] = []): { answer: string, ids: string[] } | undefined {
  const facts = selectVersions(versions, at, query.until || query.from)
  if (query.operation === 'rate') {
    const future = versions.filter(f => f.kind === 'rate' && f.amount && f.validFrom > at && !f.validUntil)
    const current = prices(query, facts, mapPrices(pages, versions, facts, query.scope === 'all', query.offers), message, currency, future)
    if (query.scope === 'topic' && query.subject && (query.refund || refundWord.test(message))) {
      const words = itemWords(query.subject)
      const returns = facts.filter(f => f.kind === 'payment' && isRefund(f) &&
        words.length && words.every(w => itemWords(f.text).includes(w)))
      if (returns.length) {
        const refund = answerFromMemory({ ...query, operation: 'income', refund: true, matches: returns.map(f => f.id) },
          returns, at, message, currency)
        if (refund?.ids.length) {
          current.answer += '\n' + refund.answer
          current.ids.push(...refund.ids)
        }
      }
    }
    if (query.scope === 'party' && query.subject && !query.from && current.answer !== unknownPrice) {
      for (const f of future) {
        if (f.person?.toLowerCase() !== query.subject.toLowerCase()) continue
        current.answer += '\n' + localDay(f.validFrom) + ' — ' + rateLabel(f, query, currency).answer
        current.ids.push(f.id)
      }
    }
    return current
  }
  if (query.operation === 'percent') {
    const percentages = facts.filter(f => f.kind === 'percent' && f.amount)
    const percent = percentages[0]
    if (percentages.length === 1 && percent?.amount) return { answer: display(percent.amount) + '%', ids: [percent.id] }
    return
  }
  if (query.operation !== 'income' && query.operation !== 'expense') return
  if (query.from === '' || query.until === '') return { answer: 'Which dates should I use?', ids: [] }
  const subject = query.subject?.toLowerCase()
  const topic = query.scope === 'topic'
  const matches = new Set(query.matches)
  const transfers = facts.filter(f => f.kind === 'payment' && f.amount)
  // A short name can be present in approved wording even if the
  // extracted full name was not in the original quote.
  const firstName = subject?.split(' ')[0]
  const shortPick = firstName && firstName !== subject && !facts.some(f =>
    f.person?.toLowerCase().startsWith(firstName + ' ') && f.person.toLowerCase() !== subject) ? firstName : undefined
  const party = (f: Receipt & { id?: string }) => {
    if (!subject || query.scope === 'all') return true
    if (f.person) {
      const name = f.person.toLowerCase()
      if (name === subject || name.startsWith(subject + ' ')) return true
      // A full name can expand a picked first-name-only receipt.
      // Never cross a different known surname, even on a model pick.
      if (name === shortPick && f.id && matches.has(f.id)) return true
      // Only treat an explicit parenthesized name as an alias. Being
      // mentioned elsewhere on someone's receipt isn't sufficient.
      const text = f.text.toLowerCase()
      return text.includes(subject + ' (' + name + ')') || text.includes(name + ' (' + subject + ')')
    }
    const name = terms(subject).join(' ')
    return !!name && (' ' + terms(f.text).join(' ') + ' ').includes(' ' + name + ' ')
  }
  const inPeriod = (f: Receipt) => {
    const day = localDay(f.validFrom)
    return (!query.from || query.from <= day) && (!query.until || query.until >= day)
  }
  // A named payout can settle a prior billing month. Require a link
  // to the actual estimate and the same period in its source text.
  const settled = new Set(versions.filter(f => {
    if (!subject || query.scope !== 'party' || !query.from || query.from === query.until ||
        !f.replacedBy || f.kind !== 'unpaid' || !party(f)) return false
    const bill = period(withoutParty(f.text, f.person), at, true)
    return bill?.from === query.from && bill.until === query.until
  }).map(f => f.replacedBy))
  const dated = transfers.filter(f => inPeriod(f) || settled.has(f.id))
  const refunds = query.refund ?? refundWord.test(message)
  const earnings = query.operation === 'income' && !topic && query.scope !== 'party' && !subject
  // The return flag alone requests only refunds. A pair of verified
  // picks for the same party also requests the original transaction.
  const paired = refunds && query.scope === 'party' && dated.some(f => matches.has(f.id) && party(f) &&
    isRefund(f) && (f.flow === 'refund' ? query.operation === 'expense' : query.operation === 'income'))
  const included = (f: Receipt & { id?: string }) => refunds ? isRefund(f) ||
    !!(paired && f.id && matches.has(f.id) && party(f) && f.flow === query.operation) :
    !((earnings || query.refund === false) && isRefund(f)) &&
    (f.flow === query.operation || query.operation === 'expense' && f.flow === 'refund')
  const direction = dated.filter(included)
  const ids = direction.filter(f => matches.has(f.id))
  const candidates = topic ? direction : direction.filter(party)
  // Use direct evidence for named items even when a classifier missed
  // the ID. A session's ranking must never decide whether a receipt exists.
  const words = itemWords(message, [topic ? '' : subject, query.period].join(' ')).filter(w => !period(w, at)?.from)
  const subjectWords = itemWords(subject || '')
  const wordsFor = translation(query)
  const previous = new Map(versions.filter(f => f.replacedBy && f.flow).map(f => [f.replacedBy, f]))
  const score = (f: Fact) => {
    // Keep an item's identity across a correction, never its old amount.
    const description = new Set(itemWords(f.text))
    for (let old = previous.get(f.id); old; old = previous.get(old.id)) {
      for (const word of itemWords(old.text)) description.add(word)
    }
    // Sharing a translated payment verb is not evidence for the item.
    const wanted = topic && wordsFor && subjectWords.length ? subjectWords : words
    return wanted.filter(w => description.has(w)).length
  }
  const requested = topic && query.subject ? numbers(query.subject).filter(n => !n.unit) : []
  // Orders may abbreviate a product. Check its unit price and item
  // before grouping it with another receipt that names the full product.
  const orderPrices = new Set(topic && !requested.length && subjectWords.length > 1 ?
    candidates.flatMap(f => {
      const order = orderTerms(f)
      return order && subjectWords.every(w => order.item.includes(w)) ? [f.currency + ':' + order.unit] : []
    }) : [])
  const scores = candidates.map(f => {
    const relevance = score(f)
    if (!relevance || !topic) return relevance
    if (!requested.length) {
      const order = orderPrices.size ? orderTerms(f) : undefined
      return order && order.item.length && order.item.every(w => subjectWords.includes(w)) &&
        orderPrices.has(f.currency + ':' + order.unit) ? words.length + 1 : relevance
    }
    const values = numbers(receiptDescription(f.text, localDay(f.validFrom), f.created))
    return relevance + Number(requested.every(n => values.some(v => n.amount === v.amount))) * (words.length + 1)
  })
  const best = Math.max(0, ...scores)
  // An incomplete receipt can be a better match than another payment
  // from the same party. Never substitute that other payment's amount.
  if (subject && query.scope === 'party' && facts.some(f => f.kind === 'event' &&
      (f.flow === query.operation || !f.flow && matches.has(f.id) && !ids.length) && !f.amount &&
      (party(f) || f.person && subject.startsWith(f.person.toLowerCase() + ' ')) &&
      score(f) > best)) return { answer: 'I don’t have a confirmed amount for that payment.', ids: [] }
  if (topic && !best && !ids.length && subjectWords.length) {
    const open = facts.find(f => f.kind === 'event' && !f.amount && (!f.flow || f.flow === query.operation) &&
      subjectWords.every(w => itemWords(f.text).includes(w)))
    if (open) return { answer: 'I don’t have a confirmed amount for that payment.', ids: [open.id] }
  }
  let direct = candidates.filter((_, i) => best && scores[i] === best)
  // The item may be in another language. On one exact day the
  // spelled-out count can identify a single receipt. Show its own text.
  const count = requested.length === 1 && requested[0]?.raw
  if (!best && !ids.length && count && query.from && query.from === query.until && subjectWords.length) {
    const counted = candidates.filter(f => !f.person && spelledCount(f.text, Number(count)))
    if (counted.length === 1) direct = counted
  }
  const narrow = query.scope === 'party' || !query.scope && !query.from
  // An item named for a season or weekday is not interchangeable with
  // the same client's unrelated receipts.
  const item = withoutParty(message, query.scope === 'party' ? query.subject : '')
  const named = narrow && lookupText(item, versions.filter(f => f.flow).map(f => f.text)) !== item
  // A party lookup can identify one receipt by its amount. Require the
  // member's figure. A pending and approved receipt can both match
  // the same amount, without including the day's other payments.
  const picked = ids[0]
  const specific = query.scope === 'party' && picked && ids.every(f => f.amount === picked.amount && candidates.includes(f)) &&
    numbers(item.replace(query.period || '', '')).some(n => n.amount === picked.amount?.replace(/^-/, ''))
  // A picked same-party receipt can describe the item in another
  // language. Keep it alongside direct matches, even with no shared words.
  const relevant = candidates.filter((f, i) => best && scores[i] === best || matches.has(f.id))
  // With no translated pick, ask once using the actual dated receipts.
  // Never label an unrelated amount with the member's search term.
  const clarify = wordsFor && topic && subjectWords.length && !best && !ids.length && !requested.length &&
    !refunds && !query.total && candidates.length > 0 && candidates.length <= 12
  const before = specific && query.until && !query.from
  const items = clarify || before ? candidates : specific ? ids : topic ? (ids.length ? ids : direct) :
    narrow && (direct.length || named) ? relevant : candidates
  const overview = earnings && !refunds && query.from && query.until && query.from !== query.until
  const signature = (f: Fact) => [localDay(f.validFrom), f.flow, f.currency, f.amount, f.person].join('|')
  const counts = new Map<string, number>()
  for (const f of items) counts.set(signature(f), (counts.get(signature(f)) ?? 0) + 1)
  const lines = clarify && wordsFor ? [wordsFor.choose] : items.length ?
    [wordsFor?.heading ?? (overview && items.length ? 'Incoming payments' : 'Payments I remember')] :
    [wordsFor?.none ?? 'I don’t remember any matching payments.']
  for (const f of items) {
    const bullet = f.pending ? '• (' + (wordsFor?.pending ?? 'pending approval') + ') ' : '• '
    const day = f.key.match(/^\S+ (\d{4}-\d{2}) /)?.[1] ?? localDay(f.validFrom)
    const units = currencies(f.text)
    const code = f.currency || (units.length === 1 ? units[0] : '')
    const amount = display(f.amount!.replace(/^-/, ''), code) + (code ? '' : ' (' + (wordsFor?.unknown ?? 'currency unknown') + ')')
    const action = f.flow === 'refund' ? 'Refund from' : f.amount!.startsWith('-') ? 'Refund to' :
      f.flow === 'income' ? 'From' : 'To'
    const person = f.person || (query.scope === 'party' && query.subject)
    const showItem = clarify || counts.get(signature(f))! > 1
    const order = orderTerms(f)
    const quantity = order ? ' (' + order.count + ' × ' + display(order.unit, code) +
      (order.discount ? ', −' + order.discount + '%' : order.fixed ? ', −' + display(order.fixed, code) : '') + ')' : ''
    if (!showItem && !person && (quantity || overview && query.total)) {
      lines.push(bullet + day + ' — ' + amount + quantity)
      continue
    }
    if (wordsFor && !showItem && (person || topic && query.subject)) {
      const direction = f.amount!.startsWith('-') ? 'returned' : f.flow ?? query.operation
      const what = person ? wordsFor[direction] + ' ' + person : query.subject
      lines.push(bullet + day + ' — ' + what + ' — ' + amount + quantity)
      continue
    }
    if (!showItem && !refunds && !isRefund(f) && !person && topic && query.subject && numbers(query.subject).length === 0) {
      lines.push(bullet + day + ' — ' + query.subject + ' — ' + amount + quantity)
      continue
    }
    const label = person ? action + ' ' + person : f.flow === 'refund' ? 'Refund received' :
      f.amount!.startsWith('-') ? 'Refund issued' : ''
    // Keep the purchase description when the payee is unknown.
    const text = receiptDescription(f.text, day, f.created)
    const line = !label || refunds || showItem ? text.replace(/(?:[£€$]|\b[A-Z]{3}\s+)?\d+(?:[.,]\d+)*(?:\s+[A-Z]{3}\b)?/g, raw =>
      (!/[A-Z]/.test(raw) || currencies(raw)[0] === code) &&
      numbers(raw)[0]?.amount === f.amount!.replace(/^-/, '') ? amount : raw).replace(/(\d)\s+(\p{L}+)\b/gu,
        (phrase, digit, word) => code && namedCurrency(word) === code ? digit : phrase) : ''
    const detail = line.includes(amount) ? line : amount + ' — ' + (refunds ? text : label || text)
    lines.push(bullet + day + ' — ' + detail + (line ? '' : quantity))
  }
  if (before && !items.some(f => localDay(f.validFrom) < query.until!)) lines.push('I don’t remember an earlier payment.')
  const total = query.total ?? (/\b(?:totals?|sum)\b/i.test(message) ||
    !refunds && !subject && !topic && query.from && /\bhow much\b/i.test(message))
  const waiting = open.filter(f => inPeriod(f) && included(f) && (topic
    ? subjectWords.every(w => itemWords(f.text).includes(w)) : party(f))).length
  if (waiting) lines.push(waiting + ' ' + (wordsFor?.waiting ?? 'more waiting for your answer.'))
  if (total) lines.push(wordsFor?.total ?? financeNotice)
  return { answer: lines.join('\n'), ids: items.map(f => f.id) }
}
