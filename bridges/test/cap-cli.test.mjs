import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

function cap(args) {
  return spawnSync(process.execPath, ['tools/cap.mjs', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: process.env,
  })
}

test('compose prints semantic edges instead of an empty exact-only page', () => {
  const result = cap(['compose', 'read'])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /exact \(\d+\)/)
  assert.match(result.stdout, /semantic \((\d+)\)/)
  assert.match(result.stdout, /semantic \(0\)|semantic \([1-9]/)
})

test('safe chain prunes irreversible tools, not only destructive ones', () => {
  const refused = cap(['chain', 'job_output', 'job_kill', '--allow-incomplete'])
  assert.equal(refused.status, 1)
  assert.match(refused.stdout, /irreversible/)

  const allowed = cap(['chain', 'job_output', 'job_kill', '--allow-incomplete', '--allow-destructive'])
  assert.equal(allowed.status, 0, allowed.stderr)
  assert.match(allowed.stdout, /irreversible=yes/)
})
