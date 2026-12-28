import { localDay, terms } from '@alrai/kit'
import { dayReply, paymentDay, period, receiptDescription, spelledCount, supportedDay } from './dates.ts'
import { itemWords } from './items.ts'
import { correctedTime, retimedRule, selectedTime, singleTime, statements } from './statements.ts'
import { currencies, currencyReply, display, majorityCurrency, minor, numbers, orderTerms, possibleCurrency, usualCurrencyNote, withoutParty } from './money.ts'
import type { Context, Observation } from './types.ts'

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? ''
export function quoted(message: string, quote: string) {
  const phrase = words(quote)
  return !!phrase && (' ' + words(message) + ' ').includes(' ' + phrase + ' ')
}

// Keep punctuation here. “Canva, paid 25” is a bill label, while
// “Canva paid 25” could put the named party on either side of the transfer.
function ambiguousPayer(source: string, party: string) {
  const name = party.toLowerCase()
  const text = source.toLowerCase()
  const start = text.indexOf(name)
  if (start < 0 || start && /[\p{L}\p{N}]/u.test(text[start - 1]!)) return false
  const rest = text.slice(start + name.length)
  if (!/^\s+(?:(?:has )?paid|bezahlte|zahlte|hat\b[^.!?;]*?\b(?:bezahlt|gezahlt)|a payé|pagó|ha pagado|ha pagato|pagou|betaalde|heeft\b[^.!?;]*?\bbetaald)(?!\p{L})/u.test(rest)) return false
  const tokens = (text.slice(0, start) + rest).match(/\p{L}+/gu)
  return !tokens?.some(w => /^(?:i|we|me|us|ich|wir|mich|mir|uns|je|j|moi|nous|m|yo|nosotros|nosotras|mí|nos|io|noi|mi|ci|eu|nós|mim|ik|wij|mij|ons)$/.test(w))
}

// Verify the connection between a named payment and its continuation
// on both new messages and older receipts whose payer was omitted.
export function continuesReceipt(message: string, lead: string, tail: string, at: string) {
  if (!lead || /[.!?;]$/.test(lead) || !/^[£€$]?\d/.test(tail)) return false
  const start = message.indexOf(lead)
  const end = message.indexOf(tail, start + lead.length)
  if (start < 0 || end <= start) return false
  const gap = message.slice(start + lead.length, end)
  return !/[.!?;\n\d]/.test(gap) && terms(receiptDescription(gap, localDay(at), at)).length <= 1
}

interface Source {
  message: string
  language?: string
  at: string
  currency: string
  knownCurrencies: ReadonlySet<string>
  context: Context
  correction: boolean
  singlePayment: boolean
  oneParty?: boolean
  shared?: string[]
  unpaid?: Context['facts']
  singleFact: boolean
  sale?: boolean
  unitPrice: string
  total: string
  quantity: string
  price: string
  returned: boolean
}

const small = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const tens = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')

function quantityIn(quote: string, label: string, language?: string) {
  const count = /^\d{1,9}$/.test(label) ? Number(label) : small.indexOf(label.toLowerCase())
  if (count < 1) return
  if (numbers(quote).some(n => n.amount === count + '00' && !n.unit)) return count
  if (language && spelledCount(quote, count, language)) return count
  const spelled = count < 20 ? small[count]! : count < 100
    ? [tens[Math.floor(count / 10)], count % 10 && small[count % 10]].filter(Boolean).join(' ') : ''
  if (quoted(quote, spelled) || count === 1 && /\ban?\b/i.test(quote)) return count
}

// A provider may split the order and "paid today" into separate observations.
// Only bind the amount on a single transfer. Never invent a total from a
// quantity and a price: the third number must itself be in the member's text.
export function statedAmount(text: string, label: string) {
  const amounts = numbers(text).filter(n => n.amount && !n.unit)
  const [count, unit, total] = amounts
  if (amounts.length === 3 && count && unit?.amount && total?.amount && /^\d+$/.test(count.raw) &&
      BigInt(count.raw) * BigInt(unit.amount) === BigInt(total.amount)) {
    return total.raw
  }
  if (amounts.length === 1 && count && !label && currencies(text).length === 1) return count.raw
  if (label && amounts.some(v => v.amount === minor(label))) return label
}

// The provider assigns number roles. Require independent evidence for
// each one, even when the count and price happen to be equal.
function saleAmount(order: string, amount: string, input: Source) {
  const values = numbers(order)
  const money = values.filter(v => !v.unit && v.amount)
  if (input.quantity === '1' && input.total && minor(input.unitPrice) === amount && money.length === 1 &&
      money[0]?.amount === amount && !values.some(n => n.unit === '%')) return amount
  const count = quantityIn(order, input.quantity, input.language)
  if (input.quantity && !count) return
  const index = count ? money.findIndex(n => n.amount === count + '00') : -1
  if (index >= 0) money.splice(index, 1)
  if (!money.some(n => n.amount === amount)) return
  if (input.total && !input.unitPrice) return amount
  // A legacy count + amount is ambiguous. Only accept that same
  // amount if the member wrote a complete, matching receipt.
  if (!input.unitPrice && count) return orderTerms({ text: order, amount })?.count === String(count) ? amount : undefined
  if (!count) {
    if (input.unitPrice) return
    const stated = statedAmount(order, '')
    return stated && money.length === 3 && money.slice(1).some(n => n.amount === amount) ? minor(stated) : amount
  }
  const price = minor(input.unitPrice)
  if (!price || !money.some(v => v.amount === price)) return
  const product = BigInt(count) * BigInt(price)
  const discounts = values.filter(v => v.unit === '%')
  const discount = discounts[0]?.amount
  if (discounts.length > 1 || discounts.length && !discount) return
  const net = product * (10000n - BigInt(discount ?? 0))
  if (input.total) {
    if (count === 1 && price === amount && !discount) return amount
    if (price === amount && money.filter(n => n.amount === amount).length < 2) return
    if (BigInt(amount) * 10000n === net) return amount
    // A stated net can differ by one fixed discount. Require all four
    // figures, including the exact difference in whole hundredths.
    const extra = money.filter(n => n.amount !== price && n.amount !== amount)
    if (!discount && money.length === 3 && extra.length === 1 && extra[0]?.amount &&
        product - BigInt(extra[0].amount) === BigInt(amount)) return amount
    return
  }
  return discount ? undefined : String(product)
}

// An incomplete transfer is evidence only for the same item. A receipt
// with its own time or a new payment statement must keep its own date.
function openReceipt(item: Observation, input: Source) {
  const { quote, person, flow, replaces } = item
  const amount = minor(item.amount ?? '')
  const clause = quote.split(/[,;:!?]\s+/).find(s => numbers(s).some(n => n.amount === amount)) ?? quote
  const dated = item.when && quoted(quote, item.when) && period(item.when, input.at, true)?.from
  // A date on checking the receipt is not a new transfer. Only use
  // the payment's own date phrase or immediacy next to the payment verb.
  if (!replaces && /\b(?:just|now|gerade)\s+(?:paid|bezahlt)\b/i.test(clause)) return
  const followup = input.correction || dated || /\b(?:was|were|war|waren)\b/i.test(quote)
  const picked = input.context.facts.find(f => f.id === replaces)
  const compatible = (name?: string | null) => !person || !name || quoted(name, person) || quoted(person, name)
  // A conflicting client invalidates the pick. Only the expressly named
  // client can supply a fallback, and their item must still be unique.
  const conflict = !compatible(picked?.person)
  if (conflict && !quoted(quote, person ?? '')) return
  const candidates = input.context.facts.flatMap(f => {
    const linked = f.id === replaces
    const separateCheck = linked && dated === localDay(input.at) && !quoted(clause, item.when ?? '') &&
      quote.indexOf(item.when!) < quote.indexOf(clause)
    if (f.kind !== 'event' || f.amount || dated && !separateCheck && localDay(f.validFrom) !== dated ||
        f.flow !== flow && !(linked && input.correction && !f.flow)) return []
    if (!compatible(f.person) || conflict && !f.person) return []
    // A separate statement can repeat the original payment clause
    // before introducing another amount. Don't merge those two events.
    const lead = terms(quote.slice(0, quote.indexOf(clause)))
    if (linked && !input.correction && person && lead.length > terms(person).length + 1 &&
        quoted(lead.join(' '), person) && quoted(f.text, lead.slice(0, -1).join(' ')) && /^[\d£€$]/.test(clause)) return []
    if (linked && item.action === 'change') return [{ f, score: 1 }]
    const omit = [f.person, person, ...currencies(quote)].join(' ')
    const words = itemWords(quote, omit)
    const source = itemWords(f.text, omit)
    // An amount-only answer can rely on the explicit open receipt ID.
    if (!words.length && linked && f.flow) return [{ f, score: 1 }]
    const score = words.filter(w => source.includes(w)).length
    if (replaces && !conflict) {
      // An add may cite a related receipt. Complete it only if the
      // description actually matches.
      return linked && score && score === words.length ? [{ f, score }] : []
    }
    if (!followup || f.person && !quoted(quote, f.person) && !(person && quoted(quote, person))) return []
    return score && (score >= 2 || score === words.length || score === source.length) ? [{ f, score }] : []
  }).sort((a, b) => b.score - a.score)
  const best = candidates[0]
  if (best && best.score !== candidates[1]?.score) return { ...best.f, flow }
}

// Interpretation belongs to the provider. Validate evidence independently
// before any inferred value can reach a proposal or a payment list.
export function ground(item: Observation, input: Source) {
  const { message, at, context, currency } = input
  // A paraphrased rate label can omit the quantity or add an inferred
  // currency. Fall back only to a short, single statement with the
  // actual amount and a verifiable subject.
  const amount = minor(item.amount ?? '')
  if (item.kind === 'rate' && input.singleFact && amount && message.length <= 360 && !/[\r\n?？]/.test(message) &&
      numbers(message).some(n => n.amount === amount) &&
      (quoted(message, item.person ?? '') || itemWords(item.text).some(w => itemWords(message).includes(w))) &&
      (!quoted(message, item.quote) || !numbers(item.quote).some(n => n.amount === amount))) {
    item.quote = item.text = message
  }
  if (!quoted(message, item.quote)) return
  let transfer = item.action === 'add' ? undefined : context.facts.find(f => f.flow &&
    (item.replaces ? f.id === item.replaces : input.correction && f.text === item.oldLine))
  // An estimate and its settlement need not have the same value.
  // Never pick between several open agreements by name alone.
  const outstanding = item.kind === 'payment' && item.flow === 'income' && !input.returned && !transfer
    ? (input.unpaid ?? context.facts).filter(f => f.kind === 'unpaid' && !f.validUntil &&
      (item.person ? f.person && quoted(item.quote, item.person) && words(f.person) === words(item.person) :
        !f.person && item.replaces === f.id)) : []
  const request = item.replaces ? outstanding.find(f => f.id === item.replaces) :
    outstanding.length === 1 && item.intent !== 'same' ? outstanding[0] : undefined
  if (item.kind === 'payment' && input.correction && item.replaces && !transfer && !request) return
  if (item.kind === 'payment' && item.amount && !request && (!transfer || transfer.kind === 'event')) transfer = openReceipt(item, input)
  if (transfer && item.kind === 'detail' && (item.amount || item.action === 'remove')) {
    item.kind = 'payment'
    item.flow ||= transfer.flow
  }
  if (item.kind === 'payment') {
    // A bill can start with the payee. Only an explicit recipient
    // contradicts the expense label, even if a date precedes the payer.
    if (item.flow === 'expense' && item.action === 'add' && !input.correction && item.person &&
        (quoted(item.quote, item.person + ' paid me') || quoted(item.quote, item.person + ' paid us') ||
          quoted(item.quote, item.person + ' m’a payé') || quoted(item.quote, item.person + ' nous a payé'))) item.flow = 'income'
    const otherParty = item.person && transfer?.person &&
      !quoted(item.person, transfer.person) && !quoted(transfer.person, item.person)
    if (item.action === 'remove') {
      if (!transfer || transfer.flow !== item.flow || otherParty) return
      return { ...item, about: transfer.about, key: transfer.key, replaces: transfer.id,
        person: transfer.person, text: item.quote, amount: null, currency: null, flow: null, validFrom: '', validUntil: '' }
    }
    if (transfer && (item.flow !== transfer.flow || !input.correction && otherParty)) transfer = undefined
    if (input.correction && otherParty && !quoted(message, item.person ?? '')) return
    if (input.correction && !transfer && !request) return
  }
  // Resolve the short name on a labelled repeat before reading it as
  // a calendar word. Require one known payer for this flow and amount.
  if (item.intent === 'same' && !item.person && !item.when && amount) {
    const names = new Set(context.facts.filter(f => f.flow === item.flow && f.amount === amount)
      .map(f => f.person?.split(' ')[0]).filter(name => name && quoted(message, name)))
    if (names.size === 1) item.person = [...names][0]!
  }
  const original = numbers(message)
  // A change can have a second clause. Keep the source together when the
  // extraction cites only part of it and omits the very amount it reports.
  if (input.singleFact && amount && original.some(n => n.amount === amount) && !numbers(item.quote).some(n => n.amount === amount) &&
      (input.sale || item.kind === 'person' || item.kind === 'ending' || transfer && item.action === 'change') &&
      message.length <= 360 && !/[\r\n]/.test(message)) {
    item.text = item.quote = message
  }
  const evidence = numbers(item.quote)
  if (evidence.some(v => !original.some(n => n.amount === v.amount && n.unit === v.unit))) return
  const requested = currencies(item.currency?.toUpperCase() ?? '')[0]
  const units = currencies(message, input.knownCurrencies, requested)
  const quotedUnits = currencies(item.quote, input.knownCurrencies, requested)
  const supplied = quotedUnits.filter(u => units.includes(u))
  if (!supplied.length && units.length === 1) supplied.push(units[0]!)
  // For a correction the classifier can distinguish the new currency
  // from a rejected one. Require its literal name, code or symbol.
  if (requested && input.correction && !supplied.includes(requested) &&
      message.match(/\p{L}+/gu)?.some(w => currencyReply(w, input.knownCurrencies) === requested)) supplied.push(requested)
  item.currency = supplied.find(u => u === requested) ?? (supplied.length === 1 ? supplied[0] : null)
  if (item.kind === 'currency') {
    const majority = majorityCurrency(item.quote)
    if (!quotedUnits.length && !majority) return
    item.currency = majority ?? item.currency
    if (!item.currency) return
  }
  if (amount && evidence.some(n => n.unit === '%' && n.amount === amount) &&
      !evidence.some(n => !n.unit && n.amount === amount)) item.kind = 'percent'
  const isPayment = item.kind === 'payment'
  if (!isPayment) item.flow = null
  let monetary = item.kind === 'payment' || item.kind === 'rate'
  let value = minor((item.amount ?? '').replace(/[{}%]/g, ''))
  if (!value && monetary && !input.quantity && !input.price && (supplied.length === 1 || transfer && !item.when)) {
    const amounts = evidence.filter(n => !n.unit && n.amount)
    if (amounts.length === 1) value = amounts[0]!.amount
  }
  item.amount = value && evidence.some(n => n.amount === value && (!n.unit || item.kind === 'percent' && n.unit === '%')) ? value : null
  if (input.sale && (!isPayment || !item.amount)) return
  // A quantity and unit price describe sales, not a payment amount.
  // Keep the member's words even for older labels that called this income.
  const rate = input.price && context.facts.find(f => f.id === input.price && f.kind === 'rate' && f.amount)
  if (isPayment && !input.sale && input.quantity && (!item.amount || rate && rate.amount === item.amount)) {
    if (!quantityIn(item.quote, input.quantity, input.language)) return
    return { ...item, kind: 'event' as const, text: item.quote, amount: null, currency: null, flow: null,
      person: null, role: null, validFrom: '', validUntil: '', action: 'add' as const, replaces: '', oldLine: '' }
  }
  if (isPayment && rate && !item.amount && (!value || value === rate.amount) &&
      (!item.currency || !rate.currency || item.currency === rate.currency)) {
    item.amount = rate.amount
    item.currency ||= rate.currency
  }
  // A frequency or clock time can be labelled a rate. Keep its actual
  // wording as a plain detail, never a fee or transfer.
  if (item.kind === 'rate' && !item.amount && !supplied.length) {
    item.kind = 'detail'
    item.text = item.quote
    monetary = false
  }
  const payerChange = input.correction && transfer?.kind === 'payment' && transfer.person && item.person &&
    !quoted(transfer.person, item.person) && quoted(message, item.person)
  // A currency-only correction can cite the old amount by ID. The
  // currency still needs independent evidence in this message.
  if (transfer?.kind === 'payment' && !evidence.length && (payerChange ||
      input.correction && item.currency && (!value || value === transfer.amount?.replace(/^-/, '')))) {
    item.amount = transfer.amount
  }
  const unitChange = transfer && input.correction && item.currency && (item.currency !== transfer.currency || item.when) &&
    item.amount === transfer.amount && (!item.when || !quoted(message, item.when) || period(item.when, at, true)?.from === localDay(transfer.validFrom))
  if (isPayment && item.currency && transfer?.currency && item.currency !== transfer.currency && !unitChange) {
    if (input.correction) return
    transfer = undefined
  }
  const dateOnly = isPayment && input.correction && item.when && transfer &&
    !item.amount && !supplied.length && (!value || value === transfer.amount) ? transfer : undefined
  if (dateOnly) item.amount = dateOnly.amount
  if (item.intent === 'detail' && transfer?.kind === 'payment' && !evidence.length) item.amount = transfer.amount
  if (item.kind === 'rate' && !item.amount) return
  if (monetary) item.currency ||= (isPayment ? transfer?.currency : currency) || null
  if (!monetary && item.kind !== 'unpaid' && item.kind !== 'currency') item.currency = null
  if (!monetary && item.kind !== 'unpaid' && item.kind !== 'percent') item.amount = null
  const short = message.length <= 360 && !/[\r\n]/.test(message)
  const start = item.validFrom
  const end = item.validUntil
  if (isPayment) {
    const source = input.singlePayment ? message : item.quote
    const when = item.when && quoted(source, item.when) ? item.when : ''
    const oldDay = transfer && transfer.kind !== 'undated' ? localDay(transfer.validFrom) : ''
    const completing = transfer?.kind === 'event'
    const correcting = input.correction || completing
    const refers = transfer?.amount === item.amount && (item.intent === 'detail' || item.intent === 'same')
    const fallback = transfer && (correcting || !when && refers) ? oldDay : localDay(at)
    const sentences = item.quote.split(/[.!?]\s+(?=\p{L})/u)
    const receipt = sentences.length === 1 ? item.quote :
      sentences.find(s => numbers(s).some(n => n.amount === item.amount)) ?? ''
    const outside = !when && item.when && quoted(message, item.when) && period(item.when, at, true)?.from !== localDay(at)
    // Some labels end the quote at the amount. Include the trailing
    // date clause if it is the only other information on this receipt.
    const offset = source.toLowerCase().indexOf(receipt.toLowerCase())
    const prefix = !when && input.singlePayment && input.singleFact && offset > 0 &&
      dayReply(source.slice(0, offset).trim().replace(/,$/, ''), at)
    const rest = source.slice(offset + receipt.length)
    const suffix = !when && input.singlePayment && input.singleFact && source.includes(receipt) && rest.trim() &&
      dayReply(rest.replace(/^[\s,]+/, ''), at)
    const datedText = (input.shared ?? []).reduce((s, name) => withoutParty(s, name),
      withoutParty(prefix ? source.slice(0, offset) + receipt : suffix ? receipt + rest : receipt, item.person || transfer?.person))
    const day = completing ? oldDay : outside ? '' : paymentDay(when, datedText, at, item.amount ? fallback : '', start, input.language)
    if (!item.amount) {
      // Keep the dated statement in memory while waiting for the amount.
      // No payment or Map edit can be made from an incomplete receipt.
      if (!day || correcting || transfer || item.action === 'none') return
      return { ...item, kind: 'event' as const, text: item.quote, validFrom: day, validUntil: '',
        person: item.person && quoted(item.quote, item.person) ? item.person : null, role: null,
        currency: null, action: 'none' as const, replaces: '', oldLine: '' }
    }
    if (completing) item.action = 'change'
    if (!correcting && !(refers && day === oldDay)) transfer = undefined
    if (!day && request && input.correction) return
    if (!transfer) Object.assign(item, { action: 'add', replaces: '', oldLine: '' })
    if (!day) item.kind = 'undated'
    item.validFrom = day
    item.validUntil = ''
    if (short && input.singleFact && original.filter(n => n.amount === item.amount).length === 1 &&
        (!/\p{L}{4}/u.test(item.text) || item.quote.length < message.length / 2 && !quoted(item.quote, item.person ?? ''))) {
      item.text = message
    }
  } else {
    // "Until then" in a second sentence qualifies the old amount.
    // Validate the effective date against the sentence pricing the new one.
    const priced = item.kind === 'rate' && item.amount ? statements(item.quote)
      .filter(s => numbers(s.source).some(n => n.amount === item.amount && !n.unit)) : []
    const clause = withoutParty(priced.length === 1 ? priced[0]!.source : item.quote, item.person)
    // A proposed date in the next year can refer to a month that
    // has already passed this year. Require the exact month and day.
    const year = new Date(at).getFullYear()
    const thisYear = start?.startsWith(String(year + 1)) && year + start.slice(4)
    const nextYear = item.kind === 'rate' && thisYear && thisYear < localDay(at) &&
      !/\b\d{4}\b/.test(clause) && period(clause, at)?.from === thisYear
    if (start && !nextYear && !supportedDay(start, clause, at) && !supportedDay(start, withoutParty(message, item.person), at)) item.validFrom = ''
    // A provider can label a future price with today's date. Recover
    // an explicit effective day from this price's own clause only.
    if (item.kind === 'rate' && !item.validFrom) {
      const effective = period(clause, at)
      if (effective && effective.from > localDay(at) && (effective.from === effective.until ||
          effective.from.endsWith('-01') && effective.from.slice(0, 7) === effective.until.slice(0, 7))) {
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
  const sourceName = input.singlePayment || input.oneParty && person && quoted(message, person) || !isPayment ? message : item.quote
  const aliases = new Set(context.facts.map(f => f.person).filter((name): name is string =>
    !!name && words(name).split(' ').some(w => w.length >= 4 && quoted(sourceName, w)) &&
    (person ? quoted(name, person) || quoted(person, name) : item.kind === 'payment')))
  // The incomplete receipt itself can supply a second, shortened name.
  // Expand it only if there is just one known full name for that party.
  const shortName = transfer?.kind === 'event' && transfer.person
  if (shortName && aliases.size === 2 &&
      [...aliases].some(name => words(name).startsWith(words(shortName) + ' '))) aliases.delete(shortName)
  // A known short form must never erase a newly supplied surname.
  const alias = aliases.size === 1 ? [...aliases][0] : undefined
  const stated = person && quoted(sourceName, person) ? person : undefined
  item.person = stated && (payerChange || !alias || quoted(stated, alias)) ? stated : alias ?? prior?.person ?? null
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
  // The checked date is supplied by the store. A provider may already
  // have put it on the line. Validate the remaining numbers separately.
  if (isPayment && item.validFrom && item.text.startsWith(item.validFrom)) {
    item.text = receiptDescription(item.text, item.validFrom, at)
  }
  const values = numbers(item.text)
  const source = new Set(words(item.quote).split(' '))
  const related = words(item.text).split(' ').some(w => source.has(w) && (w.length > 3 || /\d/.test(w)))
  const differs = (a: typeof values, b: typeof values) => a.some(n => !b.some(v => n.unit === v.unit && n.amount === v.amount))
  const moved = !monetary && correctedTime(item.quote, item.text) !== undefined
  if (moved && input.correction && !item.replaces && item.action === 'add') item.action = 'change'
  // A verified start date is supplied separately on the card. Do not
  // put it (or the time being corrected) back into the new rule.
  const effective = !monetary && item.validFrom && item.oldLine && singleTime(item.text) !== undefined &&
    supportedDay(item.validFrom, item.quote, at)
  const clockChange = moved || effective && selectedTime(item.oldLine, item.quote, item.text, item.validFrom) ||
    !monetary && (item.oldLine || singleTime(item.quote) !== undefined &&
    singleTime(item.text) === singleTime(item.quote)) && selectedTime(item.oldLine || item.quote, item.quote, item.text)
  if (item.text.length > item.quote.length * 2 + 60 || !related && !(clockChange && item.replaces && singleTime(item.text) !== undefined) ||
      !clockChange && (!monetary && differs(evidence, values) || differs(values, evidence)) ||
      currencies(item.text).some(u => u !== item.currency && !supplied.includes(u)) ||
      (item.amount && !values.some(n => n.amount === item.amount))) item.text = isPayment && short && input.singleFact ? message : item.quote
  if (clockChange && prior && item.action === 'change' && item.text === item.quote) {
    item.text = retimedRule(prior.text, item.quote) ?? item.text
  }
  if ((item.kind === 'rate' || item.kind === 'percent') && prior?.amount &&
      item.amount && item.amount !== prior.amount && (!prior.currency || prior.currency === item.currency)) {
    const old = numbers(prior.text).find(v => v.amount === prior.amount)
    const next = evidence.find(v => v.amount === item.amount && v.unit === old?.unit)
    // Only a bare amount correction inherits the old description. A
    // package can change both the price and the unit it buys.
    if (old && next && evidence.every(n => n.amount === prior.amount || n.amount === item.amount) &&
        (item.kind === 'percent' || !itemWords(item.text, [person, item.currency].join(' ')).length)) {
      item.text = prior.text.replace(old.raw, next.raw)
    }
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
  // A correction of the amount keeps the item's identity. Reuse a
  // simple receipt only if there is exactly one figure to replace.
  const amountChange = transfer?.kind === 'payment' && input.correction && item.amount && transfer.amount &&
    item.amount !== transfer.amount && item.currency === transfer.currency && !payerChange
  if (amountChange && transfer && item.amount) {
    const body = receiptDescription(transfer.text, localDay(transfer.validFrom), at)
    const [value, extra] = numbers(body)
    if (value && !extra && value.amount === transfer.amount) {
      item.text = body.replace(value.raw, display(item.amount))
    }
  }
  if (unitChange && transfer && item.currency && item.amount) {
    const original = receiptDescription(transfer.text, localDay(transfer.validFrom), at)
    const changed = original.replace(usualCurrencyNote, '').replace(/(?:[£€$]|\b[A-Z]{3}\s+)?\d+(?:[.,]\d+)*(?:\s+[A-Z]{3}\b)?/g,
      raw => numbers(raw)[0]?.amount === item.amount ? display(item.amount!, item.currency!) : raw)
    item.text = transfer.currency === item.currency ? original : changed
  }
  if (payerChange && transfer?.person && item.person && item.amount === transfer.amount && item.currency === transfer.currency) {
    const original = receiptDescription(transfer.text, localDay(transfer.validFrom), at)
    const start = original.toLowerCase().indexOf(transfer.person.toLowerCase())
    if (start >= 0) item.text = original.slice(0, start) + item.person + original.slice(start + transfer.person.length)
  }
  if (dateOnly) item.text = item.validFrom ? item.validFrom + ' — ' + dateOnly.text : dateOnly.text
  if (isPayment && item.amount && !dateOnly) {
    const unit = display(item.amount, item.currency ?? '')
    if (item.intent === 'detail' && transfer?.kind === 'payment' && !evidence.length)
      item.text = receiptDescription(transfer.text, localDay(transfer.validFrom), at) + ' — ' + item.quote
    // Completing a receipt with a bare amount or an echoed follow-up
    // keeps the original item and payee instead of conversational filler.
    if (transfer?.kind === 'event' && (quoted(item.text, item.quote) || !itemWords(item.text, item.person ?? '').length)) {
      item.text = transfer.text
    }
    // A provider can echo a whole greeting around an amount. For a
    // named party keep the amount clause, omitting surrounding chatter.
    if (item.person && !quoted(item.quote, item.person) && quoted(item.text, item.quote) && original.length === 1) {
      const parts = item.quote.split(/,\s+/)
      const middle = parts.findIndex(part => numbers(part).some(n => n.amount === item.amount))
      if (middle > 0 && middle < parts.length - 1 && terms(item.person).some(w => quoted(parts[0]!, w))) {
        item.text = item.person + ' — ' + unit
      }
    }
    if (!numbers(item.text).some(n => n.amount === item.amount)) item.text += ' — ' + unit
    if (input.sale && !unitChange) {
      const body = receiptDescription(input.singleFact ? message : item.quote, item.validFrom || '', at)
      const order = withoutParty(body, item.when)
      const values = numbers(order).filter(n => n.amount && !n.unit)
      if (!item.when && !start && item.validFrom !== localDay(at) && period(order.slice(values.at(-1)?.index), at, true)?.from) return
      const total = saleAmount(order, item.amount, input)
      if (!total) return
      item.amount = total
      if (!supplied.length && requested && values.length >= 2) {
        const words = itemWords(order)
        const unit = values[1]!.amount
        const prices = context.pages.flatMap(p => statements(p.text)).filter(({ source }) =>
          numbers(source).some(n => n.amount === unit) && itemWords(source).some(w => w.length >= 4 && words.includes(w)))
        const units = new Set(prices.flatMap(({ source }) => currencies(source)))
        if (units.size === 1 && units.has(requested)) item.currency = requested
      }
      item.text = body + (values.some(n => n.amount === item.amount) ? '' : ' — ' + display(item.amount, item.currency ?? ''))
    }
    // A proposed debt link is not a correction. The store checks the
    // finished amount against the open debt and the other receipts in this turn.
    if (request && item.kind === 'payment' && !transfer) {
      item.replaces = request.id
      // Receiving an estimate is a new payment even if the provider
      // calls the difference between expected and actual a correction.
      if (item.intent === 'correction') item.intent = 'new'
    }
    if (input.returned) item.amount = String(-BigInt(item.amount))
    if (item.kind === 'payment' && item.validFrom && item.flow === 'expense' && item.action === 'add' && item.person &&
        ambiguousPayer(input.singleFact ? message : item.quote, stated ?? item.person)) {
      // As with a missing amount, keep a dated event until the member answers.
      item.kind = 'event'
      item.action = 'none'
      item.flow = null
      item.key = ['direction', item.validFrom, item.person, item.amount, item.currency].join(' ')
      item.text = item.validFrom + ' — direction unconfirmed: ' + receiptDescription(item.quote, item.validFrom, at)
    }
  }
  return item
}

// Mark only the total on a completed card. The member can replace
// the ISO code or correct the amount before accepting it.
export function markUsualCurrency(item: Observation, currency: string) {
  if (!currency || item.currency || !item.amount || item.kind !== 'payment' ||
      item.intent === 'correction' || possibleCurrency(item.quote) || currencies(item.text).length) return
  const amount = item.amount.replace(/^-/, '')
  const total = numbers(item.text).reverse().find(n => !n.unit && n.amount === amount)
  if (!total) return
  // A plural immediately after the total may name a unit outside Intl.
  // Leave the currency open and preserve the member's original wording.
  const written = numbers(item.quote).reverse().find(n => n.amount === amount)
  if (written) {
    const suffix = item.quote.slice(written.index + written.raw.length)
    const unit = suffix.match(/^\s+(\p{L}+s)(?!\p{L})/iu)?.[1]
    if (unit && itemWords(unit, [item.person, item.when].join(' ')).length) {
      if (!quoted(item.text, unit)) item.text = item.quote
      return
    }
  }
  item.currency = currency
  const end = total.index + total.raw.length
  item.text = item.text.slice(0, end) + ' ' + currency + usualCurrencyNote + item.text.slice(end)
}
