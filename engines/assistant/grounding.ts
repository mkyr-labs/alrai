import { quoted, readOnly, type Context, type Memory, type Notes, type Observation } from '@alrai/memory'

function quantities(text: string) {
  return text.toLowerCase().replace(/(\d),(?=\d{3}\b)/g, '$1')
    .match(/\d+(?:\.\d+)?(?:\s*(?:%|mm|cm|km|kg|mg|ml|gb|mb|pm|am|g|m|h|x)\b|%)?/g)?.map(v => v.replaceAll(' ', '')) ?? []
}

function grounded(item: Observation, message: string, currency: string) {
  if (!quoted(message, item.quote)) return false
  const values = quantities(item.quote)
  const original = quantities(message)
  if (quantities(item.text + ' ' + item.reason).some(v => !values.includes(v) || !original.includes(v))) return false
  if (item.text.match(/[£$€]/g)?.some(u => !message.includes(u) && u !== currency)) return false
  return true
}

export function ground(notes: Notes, message: string, context: Context, details: ReturnType<Memory['details']>) {
  const { currency, explicit, total } = details
  if (total) notes.usedFacts = total.ids
  if (readOnly(message)) {
    notes.facts = []
    notes.summary = ''
    return
  }
  const count = notes.facts.length
  const inferred = notes.facts.filter(item => {
    if (!grounded(item, message, currency)) return false
    if (/\b(?:received|paid me|got paid)\b/i.test(item.text) && !item.about.split(/[:/]/).includes('income')) return false
    if (explicit.some(f => quoted(f.quote, item.quote) || quoted(item.quote, f.quote) || item.replaces && item.replaces === f.replaces)) return false
    if (/\b(?:log|saved?|record)\b/i.test(message) && /\bincome\b/i.test(message)) return false
    const target = context.facts.find(f => f.id === item.replaces || (f.about === item.about && (f.key === item.key || f.text === item.oldLine)))
    if (target) {
      // A one-off event or a different channel must not change a standing schedule.
      const schedule = /\b(?:mon|tues|wednes|thurs|fri|satur|sun)days?\b/i
      if ((schedule.test(target.text) || /schedule/i.test(target.key)) && !schedule.test(item.text)) return false
      if (item.kind === 'event' && !/\b(?:instead|correction|actually|cancel)\b/i.test(message)) return false
      if (/\breels?\b/i.test(target.text) !== /\breels?\b/i.test(item.text)) return false
      if (/\bper\b/i.test(target.text) && /\b(?:paid|owed|bought|mention)\b/i.test(item.text)) return false
    }
    return true
  })
  notes.facts = [...explicit, ...inferred].slice(0, 12)
  // Never preserve a fabricated amount or claim of a successful edit in the summary.
  if (explicit.length || inferred.length !== count || /\d|\bsaved\b|\brecorded\b/i.test(notes.summary)) {
    notes.summary = message.slice(0, 360)
  }
}
