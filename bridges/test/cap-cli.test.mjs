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

/** Pull `semantic (N)` out of a compose page, or null. */
function semanticCount(text) {
  const match = /semantic \((\d+)\)/.exec(text)
  return match ? Number(match[1]) : null
}

test('compose prints semantic edges instead of an empty exact-only page', () => {
  const result = cap(['compose', 'read'])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /exact \(\d+\)/)
  // The old assertion matched `semantic (0)` too, so it could never fail.
  const semantic = semanticCount(result.stdout)
  assert.ok(semantic !== null, 'no semantic section at all')
  assert.ok(semantic > 0, `compose read reported ${semantic} semantic edges`)
})

test('safe chain prunes irreversible tools, not only destructive ones', () => {
  const refused = cap(['chain', 'job_output', 'job_kill', '--allow-incomplete'])
  assert.equal(refused.status, 1)
  assert.match(refused.stdout, /irreversible/)

  const allowed = cap(['chain', 'job_output', 'job_kill', '--allow-incomplete', '--allow-destructive'])
  assert.equal(allowed.status, 0, allowed.stderr)
  assert.match(allowed.stdout, /irreversible=yes/)
})

test('the chain header names the gates that were waived', () => {
  const safe = cap(['chain', 'web_search', 'web_fetch'])
  assert.equal(safe.status, 0, safe.stderr)
  assert.match(safe.stdout, /1 hop\(s\), safe mode\)/)

  const waived = cap(['chain', 'job_output', 'job_kill', '--allow-incomplete', '--allow-destructive'])
  assert.equal(waived.status, 0, waived.stderr)
  // Printing "safe mode" while --allow-destructive is on would be a claim the
  // reader cannot check.
  assert.match(waived.stdout, /waived\(incomplete\+destructive\)/)
  assert.doesNotMatch(waived.stdout, /safe mode/)

  const oneGate = cap(['chain', 'read', 'write', '--allow-incomplete'])
  assert.equal(oneGate.status, 0, oneGate.stderr)
  assert.match(oneGate.stdout, /waived\(incomplete\)/)
})
