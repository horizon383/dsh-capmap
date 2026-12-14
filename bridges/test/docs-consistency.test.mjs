import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

test('README and the output-schema extractor agree on the evaluation boundary', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  const source = fs.readFileSync(path.join(ROOT, 'lib', 'output-schemas.mjs'), 'utf8')

  assert.match(readme, /evaluates static literals/i)
  assert.match(readme, /trust boundary/i)
  assert.doesNotMatch(source, /never runs tool code/i)
  assert.match(source, /new Function/)
  assert.match(source, /trust boundary/i)
})

test('README still states the release boundaries', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  assert.match(readme, /MCP output schemas are mostly unknown, not absent/)
  assert.match(readme, /docs\/MCP-OUTPUT\.md/)
  assert.match(readme, /type-only/)
  assert.match(readme, /executor cannot call DSH tools/)
  assert.match(readme, /Only DSH host capabilities are covered/)
  assert.match(readme, /docs\/COUNTS\.md/)
})

test('README defines what makes a graph node', () => {
  // Without this definition a reader assumes every catalogued capability is in
  // the graph, and the two published counts look like a contradiction.
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  assert.match(readme, /What counts as a node/)
  assert.match(readme, /An edge starts at a capability whose output schema\s+is known/)
  assert.match(readme, /stays in\s+the ledger for search and inspection/)
  assert.match(readme, /answer different questions/)
})
