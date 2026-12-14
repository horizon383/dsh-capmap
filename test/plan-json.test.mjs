/**
 * Locks the `plan --json` contract documented in docs/INTERFACE.md.
 * These assertions are the promise another agent is allowed to rely on: if one
 * of them starts failing, the contract changed and the doc must change with it.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const CAP = path.join(ROOT, 'tools', 'cap.mjs')

function plan(goal) {
  const args = [CAP, 'plan', ...(goal === null ? [] : [goal]), '--json']
  const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' })
  let json = null
  try {
    json = JSON.parse(result.stdout)
  } catch {
    json = null
  }
  return { status: result.status, json, stderr: result.stderr }
}

test('a matching goal returns the documented plan shape', () => {
  const { status, json } = plan('open a terminal and read its output')
  assert.equal(status, 0)
  assert.equal(json.contract, 'capmap-plan-json/1')
  assert.equal(json.command, 'plan')

  for (const field of ['goal', 'tokens', 'reason', 'waived', 'weak', 'starts', 'ends', 'paths', 'caveat']) {
    assert.ok(field in json, `missing top-level field: ${field}`)
  }
  assert.ok(Array.isArray(json.tokens))
  assert.ok(Array.isArray(json.paths))
  assert.ok(json.paths.length > 0 && json.paths.length <= 3, 'plans answer with one to three routes')

  for (const endpoint of [...json.starts, ...json.ends]) {
    assert.equal(typeof endpoint.id, 'string')
    assert.equal(typeof endpoint.score, 'number')
  }

  for (const route of json.paths) {
    for (const field of ['from', 'to', 'hops', 'path', 'coverage']) {
      assert.ok(field in route, `missing route field: ${field}`)
    }
    assert.equal(typeof route.from, 'string')
    assert.equal(typeof route.to, 'string')
    assert.equal(route.hops, route.path.length)
    assert.ok(route.path.length > 0)

    for (const step of route.path) {
      assert.equal(typeof step.node, 'string')
      for (const field of ['from', 'to', 'confidence', 'basis', 'mappings']) {
        assert.ok(field in step.edge, `missing edge field: ${field}`)
      }
      for (const field of ['status', 'filled', 'missing', 'defaults']) {
        assert.ok(field in step.coverage, `missing coverage field: ${field}`)
      }
      assert.ok(['complete', 'incomplete', 'unknown'].includes(step.coverage.status))
    }
  }

  // The caveat is part of the contract: a plan must never read as a guarantee.
  assert.match(json.caveat, /suggestion/i)
  assert.match(json.caveat, /not a guarantee/i)
})

test('a goal nobody matches is exit 1 with a reason, not a crash', () => {
  const { status, json } = plan('xyzzy plugh frobnicate')
  assert.equal(status, 1)
  assert.equal(json.contract, 'capmap-plan-json/1')
  assert.deepEqual(json.paths, [])
  assert.equal(typeof json.reason, 'string')
  assert.ok(json.reason.length > 0, 'an empty plan must say why it is empty')
})

test('a missing goal is a usage error', () => {
  const { status } = plan(null)
  assert.equal(status, 2)
})
