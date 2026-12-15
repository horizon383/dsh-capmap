/**
 * Structural invariants of the committed graph, checked without importing
 * tools/edges.mjs: an independent reader of capabilities.json + edges.json.
 * If the generator and these rules ever disagree, one of them is wrong.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, 'capabilities.json'), 'utf8'))
const graph = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))

const entries = ledger.capabilities
const ids = new Set(entries.map((entry) => entry.id))
const consumers = entries.filter((entry) => entry.kind === 'tool' || entry.kind === 'mcp')
const consumerIds = new Set(consumers.map((entry) => entry.id))
const producerIds = new Set(
  consumers.filter((entry) => entry.outputSchema !== null && entry.outputSchema !== undefined).map((entry) => entry.id),
)

test('every edge endpoint is a ledger capability and no edge is a self-loop', () => {
  for (const edge of graph.edges) {
    assert.ok(ids.has(edge.from), `unknown from: ${edge.from}`)
    assert.ok(ids.has(edge.to), `unknown to: ${edge.to}`)
    assert.notEqual(edge.from, edge.to, `self-loop: ${edge.from}`)
    assert.ok(consumerIds.has(edge.from), `from is not a tool/mcp capability: ${edge.from}`)
    assert.ok(consumerIds.has(edge.to), `to is not a tool/mcp capability: ${edge.to}`)
  }
})

test('the producer set is exactly the tool/mcp entries with an output schema', () => {
  for (const edge of graph.edges) {
    assert.ok(producerIds.has(edge.from), `edge from a non-producer: ${edge.from}`)
  }
  assert.equal(graph.stats.producers, producerIds.size)
  assert.equal(graph.stats.consumers, consumerIds.size)
})

test('every edge tier is exact, semantic or type-only, and the counts add up', () => {
  const allowed = new Set(['exact', 'semantic', 'type-only'])
  const counted = { exact: 0, semantic: 0, 'type-only': 0 }
  for (const edge of graph.edges) {
    assert.ok(allowed.has(edge.confidence), `bad confidence: ${edge.confidence}`)
    counted[edge.confidence] += 1
  }
  assert.equal(graph.stats.edges, graph.edges.length)
  assert.deepEqual(graph.stats.byConfidence, counted)
})

test('scopeUnknown is counted the same way twice', () => {
  const flagged = graph.edges.filter((edge) => edge.scopeUnknown === true).length
  assert.equal(graph.stats.scopeUnknown, flagged)
})

test('edges are unique pairs and each carries at least one mapping', () => {
  const seen = new Set()
  for (const edge of graph.edges) {
    const key = `${edge.from} -> ${edge.to}`
    assert.equal(seen.has(key), false, `duplicate edge: ${key}`)
    seen.add(key)
    assert.ok(Array.isArray(edge.mappings) && edge.mappings.length > 0, `no mappings: ${key}`)
    assert.ok(Array.isArray(edge.provides) && edge.provides.length > 0, `no provides: ${key}`)
  }
})
