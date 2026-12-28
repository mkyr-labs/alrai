import manifest from './plugin.json' with { type: 'json' }
import { withContent } from './engine/store.ts'
import type { Change, Piece, Stage } from './content.ts'

export type * from './content.ts'
export { manifest }
type List = { command: 'ideas', tag?: string } | { command: 'pieces', platform?: string, stage?: Stage }

export function content(home: string, input: List): Piece[]
export function content(home: string, input: Change): Piece
export function content(home: string, input: List | Change) {
  if (!Object.hasOwn(manifest.commands, input.command)) throw new Error('Unknown Content Studio command.')
  return withContent(home, store => {
    switch (input.command) {
      case 'ideas': return store.list(true, input.tag)
      case 'pieces': return store.list(false, undefined, input.platform, input.stage)
      default: return store.apply(input)
    }
  })
}
