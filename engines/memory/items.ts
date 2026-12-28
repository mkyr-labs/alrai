import { terms } from '@alrai/kit'

export const filler = new Set('a an and are as at be by can do does for from has he her his how i in is it me my of on or our she that the their them they this to was we what when where which who with you'.split(' '))

// Only evidence about the item should narrow a list or connect two
// receipts. A shared party, unit, date or transaction verb is insufficient.
const general = new Set(('did have had been were will would could should please tell much many all every everything ' +
  'paid pay pays payment payments sent received got came made make spent spend cost costs price prices rate rates charge ' +
  'per total today yesterday now just last next month week year quarter').split(' '))

export function itemWords(text: string, exclude = '') {
  const omit = new Set(terms(exclude))
  return terms(text).filter(w => w.length >= 3 && !/\d/.test(w) && !omit.has(w) &&
    !filler.has(w) && !general.has(w)).map(w => w.replace(/sses$/, 'ss').replace(/([^s])s$/, '$1'))
}

// A role or rule can use different inflections in the question.
// Require two distinct stems, one matching a whole word. This is
// evidence for retrieving the named property, never a payer or amount.
export function matchesProperty(key: string, asked: Set<string>) {
  const words = itemWords(key.replaceAll('_', ' ')).filter(w => w.length >= 4)
  const stems = new Set(words.map(w => w.slice(0, 3)))
  if (stems.size < 2) return false
  const tokens = [...asked].filter(w => w.length >= 4)
  return words.every(w => tokens.some(t => t.startsWith(w.slice(0, 3)))) &&
    words.some(w => tokens.some(t => t.startsWith(w) || w.startsWith(t)))
}
