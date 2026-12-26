export type Action = 'add' | 'change' | 'remove'

export interface Observation {
  about: string
  key: string
  kind: 'preference' | 'decision' | 'event' | 'detail' | 'pattern'
  text: string
  confidence: number
  quote: string
  replaces: string
  action: Action | 'none'
  oldLine: string
  reason: string
}

export interface Notes {
  summary: string
  facts: Observation[]
  usedFacts?: string[]
  usedPages?: string[]
}

export interface Fact {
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
  status: 'pending' | 'accepted' | 'rejected' | 'superseded'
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
  facts: Pick<Fact, 'id' | 'about' | 'key' | 'text' | 'validFrom' | 'explicit'>[]
  episodes: {at: string, summary: string}[]
  corrections: {id: string, about: string, text: string}[]
}
