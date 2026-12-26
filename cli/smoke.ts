// Manual provider check. Never part of npm run check.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from './run.ts'

const home = mkdtempSync(join(tmpdir(), 'alrai-smoke-'))
process.env.ALRAI_HOME = home
delete process.env.ALRAI_NOW
const durations: number[] = []
const pit = 'map:business/clients/pit'

async function ask(session: string, message: string) {
  const start = performance.now()
  const turn = JSON.parse(await run(['chat', message, '--session', session, '--json']))
  const seconds = (performance.now() - start) / 1000
  durations.push(seconds)
  console.log(`${message}\n${turn.answer} (${seconds.toFixed(1)} s)`)
  if (turn.warning) throw new Error('Memory extraction failed.')
  return String(turn.answer).split('\n')[0]!
}

try {
  console.log('Four real chat turns in a temporary home. Each turn uses chat, then memory.')
  await run(['clock', 'set', '2026-01-01'])
  await ask('first', 'My client Pit wants invoices on the 1st')
  const suggestions = JSON.parse(await run(['memory', 'suggestions', '--json']))
  const add = suggestions.find((s: {about: string, action: string}) => s.about === pit && s.action === 'add')
  if (!add) throw new Error('Expected an add suggestion for Pit.')
  console.log(await run(['memory', 'accept', add.id]))
  await run(['clock', 'set', '2026-01-11'])
  const question = 'When does Pit want his invoices? Give the ordinal day only.'
  if (!/\b(1st|first)\b/i.test(await ask('later', question))) throw new Error('Expected the 1st after ten days.')
  await ask('later', 'Pit now wants them on the 15th')
  if (!/\b(15th|fifteenth)\b/i.test(await ask('exam', question))) throw new Error('Expected the 15th after the correction.')
  const history = await run(['memory', 'show'])
  console.log(history)
  if (!history.includes('[replaced') || !(await run(['memory', 'suggestions'])).includes('change in Business → Clients → Pit')) {
    throw new Error('Expected a replaced fact and a pending Map change.')
  }
  const search = ['search', 'Pit', '--json']
  const before = await run(search)
  rmSync(join(home, '.index'), { recursive: true })
  await run(['index', 'rebuild'])
  if (before !== await run(search)) throw new Error('Search results changed after rebuilding.')
  console.log('PASS  Memory, correction history and search rebuild.')
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Smoke check failed.')
  process.exitCode = 1
} finally {
  if (durations.length) {
    const mean = durations.reduce((sum, t) => sum + t) / durations.length
    console.log(`${durations.length} completed turns averaged ${mean.toFixed(1)} s including memory.`)
  }
  rmSync(home, { recursive: true, force: true })
}
