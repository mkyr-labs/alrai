export type RecordInfo = {
  id: string, version: number, createdAt: string, updatedAt: string, deletedAt: string | null
}

type ClientFields = { name: string, kind: 'person' | 'company' | '', email: string, phone: string, notes: string }
export type Client = RecordInfo & ClientFields
export type ClientAdd = { command: 'client-add', name: string } & Partial<ClientFields>

// Only these messages can leave the engine. A bad field, SQLite or file error
// must never echo contact details or a member's path.
export class DealsError extends Error {}

export function text(value: unknown, label: string, limit = 200, optional = false) {
  if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > limit ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) || (limit <= 320 && /[\r\n\t]/.test(value)))
    throw new DealsError('Check ' + label + ' and use up to ' + limit + ' characters.')
  return value.trim()
}

export const matchName = (s: string) => s.normalize('NFC').toLowerCase().replace(/\s+/gu, ' ')

export function clientFields(input: Partial<ClientFields>): ClientFields {
  const { kind = '', phone = '', email = '', notes = '' } = input
  if (kind !== '' && kind !== 'person' && kind !== 'company') throw new DealsError('Choose person or company.')
  const address = text(email, 'the email address', 320, true)
  if (address && !/^[^\s@]+@[^\s@]+$/.test(address)) throw new DealsError('Check the email address.')
  return { name: text(input.name, 'the client name'), kind, email: address,
    phone: text(phone, 'the phone number', 80, true), notes: text(notes, 'the notes', 5000, true) }
}
