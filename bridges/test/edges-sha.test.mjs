import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))
const COUNTS = fs.readFileSync(path.join(ROOT, 'docs', 'COUNTS.md'), 'utf8')

/** One number from docs/COUNTS.md, so this test never owns a second copy. */
function fromCounts(pattern) {
  const match = pattern.exec(COUNTS)
  assert.ok(match, `docs/COUNTS.md does not match ${pattern}`)
  return Number(match[1])
}

test('edges.json is bound to the current capabilities.json', () => {
  const ledgerBytes = fs.readFileSync(path.join(ROOT, 'capabilities.json'))
  const edges = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))
  const sha = crypto.createHash('sha256').update(ledgerBytes).digest('hex')
  assert.equal(edges.from.sha256, sha)
})

test('edges.json is bound to the current capmap.manifest.json', () => {
  const manifestBytes = fs.readFileSync(path.join(ROOT, 'capmap.manifest.json'))
  const edges = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))
  const sha = crypto.createHash('sha256').update(manifestBytes).digest('hex')
  assert.equal(edges.from.manifest?.sha256, sha)
})

test('the graph agrees with the published counts', () => {
  const edges = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))
  assert.equal(edges.stats.edges, fromCounts(/\| total \| (\d+) \|/))
  assert.equal(edges.stats.byConfidence.exact, fromCounts(/\| exact \| (\d+) \|/))
  assert.equal(edges.stats.byConfidence.semantic, fromCounts(/\| semantic \| (\d+) \|/))
  assert.equal(edges.stats.byConfidence['type-only'], fromCounts(/\| type-only \| (\d+) \|/))
  assert.equal(edges.stats.scopeUnknown, fromCounts(/scopeUnknown edges: (\d+)/))
})

test('golden: the graph totals as published (update together with docs/COUNTS.md)', () => {
  const edges = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))
  assert.deepEqual(edges.stats.byConfidence, { exact: 12, semantic: 64, 'type-only': 1165 })
  assert.equal(edges.stats.edges, 1241)
})
