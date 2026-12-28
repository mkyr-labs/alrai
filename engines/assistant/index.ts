import { id, localDay, now, terms } from '@alrai/kit'
import { selectedProvider, type Provider } from '@alrai/ai'
import { answerFromMemory, asksForPresent, currencies, currencyFor, currencyReply, financeNotice, itemWords, lookupText, Memory, needsDirection, numbers, period, possibleTotal, quoted, sameAmount, traceTurn, unknownPrice, verifyAmount, withoutParty,
  type Context, type Notes, type Query, type Turn } from '@alrai/memory'
import { correctPayment, currencyQuestion, isPayment, paymentQuestion, moneyLookup, missingClient, proposeMissed, sentForReview, unchecked } from './finance.ts'
import { extract, sensitive } from './notes.ts'
import { forChat, paymentDraft, safeReply } from './replies.ts'
import { lookups, reply, type PluginTools } from './tools.ts'

const unconfirmed = 'I can’t confirm that on your Map.'

function approval(memory: Memory, facts: Context['facts'], question: string, subject?: string) {
  const words = terms(subject && quoted(question, subject) ? subject : question)
  const matches = facts.filter(f => f.person && quoted(question, f.person) ||
    terms([f.person, f.key, f.text, f.about].join(' ')).some(term =>
      term.length >= 4 && words.some(word => word.startsWith(term))))
  // A suggested ID may disambiguate matches, never override the question.
  const target = matches.length === 1 ? matches[0] : matches.find(f => f.id === subject)
  return target ? memory.approval(target.id) : unconfirmed
}

function prepareQuery(query: Query, facts: Context['facts'], recent: { user: string }[], at: string) {
  if (!query.request || query.operation === 'remember' || query.operation === 'recall') return
  const question = query.request
  const payments = query.operation === 'income' || query.operation === 'expense'
  const requested = query.subject
  const referenced = requested && recent.slice(-3).some(t => quoted(t.user, requested))
  const contacts = [...new Set(facts.flatMap(f => f.person && (!payments || f.flow) ? [f.person] : []))]
    .sort((a, b) => b.length - a.length)
  const candidates = contacts.filter(name => name.split(' ').some((w, index) =>
    (w.length >= 4 || payments && query.scope === 'party' && !index && w.length >= 3) && quoted(question, w)))
  if (payments && query.scope === 'party' && requested && quoted(question, requested) &&
      candidates.filter(name => name.toLowerCase().startsWith(requested.toLowerCase() + ' ')).length > 1 &&
      !candidates.some(name => quoted(question, name))) return 'Which person or company do you mean?'
  const explicit = requested && quoted(question, requested) && (itemWords(requested).length > 1 ||
    facts.some(f => f.person && quoted(f.text, requested) && quoted(f.text, f.person))) ? requested : undefined
  const contact = explicit && itemWords(explicit).length > 1 ? explicit :
    contacts.find(name => quoted(question, name)) ?? explicit ?? (candidates.length === 1 ? candidates[0] : undefined)
  const shortName = requested && terms(requested).find(w => w.length >= 4 && quoted(question, w))
  if (!query.scope && contact) query.scope = 'party'
  query.subject = payments && query.scope === 'all' ? '' : query.scope === 'party' && contact ? contact :
    requested && quoted(question, requested) ? requested : shortName || contact || (referenced ? requested : '')
  if (payments && query.scope === 'party' && !query.subject && query.matches?.length === 1) {
    const picked = facts.find(f => f.id === query.matches![0] && f.kind === 'payment' && f.flow === query.operation)
    const previous = recent.at(-1)?.user
    if (picked?.person && previous && quoted(previous, picked.person) &&
        contacts.filter(name => quoted(previous, name)).length === 1) query.subject = picked.person
  }
  if (payments && query.scope === 'party' && !query.subject) {
    // Older receipts can have a named party only in the approved line.
    const picked = query.matches?.length === 1 && facts.find(f => f.id === query.matches![0] &&
      !f.person && f.kind === 'payment' && f.flow === query.operation)
    const words = itemWords(question)
    const names = picked && picked.text.split(/[^\p{L}]+/u).filter(w => words.includes(w.toLowerCase()) && quoted(question, w))
    if (!names || names.length !== 1) return 'Which person or company do you mean?'
    query.subject = names[0]
  }
  // A named payout may refer to a billing month, even though the
  // transfer arrived later. Validate the pick against active transfers.
  if (payments && query.scope === 'topic' && query.matches?.length === 1 && facts.some(f =>
    f.id === query.matches![0] && f.kind === 'payment' && f.amount &&
    (f.flow === query.operation || query.operation === 'expense' && f.flow === 'refund'))) return
  const descriptions = facts.filter(f => f.flow || f.kind === 'event').map(f => f.text)
  const party = query.scope === 'party' && query.subject
  const item = withoutParty(question, party && quoted(question, party) ? party : party && requested || '')
  const calendar = payments ? lookupText(item, descriptions, query.scope === 'topic' ? query.subject : '') : item
  const range = period(calendar, at, payments)
  if (calendar !== item && !range) query.period = ''
  const phrase = payments && query.period
  const verified = phrase && quoted(item, phrase) ? period(phrase, at, true) : undefined
  // A comparison with a known receipt can say "before" without
  // specifying a date. Keep real date boundaries ambiguous.
  if (payments && party && !phrase && range?.from === '' && query.matches?.length === 1 &&
      /\bbefore\b/i.test(item) && !period(item.replace(/\bbefore\b/i, ''), at, true)) {
    const anchor = facts.find(f => f.id === query.matches![0] && f.kind === 'payment' && f.flow === query.operation &&
      f.person === party && sameAmount(f, item))
    if (anchor) {
      query.until = localDay(anchor.validFrom)
      return
    }
  }
  // A normalized model label (e.g. "Q1 2027") may not be a verbatim
  // substring. A complete period in the member's question is sufficient.
  if (payments && (range?.from === '' || !range && phrase && calendar === item && !verified?.from)) return 'Which dates should I use?'
  Object.assign(query, range ?? (calendar === item ? verified : undefined))
}

// The reply call picks the lookup. Resolve IDs only against the facts
// that call actually saw, before the independent extraction can reorder them.
function lookupCommand(draft: string, request: string, context: Context): Query | undefined {
  const command = draft.match(/\[(INCOME|EXPENSE|PRICE)\]\s*(\{[^{}]*\})?/s)
  if (!command) return
  const operation = command[1] === 'PRICE' ? 'rate' : command[1] === 'INCOME' ? 'income' : 'expense'
  const query: Query = { operation, request }
  if (!command[2]) return query
  try {
    const data = JSON.parse(command[2])
    if (['all', 'topic', 'party'].includes(data.scope)) query.scope = data.scope
    if (typeof data.subject === 'string' && quoted(request, data.subject)) query.subject = data.subject
    if (typeof data.period === 'string' && quoted(request, data.period)) query.period = data.period
    if (typeof data.refund === 'boolean') query.refund = data.refund
    if (typeof data.total === 'boolean') query.total = data.total
    if (typeof data.language === 'string') query.language = data.language.toLowerCase().split('-')[0]
    if (operation === 'rate' && Array.isArray(data.offers)) {
      query.offers = data.offers.filter((line: unknown) => typeof line === 'string' && line.length <= 240)
    }
    if (['', 'hour', 'day', 'week', 'month', 'year'].includes(data.unit)) query.unit = data.unit
    if (Array.isArray(data.matches)) query.matches = context.facts.filter((_, i) =>
      data.matches.map(String).includes(String(i + 1))).map(f => f.id)
  } catch { /* A bare marker is still a lookup, never display the JSON. */ }
  return query
}

export async function chat(memory: Memory, message: string, session?: string, provider?: Provider,
  options?: { onPartial?: (text: string) => void, onReply?: (reply: string) => void, signal?: AbortSignal, tools?: PluginTools }) {
  if (!message.trim()) throw new Error('Enter a message.')
  const trace: { labels?: Record<string, unknown> } | undefined = process.env.ALRAI_TRACE === '1' ? {} : undefined
  const started = performance.now()
  memory.refresh()
  const at = now(memory.home)
  const today = localDay(at)
  const name = session || 's' + today
  const history = memory.recent(name, true)
  const recent = history.map(({ id, ...turn }) => turn)
  const privateInput = sensitive(message)
  if (privateInput) message = '[Private credential omitted]'
  let snapshot = memory.snapshot()
  const context = memory.recall(message, 2000, undefined, recent, undefined, snapshot)
  const ai = provider ?? selectedProvider()
  const tools = privateInput ? undefined : options?.tools
  const money = tools?.catalog.some(t => t.plugin === 'money') ? tools : undefined
  const deals = tools?.catalog.some(t => t.plugin === 'deals')
  // An old memory receipt can still be viewed on the Map. It must not be
  // selected as a payment source, correction target or duplicate in chat.
  const available = (f: Context['facts'][number]) => !money || !isPayment(f)
  if (money) context.facts = context.facts.filter(available)
  const facts = memory.facts().filter(available)
  const previous = history.at(-1)
  const usual = currencyFor(facts, snapshot.map)
  const pending = facts.filter(f => f.flow && f.turn === history.at(-1)?.id ||
    needsDirection(f) && history.some(t => t.id === f.turn && t.user === history.at(-1)?.user))
  for (const f of pending) {
    if (!context.facts.some(known => known.id === f.id)) context.facts.push(f)
  }
  const knownCurrencies = new Set(facts.flatMap(f => f.currency ? [f.currency] : []))
  const learned = !usual && (money || deals) && previous?.answer.split('\n').includes(currencyQuestion)
    ? currencyReply(message, knownCurrencies) : undefined
  const currency = learned ?? usual
  const currencyTargets = facts.filter(f => f.kind === 'payment' && !f.currency && history.some(t => t.id === f.turn))
  const unit = currencyTargets.length === 1 ? currencyReply(message, knownCurrencies) : undefined
  const currencyTarget = unit ? currencyTargets[0] : undefined
  if (currencyTarget && !context.facts.some(f => f.id === currencyTarget.id)) context.facts.push(currencyTarget)
  const signal = options?.signal
  const prompt = { today, currency, context: forChat(context), recent: recent.slice(-3), message }
  const turnId = id('t')
  // Commands, unverified figures and storage claims need the final
  // checks below. A partial reply is transient and never enters history.
  const partial = options?.onPartial && !privateInput ? (text: string) => {
    text = text.replace(/^\s*\[DRAFT\]\s*/, '')
    if (!text) return
    // Numbered steps are ordinary text. Hold other digits until a
    // potential price, card number or payment has been checked.
    const body = text.replace(/^\s*\d{1,2}[.)]\s+/gm, '')
    if (signal?.aborted || /[\[{\d£€$]/.test(body) || sensitive(text) || safeReply(text, 'partial') !== text) return
    options.onPartial?.(text)
  } : undefined
  const beforeReply = performance.now()
  const chatCount = context.facts.length
  const { draft, ran, attempted, unknownClient, amounts, edited, sent } = await reply(ai, prompt, name, turnId, signal, tools, partial)
  const replied = performance.now()
  const privateTurn = privateInput || sensitive(draft)
  const marker = draft.includes('[STATUS]') ? '[STATUS]' : draft.trim()
  const input = { at, today, context, recent, message, currency, pending, unpaid: facts.filter(f => f.kind === 'unpaid'), knownCurrencies, currencyTarget, unit, trace,
    confirmations: money ? [] : memory.confirmations(name),
    social: draft.includes('[SOCIAL]') }
  const prose = input.social || marker.startsWith('[DRAFT]')
  const command = !privateTurn && !prose ? lookupCommand(marker, message, context) : undefined
  // Don't preview yesterday's receipts when a provider sends a lookup
  // for a new amount. The second call can still classify a mixed request.
  const original = trace && command ? { ...command } : undefined
  const unclassified = command && withoutParty(message, command.scope === 'party' ? command.subject : '').replace(command.period || '', '')
  // A selected receipt's date or hyphenated product size is not
  // evidence that the member is reporting another payment.
  const digits = unclassified?.replace(/\b\d+[-‑]\p{L}+/gu, '').match(/\d+/g)
  const day = unclassified && command?.matches?.length && digits?.length && !currencies(unclassified).length
    ? period(unclassified, at, true)?.from : undefined
  const statedDay = day && (digits?.length === 1 && Number(day.slice(-2)) === Number(digits[0]) ||
    digits?.length === 2 && digits.some(n => Number(day.slice(-2)) === Number(n)) &&
    context.facts.some(f => command?.matches?.includes(f.id) && f.kind === 'payment' &&
      day === localDay(f.validFrom) && sameAmount(f, message)))
  const statement = unclassified && digits?.length && !statedDay && (!/[?？]/.test(message) ||
    currencies(unclassified).length > 0 && /[,.;!]\s+[^?？]+[?？]/.test(unclassified))
  const lookup = statement ? undefined : command
  const checkFigure = !command && !ran && !privateTurn && !prose &&
    /\d/.test(draft) && currencies(draft).length
  if (lookup || checkFigure) snapshot = memory.snapshot(snapshot)
  const { map } = snapshot
  const versions = money && (lookup || checkFigure) ? snapshot.versions.filter(available) : snapshot.versions
  const pages = lookup?.operation === 'rate' || checkFigure ? memory.pricePages(map, period(withoutParty(message, lookup?.subject), at)?.until) : []
  let answer = privateTurn ? 'Please keep passwords, keys and card numbers private.' :
    marker === '[STATUS]' ? approval(memory, context.facts, message) : safeReply(draft.replace(/\s*\[(?:SOCIAL|DRAFT)\]\s*/g, ''), prose ? 'draft' : 'reply')
  if (!privateTurn && marker.startsWith('[DRAFT]')) answer = paymentDraft(message, answer, facts)
  let lookupIds: string[] | undefined
  if (statement) answer = 'Understood.'
  else if (lookup && money && paymentQuestion(lookup)) {
    answer = prepareQuery(lookup, facts, recent, at) ?? await moneyLookup(money, lookup, name, turnId)
  } else if (lookup) {
    const clarification = prepareQuery(lookup, facts, recent, at)
    const result = clarification ? undefined : answerFromMemory(lookup, versions, at, message, currency, pages, memory.openPayments())
    if (result && lookup.operation === 'rate' && lookup.from && lookup.from > today && asksForPresent(message)) {
      const current = answerFromMemory({ ...lookup, from: undefined, until: undefined, matches: [] },
        versions, at, message, currency, memory.pricePages(map, today))
      if (current && current.answer !== result.answer) {
        result.answer = today + ' — ' + current.answer + '\n' + lookup.from + ' — ' + result.answer
        result.ids.push(...current.ids)
      }
    }
    lookupIds = result?.ids
    answer = clarification ?? result?.answer ?? financeNotice
    const known = new Set(context.facts.map(f => f.id))
    for (const f of versions) if (!known.has(f.id) && result?.ids.includes(f.id)) context.facts.push(f)
  } else if (checkFigure) {
    answer = verifyAmount(message, draft, versions, at, pages) ??
      (possibleTotal(message, draft, context.facts, at) ? financeNotice : answer)
  }
  signal?.throwIfAborted()
  // A currency answer can complete the preceding payment. Re-check the
  // original words and day, without replaying unrelated work or facts.
  // Even if this turn sent one command, another amount may still be missing.
  const resume = learned && previous && !currencies(previous.user).length ? previous : undefined
  const source = resume?.user ?? message
  const mayPropose = tools && (money || deals) && !edited && !privateTurn &&
    numbers(source).some(n => n.amount && (!n.unit || n.unit === 'k' || currencies(n.raw + n.unit).length))
  if (mayPropose && !currency && !prose && !ran && /\bcurrency\b.*\?/i.test(answer)) answer = currencyQuestion
  // Hold possible unverified figures, never a draft or an approval receipt.
  const waitForCheck = money && !command && !prose && (draft === unchecked || !ran && /\d/.test(draft) ||
    previous && !mayPropose && answer === currencyQuestion)
  if (!waitForCheck) options?.onReply?.(answer)

  const beforeExtraction = performance.now()
  let notes: Notes
  let task: string | undefined
  let correction: { person: string, amount: string } | undefined
  let warning: string | undefined
  try {
    const classified = await extract(ai, { ...input, amounts, missed: !!mayPropose, money: !!money, deal: deals && (!unknownClient || !!mayPropose),
      ...(resume && { message: resume.user, today: resume.day, at: resume.at, recent: recent.slice(0, -1), resume: message }) }, signal)
    notes = classified.notes
    task = classified.task
    correction = classified.correction
  } catch {
    notes = { facts: [], summary: '' }
    if (!signal?.aborted) warning = 'I couldn’t check this message. Could you repeat the details you want me to remember?'
  }
  const extracted = performance.now()
  let offered = false
  if (money && previous && correction && !edited && !notes.secret && !signal?.aborted) {
    const replacement = await correctPayment(money, correction, message, previous, name, turnId)
    if (replacement) {
      offered = true
      delete notes.missingFact
      answer = answer === unchecked || answer === currencyQuestion ? replacement : answer + '\n' + replacement
    }
  }
  if (money || deals) {
    const kept = new Set<Notes['facts'][number]>()
    const owned = notes.facts.filter(f => money && isPayment(f) || deals && f.kind === 'unpaid')
    if (mayPropose && (!lookup || task) && !correction && !notes.secret) {
      const lines = new Set<string>()
      let count = 0
      for (const fact of owned) {
        if (signal?.aborted) break
        if (unknownClient && fact.kind === 'unpaid' && fact.person === unknownClient) {
          kept.add(fact)
          continue
        }
        const offer = await proposeMissed(tools, fact, source, currency, name, turnId)
        if (fact.kind === 'unpaid' && (!offer || offer.notice === missingClient)) kept.add(fact)
        if (offer?.pending) count++
        if (offer?.notice && !answer.includes(offer.notice)) lines.add(offer.notice)
      }
      // The first reply was already shown. Append only the new requests so
      // the CLI can print the rest once and the desktop keeps the draft.
      if (count || lines.size) {
        offered = true
        const review = count && (sent ? 'I also sent ' + count + ' more for review.' : sentForReview(count))
        answer = [answer, review, ...lines].filter(Boolean).join('\n')
      }
    }
    // A client missing from Deals can still have an unpaid fact. Money
    // receipts, including incomplete ones, never get a second home.
    if (owned.length) {
      notes.facts = notes.facts.filter(f => !owned.includes(f) || f.kind === 'unpaid' && (kept.has(f) || !mayPropose && unknownClient))
      notes.summary = [...new Set(notes.facts.map(f => f.quote))].join(' ').slice(0, 360)
    }
    if (money) delete notes.paymentIssue
  }
  if (learned && !privateTurn && !notes.secret) {
    // A standalone answer is a preference only after our currency question.
    notes.facts = notes.facts.filter(f => f.kind === 'unpaid')
    for (const fact of notes.facts) fact.quote = message
    notes.facts.push({ kind: 'currency', currency: learned, text: 'My usual currency is ' + learned + '.',
      key: 'currency', about: 'map:business/finance', quote: message, action: 'none', confidence: 1,
      reason: 'You chose the currency.', replaces: '', oldLine: '' })
    delete notes.query
    delete notes.missingFact
    notes.summary = ''
    task = undefined
    answer += "\nI'll use " + learned + " when you don't name a currency; tell me if that changes."
  }
  // A proposal can end the tool loop before the model writes the requested
  // draft or answers a question. Only finish the quoted task, with no writes.
  if (sent && amounts.length && task && !prose && !signal?.aborted && !notes.secret) {
    const query = notes.query
    if (money && query && paymentQuestion(query)) {
      const result = prepareQuery(query, facts, recent, at) ?? await moneyLookup(money, query, name, turnId)
      answer += '\n' + result + '\nOnly approved payments count.'
    } else {
      try {
        const extra = await reply(ai, { ...prompt, message: task, recent: [...prompt.recent.slice(-2), { user: message, answer }] },
          name, turnId, signal, tools && lookups(tools))
        const text = extra.draft.replace(/^\s*\[DRAFT\]\s*/, '')
        if (!sensitive(text) && !/^\s*\[/.test(text)) answer += '\n' + safeReply(text, 'draft')
      } catch {
        if (!signal?.aborted) warning = 'I couldn’t finish the other request.'
      }
    }
  }
  // A number can be a name, filter or date. If there was no statement
  // to record, honor the first call's lookup even under a recall label.
  if (statement && !offered && !warning && !notes.facts.length && !notes.paymentIssue && !notes.missingFact) {
    // A bare marker leaves the actual scope and IDs to extraction.
    if (command?.scope || !notes.query || notes.query.operation === 'recall') notes.query = command
    // Unknown prices normally leave a provider's prose intact. A bare
    // command has no prose to preserve when no record matches.
    if (command?.operation === 'rate') answer = unknownPrice
  }
  // Keep the member's new facts, but don't replace a plugin answer with a memory lookup.
  if ((ran || attempted) && answer !== unchecked || prose || money && paymentQuestion(lookup) || lookup?.operation === 'rate' || notes.query?.operation === 'rate' && checkFigure ||
      notes.query?.operation === 'remember') delete notes.query
  const query = notes.query
  if (query && lookup && (!notes.facts.length || query.request === message)) {
    const fallback = lookup.scope === 'topic' && !lookup.matches?.length && query.operation === lookup.operation &&
      query.scope === 'topic' && query.matches?.length ? query.matches : undefined
    query.operation = lookup.operation
    if (lookup.scope || lookup.subject || lookup.matches) Object.assign(query, lookup)
    else if (lookup.from || lookup.until) query.period = lookup.period
    if (fallback) query.matches = fallback
  }
  if (query?.operation === 'status' || marker === '[STATUS]') {
    // The extraction classifier sometimes mistakes a business status
    // question for an approval check. Keep an actual answer intact.
    if (marker === '[STATUS]') answer = notes.facts.length || notes.paymentIssue || notes.missingFact
      ? 'Understood.' : approval(memory, context.facts, message, query?.subject)
    delete notes.query
  } else if (query && money && paymentQuestion(query)) {
    if (!signal?.aborted) {
      const result = prepareQuery(query, facts, recent, at) ?? await moneyLookup(money, query, name, turnId)
      answer = offered ? answer + '\n' + result + '\nOnly approved payments count.' : result
    }
    delete notes.query
  } else if (query) {
    const clarification = prepareQuery(query, facts, recent, at)
    if (clarification) {
      answer = clarification
      delete notes.query
    }
  }
  if (waitForCheck && !signal?.aborted) options?.onReply?.(answer)
  const turn: Turn = {
    id: turnId, session: name, at, user: message, answer,
    links: [...new Set([...context.facts.map(f => 'memory:' + f.id),
      ...context.facts.filter(f => notes.usedFacts?.includes(f.id)).map(f => f.about),
      ...context.pages.filter(p => notes.usedPages?.includes(p.address)).map(p => p.address)])]
  }
  if (privateTurn || notes.secret) {
    turn.user = '[Private credential omitted]'
    turn.answer = 'Please keep passwords, keys and card numbers private.'
    notes = { facts: [], summary: '' }
  }
  memory.remember(turn, notes, context, snapshot)
  if (trace && !privateTurn && !notes.secret) {
    const kind = command ? 'lookup' : input.social ? 'social' : prose ? 'draft' : marker === '[STATUS]' ? 'status' : 'reply'
    traceTurn(memory, turn, context, notes, trace.labels, original, kind, chatCount, lookupIds,
      [beforeReply - started, replied - beforeReply, beforeExtraction - replied, extracted - beforeExtraction,
        performance.now() - extracted], !!warning)
  }
  return { ...turn, answer: turn.notice ? turn.answer + '\n' + turn.notice : turn.answer, warning }
}
