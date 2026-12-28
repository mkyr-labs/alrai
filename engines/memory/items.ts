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
