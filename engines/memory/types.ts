export type Action = 'add' | 'change' | 'remove'

export interface Measures {
  // Decimal amount in whole hundredths. Keep SQLite and model JSON free of floats.
  amount?: string | null
  currency?: string | null
  flow?: 'income' | 'expense' | 'refund' | null
  person?: string | null
  role?: string | null
}

export interface Query {
  operation: 'remember' | 'recall' | 'rate' | 'income' | 'expense' | 'percent' | 'status'
  from?: string
  until?: string
  subject?: string
  scope?: 'all' | 'party' | 'topic'
  matches?: string[]
  language?: string
  offers?: string[]
  refund?: boolean
  total?: boolean
  unit?: string
  period?: string
  request?: string
}

export interface Observation extends Measures {
  settlementSubject?: string
  intent?: 'new' | 'same' | 'repeat' | 'correction' | 'detail' | 'sale-then-payment' | 'partial'
  when?: string
  validFrom?: string
  validUntil?: string
  about: string
  key: string
  kind: 'preference' | 'decision' | 'event' | 'unpaid' | 'ending' | 'detail' | 'pattern' | 'undated' | 'payment' | 'rate' | 'person' | 'currency' | 'percent'
  text: string
  confidence: number
  quote: string
  replaces: string
  action: Action | 'none'
  oldLine: string
  reason: string
}

export interface Notes {
  confirmations?: { id: string, decision: 'same' | 'new' | 'unclear' }[]
  missingFact?: string
  paymentIssue?: 'target' | 'details' | 'amount' | 'total'
  secret?: boolean
  query?: Query
  summary: string
  facts: Observation[]
  usedFacts?: string[]
  usedPages?: string[]
}

export interface Fact extends Measures {
  previousOffer?: string
  // Derived from the approval for this version, never stored on a second row.
  pending?: number
  corrected?: number
  id: string
  about: string
  key: string
  kind: Observation['kind']
  text: string
  source: string
  turn: string
  created: string
  validFrom: string
  validUntil: string | null
  replacedBy: string | null
  confidence: number
  lastUsed: string | null
  lastSeen: string
  days: number
  explicit: number
  profile: number
}

export interface Suggestion {
  id: string
  fact: string
  about: string
  action: Action
  beforeText: string
  afterText: string
  reason: string
  source: string
  turn: string
  correction: number
  mentioned: number
  status: 'pending' | 'accepted' | 'rejected' | 'superseded' | 'unclear' | 'repeat'
}

export interface Episode {
  id: string
  scope: 'session' | 'day'
  name: string
  summary: string
  at: string
  sources: string[]
}

export interface Context {
  profile: string[]
  pages: {address: string, text: string}[]
  facts: Pick<Fact, 'id' | 'about' | 'key' | 'text' | 'validFrom' | 'validUntil' | 'kind' | 'pending' | keyof Measures>[]
  episodes: {at: string, summary: string}[]
  corrections: {id: string, about: string, text: string}[]
}
