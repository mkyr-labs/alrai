import { amounts, currencyFor, currencyOf, direction, paymentDay, paymentMatch, withCurrency } from './money.ts'
import { startsOn } from './dates.ts'
import type { Fact, Observation } from './types.ts'
import type { Page } from '@alrai/kit'

const normalize = (s: string) => s.toLowerCase().replace(/\byt\b/g, 'youtube').match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? ''
const first = (s: string) => normalize(s).split(' ')[0]!
const capital = (s: string) => s.replace(/^\p{L}/u, c => c.toUpperCase())
const single = (s: string) => capital(s.replace(/[.!?]+$/, '').replace(/[.!?]+\s+/g, ', ').replace(/\bi\b/g, 'I')) + '.'
const day = /\b(?:mon|tue(?:s)?|wed|thu(?:rs)?|fri|sat|sun|(?:mon|tues|wednes|thurs|fri|satur|sun)days?)\b/i

export function readOnly(message: string) {
  return /^(?:what|when|who|why|which|where|how|am|is|are|can you (?:tell|show|list)|do|does|did|have|has|list|show)\b/i.test(message.trim()) ||
    (message.trim().endsWith('?') && !/[.!]\s/.test(message))
}

// Extract only explicit statements. Retain the actual clause for quantities,
// dates, names and units that a small model can drop or rewrite.
export function stated(message: string, at: string, pages: Page[], facts: Fact[]) {
  const result: Observation[] = []
  if (readOnly(message) || /\b(?:suppose|what if|imagine|hypothetical|password|secret|api key)\b/i.test(message)) return result
  const area = (name: string) => pages.find(p => p.address.split(/[:/]/).at(-1) === name)?.address ??
    ('map:business/' + (['income', 'spending', 'taxable'].includes(name) ? 'finance/' : '') + name)
  const add = (about: string, key: string, quote: string, text = quote, prior?: Fact, kind: Observation['kind'] = 'detail') => {
    result.push({ about: prior?.about ?? about, key: prior?.key ?? key, text: single(text), quote, kind,
      confidence: 1, action: prior ? 'change' : 'add', replaces: prior?.id ?? '', oldLine: prior?.text ?? '',
      reason: prior ? 'You gave an updated detail.' : 'You mentioned this in chat.' })
  }
  const currency = currencyFor(facts, message)
  if (currency && /\b(?:my (?:money|currency|amounts|prices)|use (?:pounds|euros|dollars|gbp|usd|eur))\b/i.test(message)) {
    add(area('finance'), 'currency', message, 'Currency ' + currency, facts.find(f => f.key === 'currency'))
  }
  const clauses = message.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim().replace(/[.!?]+$/, '')).filter(Boolean)
  const rates = facts.filter(f => /\b(?:per|each)\b/i.test(f.text) && f.kind !== 'event' && !f.about.endsWith('/spending'))
  const priorRate = (name: string) => {
    const matches = rates.filter(f => first(f.text) === first(name))
    return matches.length === 1 ? matches[0] : undefined
  }
  for (const [index, clause] of clauses.entries()) {
    if (clause.length > 500 || /\b(?:if|maybe|should|might|would|could|i may|supposing|pretend)\b/i.test(clause)) continue
    const subject = clause.replace(/^.*?:\s+|^new client[! ]*/i, '').trim()
    const posting = subject.match(/^(?:my )?((?:instagram )?reels?|(?:yt|youtube) (?:long )?videos?|posts?)\b/i)?.[1]
    if (posting && day.test(subject) && /\b(?:moving|every|week|post|goes out|now)\b/i.test(subject)) {
      const key = normalize(posting).replace(/^instagram /, '') + ' schedule'
      const prior = facts.find(f => f.key === key || (day.test(f.text) && normalize(f.text).includes(key.split(' ')[0]!) && /schedule/i.test(f.key)))
      const list = clauses[index + 1]
      const quote = list && /^so /i.test(list) && day.test(list) ? message : subject
      add(area('content'), key, quote, quote, prior)
    }
    if (/\bfilm(?:ing)?\b/i.test(subject) && day.test(subject) && /\b(?:now|every|on)\b/i.test(subject)) {
      add(area('content'), 'filming schedule', subject, subject, facts.find(f => f.key === 'filming schedule'))
    }
    if (/\d+\s+(?:per |a )(?:month|week|year)\b/i.test(subject) && !/\b(?:paid|earned|spent|pays?)\b/i.test(subject.split(',')[0]!)) {
      const key = normalize(subject.split(/\s+(?:is|costs?|[£€$]?\d)/i)[0]!) + ' subscription'
      add(area('spending'), key, subject, subject, facts.find(f => f.key === key))
      continue
    }
    if (/\b(?:moved|switched|changed) (?:my |our )?(?:business )?bank\b/i.test(subject)) {
      add(area('finance'), 'bank', subject, subject, facts.find(f => f.key === 'bank'))
    }
    const person = subject.match(/^([\p{L}'-]+(?: [\p{L}'-]+){0,3}) (is (?:my|our) |works (?:for|at) |prefers |can be reached |wants )/iu)
    if (person && !/^(?:it|that|this|my|the|she|he|i)$/i.test(person[1]!)) {
      const role = /is (?:my|our)/i.test(person[2]!) ? 'role' : /works/i.test(person[2]!) ? 'company' : 'contact'
      const name = person[1]!.replace(/\b\p{L}/gu, c => c.toUpperCase())
      const key = normalize(name) + ' ' + role
      const client = priorRate(name)
      if (client && /wants/i.test(person[2]!)) {
        const quote = /\bin it\b/i.test(subject) ? message : subject
        add(client.about, normalize(name) + ' request', quote)
      } else if (!/wants/i.test(person[2]!) || /\b(?:email|calls?|texts?|contact)\b/i.test(subject)) {
        add(area('people'), key, subject, name + subject.slice(name.length), facts.find(f => f.key === key))
      }
    }
    const percent = clause.match(/\b\d+(?:\.\d+)?%/)?.[0]
    const tax = facts.find(f => f.key === 'tax-set-aside')
    if (percent && /\baside\b/i.test(clause) && (/\btax\b/i.test(clause) || tax)) {
      const text = tax ? tax.text.replace(/\d+(?:\.\d+)?%/, percent) : clause
      add(area('taxable'), 'tax-set-aside', clause, text, tax)
    }
    if (/\b(?:not renewing|isn['’]?t renewing|won['’]?t renew|no longer a client|contract (?:has )?ended)\b/i.test(subject)) {
      const rate = priorRate(subject)
      if (rate) add(rate.about, rate.key, message, message, rate)
      continue
    }
    // A follow-up may refer to a payment in a separate clause from the
    // payer's name. Reinforce the dated event before asking for a new one.
    if (/\b(?:payment|received|paid me)\b/i.test(clause) && /\b(?:today|yesterday)\b/i.test(clause)) {
      const previous = facts.filter(f => f.kind === 'event' && f.about === area('income') && paymentMatch(f, message, at))
      if (previous.length === 1) {
        const event = previous[0]!
        add(event.about, event.key, clause, event.text, event, 'event')
        continue
      }
    }
    const kind = direction(clause)
    if (kind && (kind === 'income' || /^(?:i (?:just )?)?(?:paid|bought|spent|purchased)\b/i.test(clause))) {
      if (/\b(?:bought|received|purchased|sent me)\b/i.test(clause) &&
          !currencyOf(clause) && !/\b(?:for|cost|income|spending|payment|money)\b/i.test(message)) continue
      const values = amounts(clause)
      if (values.length !== 1) continue
      const day = paymentDay(clause, at)
      const unit = currencyOf(clause) || currency
      const text = withCurrency(clause, unit)
        .replace(/\b(?:today|yesterday)\b/i, 'on ' + day)
      const key = kind + ' ' + day + ' ' + normalize(text)
      const prior = facts.find(f => f.about === area(kind) && f.kind === 'event' && paymentDay(f.text, f.validFrom) === day &&
        (currencyOf(f.text) || currency) === unit && (f.key === key || kind === 'income' && paymentMatch(f, clause, at)))
      if (!prior) add(area(kind), key, clause, text, undefined, 'event')
      else add(prior.about, prior.key, clause, prior.text, prior, 'event')
      continue
    }
    const editor = subject.match(/^([\p{L}'-]+) (?:edits |only does .*edits)/iu)
    if (editor && !/^i$/i.test(editor[1]!)) {
      const key = first(subject) + ' editing'
      const prior = facts.find(f => f.key === key)
      const scope = clauses[index + 1]
      const quote = scope && /^i edit/i.test(scope) ? message : subject
      const repeats = prior && !amounts(subject).length && /\blong\b/i.test(subject) && /\blong\b/i.test(prior.text)
        && /\bi edit .*reels/i.test(quote) && /\bi edit .*reels/i.test(prior.text)
      add(area('content'), key, quote, repeats ? prior.text : quote, prior)
    }
    if (startsOn(clause, at) && amounts(clause).length) {
      const values = amounts(clause).map(m => m[0].replaceAll(',', ''))
      const matching = rates.filter(f => values.includes(amounts(f.text)[0]?.[0].replaceAll(',', '') ?? ''))
      const prior = priorRate(subject) ?? priorRate(message) ?? (matching.length === 1 ? matching[0] : undefined)
      if (prior) {
        const after = clause.split(/\binstead of\b/i)[0]!
        const value = amounts(after).find(m => !amounts(prior.text).some(p => p[0].replaceAll(',', '') === m[0].replaceAll(',', '')))
        const old = amounts(prior.text)[0]?.[0]
        if (value && old) {
          const unit = currencyOf(clause) || currencyOf(prior.text) || currency
          const text = prior.text.replace(/[£€$]/, unit).replace(old, (currencyOf(prior.text) ? '' : unit) + value[0])
          add(prior.about, prior.key, message, text, prior)
          continue
        }
      }
    }
    if (/\bper\b/i.test(subject) && amounts(subject).length && !/\b(?:paid|spent|bought|owe|instead)\b/i.test(subject)) {
      const owner = clause.match(/([\p{L}'-]+)['’]s rate/iu)?.[1]
      const prior = priorRate(owner ?? subject)
      if (prior && owner && amounts(prior.text)[0]?.[0].replaceAll(',', '') === amounts(subject)[0]?.[0].replaceAll(',', '')) {
        add(prior.about, prior.key, clause, prior.text, prior)
        continue
      }
      const start = clauses[index + 1]
      const quote = start && /^we start/i.test(start) ? message.slice(message.indexOf(subject)) : subject
      const name = subject.split(/\s+(?:pays?|is|\(|[£€$]?\d)/i)[0]!
      const address = pages.find(p => p.address.endsWith('/' + normalize(name).replaceAll(' ', '-')))?.address
      const sameName = prior && normalize(prior.text).startsWith(normalize(name) + ' ')
      const text = withCurrency(quote, currency).replace(/\btoday (?=\d)/i, '')
      add(address ?? area('clients'), normalize(name) + ' rate', quote, text, sameName ? prior : undefined)
    }
  }
  return result
}
