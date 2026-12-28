import { isUtf8 } from 'node:buffer'

type Encoding = 'utf8' | 'utf8-bom' | 'utf-16le' | 'utf-16be' | 'windows-1252'
const ansi = new TextDecoder('windows-1252')
// Use the same character table in both directions, including € and smart quotes.
const characters = ansi.decode(Uint8Array.from({ length: 256 }, (_, i) => i))
const codes = new Map(Array.from(characters, (char, i) => [char, i]))

export function decode(bytes: Buffer) {
  let encoding: Encoding
  let text: string
  if ((bytes[0] === 255 && bytes[1] === 254) || (bytes[0] === 254 && bytes[1] === 255)) {
    encoding = bytes[0] === 255 ? 'utf-16le' : 'utf-16be'
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } else if (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) {
    encoding = 'utf8-bom'
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } else if (isUtf8(bytes)) {
    encoding = 'utf8'
    text = bytes.toString('utf8')
  } else {
    encoding = 'windows-1252'
    text = ansi.decode(bytes)
  }
  if (text.includes('\0')) throw new Error('This file contains non-text data.')
  return { text, encoding }
}

export function encode(text: string, encoding: Encoding = 'utf8') {
  // In Unicode mode a matched surrogate is unpaired. Buffer would replace it.
  if (/[\uD800-\uDFFF]/u.test(text)) throw new Error('Check the text for an incomplete character.')
  if (encoding === 'utf-16le' || encoding === 'utf-16be') {
    const bytes = Buffer.from('\uFEFF' + text, 'utf16le')
    return encoding === 'utf-16be' ? bytes.swap16() : bytes
  }
  if (encoding === 'windows-1252') {
    const bytes = Buffer.alloc(text.length)
    for (let i = 0; i < text.length; i++) {
      const code = codes.get(text[i]!)
      if (code === undefined) return Buffer.from(text)
      bytes[i] = code
    }
    // A changed sequence of ANSI bytes can look like valid UTF-8 on the next read.
    if (!isUtf8(bytes)) return bytes
  }
  return Buffer.from(encoding === 'utf8-bom' ? '\uFEFF' + text : text)
}
