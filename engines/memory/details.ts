import { localDay, terms } from '@alrai/kit'
import { paymentDay, period, supportedDay } from './dates.ts'
import { currencies, display, minor, numbers } from './money.ts'
import type { Context, Observation } from './types.ts'

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? ''
export function quoted(message: string, quote: string) {
  const phrase = words(quote)
  return !!phrase && (' ' + words(message) + ' ').includes(' ' + phrase + ' ')
}

interface Source {
  message: string
  at: string
  currency: string
  knownCurrencies: ReadonlySet<string>
  context: Context
  correction: boolean
  singlePayment: boolean
  singleFact: boolean
  quantity: string
  price: string
  priceQuote: string
  returned: boolean
}

const small = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const tens = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')

function quantityIn(quote: string, label: string) {
  const count = /^\d{1,9}$/.test(label) ? Number(label) : small.indexOf(label.toLowerCase())
  if (count < 1) return
  if (numbers(quote).some(n => n.raw === String(count) && !n.unit)) return count
  const spelled = count < 20 ? small[count]! : count < 100
    ? [tens[Math.floor(count / 10)], count % 10 && small[count % 10]].filter(Boolean).join(' ') : ''
  if (quoted(quote, spelled) || count === 1 && /\ban?\b/i.test(quote)) return count
}

// Interpretation belongs to the provider. Validate evidence independently
// before any inferred value can reach a proposal or a calculation.
export function ground(item: Observation, input: Source) {
  const { message, at, context, currency } = input
  if (!quoted(message, item.quote)) return
  // A suggested ID is evidence for a correction only when it points
  // to a compatible transfer. A rate and a refund are separate events.
  let transfer = item.action === 'add' ? undefined : context.facts.find(f =>
    (f.kind === 'payment' || f.kind === 'undated') && f.flow &&
    (item.replaces ? f.id === item.replaces : input.correction && item.oldLine && f.text === item.oldLine))
  if (transfer && item.kind === 'detail' && (item.when || item.amount || item.action === 'remove')) {
    item.kind = 'payment'
    item.flow ||= transfer.flow
  }
  if (item.kind === 'payment') {
    const otherParty = item.person && transfer?.person &&
      !quoted(item.person, transfer.person) && !quoted(transfer.person, item.person)
    if (item.action === 'remove') {
      if (!transfer || transfer.flow !== item.flow || otherParty) return
      return { ...item, about: transfer.about, key: transfer.key, replaces: transfer.id,
        person: transfer.person, text: item.quote, amount: null, currency: null, flow: null, validFrom: '', validUntil: '' }
    }
    if (input.correction && !transfer && item.action !== 'none') return
    if (transfer && (item.flow !== transfer.flow || !input.correction && otherParty)) transfer = undefined
  }
  const original = numbers(message)
  const amount = minor(item.amount ?? '')
  // A change can have a second clause. Keep the source together when the
  // extraction cites only part of it and omits the very amount it reports.
  if (input.singleFact && amount && original.some(n => n.amount === amount) && !numbers(item.quote).some(n => n.amount === amount) &&
      (item.kind === 'person' || item.kind === 'ending' || transfer && item.action === 'change') &&
      message.length <= 360 && !/[\r\n]/.test(message)) {
    item.text = item.quote = message
  }
  const evidence = numbers(item.quote)
  const supported = (number: ReturnType<typeof numbers>[number]) =>
    original.some(n => n.amount === number.amount && n.unit === number.unit)
  if (!evidence.every(supported)) return
  const units = currencies(message, input.knownCurrencies)
  const quotedUnits = currencies(item.quote, input.knownCurrencies)
  const supplied = quotedUnits.filter(u => units.includes(u))
  if (!supplied.length && units.length === 1) supplied.push(units[0]!)
  if (quotedUnits.length === 1 && supplied.length === 1 && !evidence.length && item.currency) item.kind = 'currency'
  const requested = currencies(item.currency?.toUpperCase() ?? '')[0]
  item.currency = supplied.find(u => u === requested) ?? (supplied.length === 1 ? supplied[0] : null)
  if (item.kind === 'currency' && !item.currency) return
  if (evidence.some(n => n.unit === '%') && item.amount) item.kind = 'percent'
  const isPayment = item.kind === 'payment'
  if (!isPayment) item.flow = null
  let monetary = item.kind === 'payment' || item.kind === 'rate'
  let value = minor((item.amount ?? '').replace(/[{}%]/g, ''))
  if (!value && monetary && !input.quantity && !input.price && (supplied.length === 1 || transfer && !item.when)) {
    const amounts = evidence.filter(n => !n.unit && n.amount)
    if (amounts.length === 1) value = amounts[0]!.amount
  }
  item.amount = value && evidence.some(n => n.amount === value && (!n.unit || item.kind === 'percent' && n.unit === '%')) ? value : null
  // A quoted amount is a total unless a known price or explicit unit
  // wording supports multiplication. Never multiply a computed total again.
  const quantity = isPayment && input.quantity ? quantityIn(item.quote, input.quantity) : undefined
  if (isPayment && input.quantity && !quantity) return
  let unitPrice: string | undefined
  if (isPayment && (input.price || quantity)) {
    const rate = context.facts.find(f => f.id === input.price && f.kind === 'rate' && f.amount &&
      (!item.currency || !f.currency || item.currency === f.currency))
    const sameMessage = value && quoted(message, input.priceQuote) &&
      numbers(input.priceQuote).some(n => !n.unit && n.amount === value)
    if (rate?.amount && (!value || value === rate.amount ||
        quantity && BigInt(value) === BigInt(rate.amount) * BigInt(quantity))) {
      item.amount = rate.amount
      item.currency ||= rate.currency
      unitPrice = rate.amount
    } else if (quantity && value && sameMessage) {
      unitPrice = item.amount = value
    } else if (quantity) {
      if (!value || !evidence.some(n => n.amount === value && !n.unit && n.raw !== String(quantity))) return
      if (/\b(?:each|at|per)\b/i.test(item.quote)) unitPrice = value
    }
    if (quantity) item.quantity = quantity
  }
  // A frequency or clock time can be labelled a rate. Keep its actual
  // wording as a plain detail, never a fee or transfer.
  if (item.kind === 'rate' && !item.amount && !supplied.length) {
    item.kind = 'detail'
    item.text = item.quote
    monetary = false
  }
  if (isPayment && item.currency && transfer?.currency && item.currency !== transfer.currency) transfer = undefined
  const dateOnly = isPayment && item.action === 'change' && item.when && transfer &&
    !item.amount && !supplied.length && (!value || value === transfer.amount) ? transfer : undefined
  if (dateOnly) item.amount = dateOnly.amount
  if (monetary && !item.amount) return
  if (monetary) item.currency ||= (isPayment && transfer?.currency) || currency || null
  if (!monetary && item.kind !== 'currency') item.currency = null
  if (!monetary && item.kind !== 'percent') item.amount = null
  const short = message.length <= 360 && !/[\r\n]/.test(message)
  const start = item.validFrom
  const end = item.validUntil
  if (isPayment) {
    const source = input.singlePayment ? message : item.quote
    const when = item.when && quoted(source, item.when) ? item.when : ''
    const oldDay = transfer?.kind === 'payment' ? localDay(transfer.validFrom) : ''
    const correcting = input.correction || !!dateOnly
    const repeat = item.action === 'none' && item.amount === transfer?.amount
    const fallback = transfer && (correcting || repeat && !when && !start) ? oldDay : localDay(at)
    const sentences = item.quote.split(/[.!?]\s+(?=\p{L})/u)
    const receipt = sentences.length === 1 ? item.quote :
      sentences.find(s => numbers(s).some(n => n.amount === item.amount)) ?? ''
    const outside = !when && item.when && quoted(message, item.when) && period(item.when, at, true)?.from !== localDay(at)
    const range = quantity ? period((when || receipt).replace(/\b(?:so far|to date|bisher)\b/gi, ''), at, true) : undefined
    const month = range?.from.endsWith('-01') && range.until.slice(8) >= '28' && range.from.slice(0, 7) === range.until.slice(0, 7)
    const day = range && month && range.from <= localDay(at) ? range.from.slice(0, 7) :
      outside ? '' : paymentDay(when, receipt, at, fallback)
    if (transfer && !correcting && (day !== oldDay || item.action === 'none' && item.amount !== transfer.amount)) {
      transfer = undefined
    }
    if (!transfer) {
      item.action = 'add'
      item.replaces = ''
      item.oldLine = ''
    }
    if (!day) item.kind = 'undated'
    item.validFrom = day
    item.validUntil = ''
    if (short && input.singleFact && original.filter(n => n.amount === item.amount).length === 1 &&
        (item.quote.length < message.length / 2 || !/\p{L}{4}/u.test(item.text))) {
      item.text = message
    }
  } else {
    if (start && !supportedDay(start, item.quote, at) && !supportedDay(start, message, at)) item.validFrom = ''
    // A provider can label a future price with today's date. Recover
    // an explicit effective day from this price's own clause only.
    if (item.kind === 'rate' && !item.validFrom) {
      const effective = period(item.quote, at)
      if (effective && effective.from === effective.until && effective.from > localDay(at)) {
        item.validFrom = effective.from
      }
    }
    if (end && (!supportedDay(end, item.quote, at) || end <= (item.validFrom || localDay(at)))) item.validUntil = ''
  }
  const sameKind = (f: Context['facts'][number]) => f.kind === item.kind ||
    item.kind === 'ending' && f.kind === 'rate'
  const person = item.person
  const matching = context.facts.filter(f => sameKind(f) && f.person && person &&
    (quoted(f.person, person) || quoted(person, f.person)) && (quoted(message, person) || quoted(message, f.person)))
  const named = matching.length === 1 && (item.kind === 'ending' || item.kind === 'rate' &&
    (item.action !== 'add' || item.validFrom && item.validFrom > localDay(at) || matching[0]!.amount === item.amount)) ? matching[0] : undefined
  // A model can return an ID for one property alongside the exact text
  // of another. Prefer a unique, complete statement from the same contact.
  const cited = context.facts.filter(f => item.oldLine && f.text === item.oldLine && sameKind(f) &&
    person && f.person && words(f.person) === words(person))
  const ref = item.replaces && cited.length === 1 ? cited[0]!.id : item.replaces
  const prior = isPayment ? transfer : named ?? context.facts.find(f => f.id === ref && item.action !== 'add' &&
    (sameKind(f) || (item.kind === 'person' && f.kind === 'rate' && person && f.person && quoted(f.person, person))) &&
    (f.key === item.key || words(f.text) === words(item.oldLine)))
  if (prior) {
    item.replaces = prior.id
    if (item.kind === 'ending' || item.kind === 'rate' && prior.amount && item.amount !== prior.amount) item.action = 'change'
    item.about = prior.about
    if (!isPayment) item.key = prior.key
  } else if (item.replaces) {
    item.replaces = ''
    item.oldLine = ''
    if (item.action === 'remove') return
    item.action = 'add'
  }
  const sourceName = input.singlePayment || !isPayment ? message : item.quote
  const aliases = new Set(context.facts.map(f => f.person).filter((name): name is string =>
    !!name && words(name).split(' ').some(w => w.length >= 4 && quoted(sourceName, w)) &&
    (person ? quoted(name, person) || quoted(person, name) : item.kind === 'payment')))
  item.person = aliases.size === 1 ? [...aliases][0]! : person && quoted(sourceName, person) ? person : prior?.person ?? null
  item.role = item.role && quoted(message, item.role) ? item.role : null
  if (item.kind === 'percent' && item.amount) {
    const subject = new Set(terms(message).filter(w => w.length >= 4))
    const repeats = context.facts.filter(f => f.kind === item.kind && f.amount === item.amount &&
      terms(f.text).filter(w => subject.has(w)).length >= 2)
    if (repeats.length === 1) {
      const match = repeats[0]!
      item.about = match.about
      item.key = match.key
      item.action = 'none'
      item.replaces = match.id
    }
  }
  const values = numbers(item.text)
  const source = new Set(words(item.quote).split(' '))
  const related = words(item.text).split(' ').some(w => source.has(w) && (w.length > 3 || /\d/.test(w)))
  const differs = (a: typeof values, b: typeof values) => a.some(n => !b.some(v => n.unit === v.unit && n.amount === v.amount))
  if (item.text.length > item.quote.length * 2 + 60 || !related || (!monetary && differs(evidence, values)) || differs(values, evidence) ||
      currencies(item.text).some(u => u !== item.currency && !supplied.includes(u)) ||
      (item.amount && !values.some(n => n.amount === item.amount))) item.text = isPayment && short && input.singleFact && !quantity ? message : item.quote
  if ((item.kind === 'rate' || item.kind === 'percent') && prior?.amount &&
      item.amount && item.amount !== prior.amount && (!prior.currency || prior.currency === item.currency)) {
    const old = numbers(prior.text).find(v => v.amount === prior.amount)
    const next = evidence.find(v => v.amount === item.amount && v.unit === old?.unit)
    if (old && next) item.text = prior.text.replace(old.raw, next.raw)
  }
  if (item.role && !quoted(item.text, item.role) && quoted(item.quote, item.role)) item.text = item.quote
  if (item.person && !quoted(item.text, item.person)) item.text = item.person + ' — ' + item.text
  // A repeated, quoted value of a specific property needs no second
  // approval, even when the provider changed its surrounding prose.
  const repeated = !monetary && evidence.length && context.facts.find(f =>
    f.about === item.about && f.key === item.key && quoted(f.text, item.quote) &&
    (!item.person || !f.person || words(f.person) === words(item.person)))
  if (repeated && item.action !== 'remove') {
    item.action = 'none'
    item.replaces = repeated.id
  } else if (item.action === 'none' && !prior) item.action = 'add'
  if (dateOnly) item.text = item.validFrom ? item.validFrom + ' — ' + dateOnly.text : dateOnly.text
  if (isPayment && item.amount && !dateOnly) {
    const unit = display(item.amount, item.currency ?? '')
    if (quantity && unitPrice) {
      item.amount = String(BigInt(quantity) * BigInt(item.amount))
      item.text = item.quote + ' — ' + quantity + ' × ' + unit + ' = ' + display(item.amount, item.currency ?? '')
    } else if (!numbers(item.text).some(n => n.amount === item.amount)) item.text += ' — ' + unit
    if (input.returned) item.amount = String(-BigInt(item.amount))
  }
  return item
}
