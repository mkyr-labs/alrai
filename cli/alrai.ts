#!/usr/bin/env node
import { run } from './run.ts'

try {
  console.log(await run(process.argv.slice(2)))
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Alrai could not finish this command.')
  process.exitCode = 1
}
