/**
 * Runs the real tools/edges.mjs over the hand-written fixture in
 * test/fixtures/edges-golden.mjs and checks every expected edge against the
 * reason recorded there. Also checks the destructive-target counterexample
 * through the same graph search `chain` uses.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createGraph } from '../lib/graph.mjs'
import { destructiveGate, expectations, ledger, noEdge } from './fixtures/edges-golden.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

function buildFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capmap-golden-'))
  fs.cpSync(path.join(ROOT, 'lib'), path.join(dir, 'lib'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'tools'), { recursive: true })
  fs.copyFileSync(path.join(ROOT, 'tools', 'edges.mjs'), path.join(dir, 'tools', 'edges.mjs'))
  fs.writeFileSync(path.join(dir, 'capabilities.json'), JSON.stringify(ledger, null, 2) + '\n')
  const result = spawnSync(process.execPath, ['tools/edges.mjs'], { cwd: dir, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const graph = JSON.parse(fs.readFileSync(path.join(dir, 'edges.json'), 'utf8'))
  fs.rmSync(dir, { recursive: true, force: true })
  return graph
}

const graph = buildFixture()

/** Find the one edge for a pair, or undefined. */
function edgeFor(from, to) {
  return graph.edges.find((edge) => edge.from === from && edge.to === to)
}

for (const expected of expectations) {
  test(`golden edge ${expected.from} -> ${expected.to} is ${expected.confidence}: ${expected.why}`, () => {
    const edge = edgeFor(expected.from, expected.to)
    assert.ok(edge, `expected an edge for ${expected.from} -> ${expected.to}`)
    assert.equal(edge.confidence, expected.confidence, edge.why)
    assert.equal(edge.basis, expected.basis, edge.why)
    assert.deepEqual(edge.provides, expected.provides)
  })
}

for (const expected of noEdge) {
  test(`no edge ${expected.from} -> ${expected.to}: ${expected.why}`, () => {
    assert.equal(edgeFor(expected.from, expected.to), undefined, expected.why)
  })
}

test('a perfect edge into a destructive target still has no safe path', () => {
  const api = createGraph({ ledger, edges: graph })
  const edge = edgeFor(destructiveGate.from, destructiveGate.to)
  assert.ok(edge, 'the edge exists (the rule is about pairing, not about safety)')
  assert.equal(edge.confidence, 'exact')
  assert.equal(api.findPath(destructiveGate.from, destructiveGate.to), destructiveGate.safe)
  const allowed = api.findPath(destructiveGate.from, destructiveGate.to, { allowDestructive: true })
  assert.equal(allowed?.length, destructiveGate.allowDestructive)
})
