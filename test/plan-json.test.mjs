/**
 * Locks the `plan --json` contract documented in docs/INTERFACE.md.
 * Only the promised half is asserted here: enums, ids and booleans. Scores,
 * floats and prose stay out on purpose, so a weight change does not read as a
 * contract break.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const CAP = path.join(ROOT, 'tools', 'cap.mjs')
const CONFIDENCE = ['exact', 'semantic', 'type-only']
const COVERAGE = ['complete', 'incomplete', 'unknown']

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
  assert.equal(json.suggestion, true)
  assert.equal(json.reasonCode, null)
  assert.equal(typeof json.goal, 'string')

  assert.ok(Array.isArray(json.paths))
  assert.ok(json.paths.length > 0 && json.paths.length <= 3, 'plans answer with one to three routes')

  // Candidate lists are allowed to be empty; their contents are not promised.
  for (const list of [json.starts, json.ends]) {
    assert.ok(Array.isArray(list))
    for (const endpoint of list) assert.equal(typeof endpoint.id, 'string')
  }

  for (const route of json.paths) {
    assert.equal(typeof route.from, 'string')
    assert.equal(typeof route.to, 'string')
    assert.equal(route.hops, route.path.length)
    assert.ok(route.path.length > 0)

    for (const step of route.path) {
      assert.equal(typeof step.node, 'string')
      // The hop exposes exactly the three fields that are promised; the rest of
      // the edge object belongs to the graph format, not to this contract.
      assert.equal(typeof step.edge.from, 'string')
      assert.equal(typeof step.edge.to, 'string')
      assert.ok(CONFIDENCE.includes(step.edge.confidence))
      assert.ok(COVERAGE.includes(step.coverage.status))
      assert.ok(Array.isArray(step.coverage.missing))
    }
  }

  // Prose is present but its wording is explicitly not part of the contract.
  assert.equal(typeof json.caveat, 'string')
})

test('a goal nobody matches is exit 1 with a reason code, not a crash', () => {
  const { status, json } = plan('xyzzy plugh frobnicate')
  assert.equal(status, 1)
  // Exit 1 still prints a usable document: an empty plan is an answer.
  assert.equal(json.contract, 'capmap-plan-json/1')
  assert.deepEqual(json.paths, [])
  assert.equal(json.reasonCode, 'no_candidates')
  assert.equal(typeof json.reason, 'string')
  assert.ok(json.reason.length > 0, 'an empty plan must say why it is empty')
})

test('a missing goal is a usage error', () => {
  const { status } = plan(null)
  assert.equal(status, 2)
})
