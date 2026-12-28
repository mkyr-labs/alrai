#!/usr/bin/env node
import { planLimit, usageURL } from '@alrai/ai/catalog'
import { run } from './run.ts'

try {
  let shown = ''
  const result = await run(process.argv.slice(2), undefined, reply => {
    shown = reply
    console.log(reply)
  })
  if (!shown) console.log(result)
  else if (result !== shown) {
    // Print the approval notice after the save, without echoing the reply.
    const rest = result.startsWith(shown + '\n') ? result.slice(shown.length + 1) :
      result.endsWith('\n' + shown) ? result.slice(0, -shown.length - 1) : result
    if (rest) console.log(rest)
  }
} catch (error) {
  const message = error instanceof Error ? error.message : 'Alrai could not finish this command.'
  console.error(message)
  if (message.includes(planLimit)) console.error('Manage usage: ' + usageURL)
  process.exitCode = 1
}
