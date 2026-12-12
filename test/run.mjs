#!/usr/bin/env node
/**
 * CI entry point: run only checks that need nothing but Node — no DSH
 * installation, no profile, no network.
 *
 *   1. bridge unit tests (bridges/test/*.test.mjs)
 *   2. the offline `local-roundtrip` chain, which asserts byte equality
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' })
  if (result.error) {
    console.error(result.error.message)
    process.exit(1)
  }
  if (result.status !== 0) {
    console.error(`failed: node ${args.join(' ')}`)
    process.exit(result.status ?? 1)
  }
}

const testDir = path.join(root, 'bridges', 'test')
const tests = fs
  .readdirSync(testDir)
  .filter((name) => name.endsWith('.test.mjs'))
  .sort()
  .map((name) => path.join('bridges', 'test', name))

if (tests.length === 0) {
  console.error('no bridge tests found')
  process.exit(1)
}

console.log(`running ${tests.length} bridge test file(s)`)
run(['--test', ...tests])

console.log('running chains/local-roundtrip.json')
run(['tools/run-spec.mjs', 'chains/local-roundtrip.json'])

console.log('offline checks passed')
