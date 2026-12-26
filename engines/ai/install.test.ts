import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { installed } from './index.ts'

function profile(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'alrai-install-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return { USERPROFILE: home, HOME: home, LOCALAPPDATA: join(home, 'Local'), PATH: '' }
}

test('a fresh status check sees Claude Code installed outside the startup PATH', async t => {
  const env = profile(t)
  assert.equal(await installed('claude', env), false)
  const bin = join(env.USERPROFILE, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, process.platform === 'win32' ? 'claude.exe' : 'claude'), '', { mode: 0o755 })
  assert.equal(await installed('claude', env), true)
})

test('the SDK and its npm command on the Alrai launch PATH do not count as a Codex install', async t => {
  const env = profile(t)
  env.PATH = resolve(import.meta.dirname, '../../node_modules/.bin')
  assert.equal(await installed('codex', env), false)
  const bin = process.platform === 'win32'
    ? join(env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin')
    : join(env.HOME, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, process.platform === 'win32' ? 'codex.exe' : 'codex'), '', { mode: 0o755 })
  assert.equal(await installed('codex', env), true)
})
