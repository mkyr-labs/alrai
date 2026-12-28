export type Format = 'post' | 'short-video' | 'long-video' | 'thread'
export type Stage = 'idea' | 'scripting' | 'ready' | 'scheduled' | 'posted'
export type Piece = {
  id: string, version: number, title: string, tag: string, format: Format | null, platform: string | null,
  stage: Stage, plannedDay: string | null, postedDay: string | null, link: string | null,
  scriptPath: string | null, deletedAt: string | null
}

type Target = { id: string, version?: number }
export type Change =
  | { command: 'idea', title: string, tag?: string }
  | (Target & { command: 'develop', format: Format, platform: string })

export function describe(piece: Piece) {
  return [piece.title, piece.tag && '#' + piece.tag, piece.format, piece.platform, piece.stage,
    piece.postedDay ?? piece.plannedDay, piece.link].filter(Boolean).join(' · ')
}
