#!/usr/bin/env node
import { planLimit, usageURL } from '@alrai/ai/catalog'
import { run } from './run.ts'

try {
  console.log(await run(process.argv.slice(2)))
} catch (error) {
  const message = error instanceof Error ? error.message : 'Alrai could not finish this command.'
  console.error(message)
  if (message.includes(planLimit)) console.error('Manage usage: ' + usageURL)
  process.exitCode = 1
}
