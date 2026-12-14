/**
 * The 0.3.0-rc.1 rescan: todo_write keeps its schema even though its name is a
 * constant, and the three tools the release removed are excluded rather than
 * left as schema-less ghosts.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, 'capabilities.json'), 'utf8'))
const graph = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))

const byId = new Map(ledger.capabilities.map((c) => [c.id, c]))

test('todo_write keeps its output schema through a constant tool name', () => {
  const entry = byId.get('tool:todo_write')
  assert.ok(entry, 'tool:todo_write must be in the ledger')
  assert.ok(entry.outputSchema, `outputSchema missing: ${entry.outputSchemaReason}`)
  assert.match(entry.outputSchemaSource, /dsh-tool-todo/)
})

test('todo_write is a producer again', () => {
  const out = graph.edges.filter((e) => e.from === 'tool:todo_write')
  assert.ok(out.length > 0, 'todo_write must produce at least one edge')
})

test('tools the install no longer registers are excluded and recorded', () => {
  for (const name of ['working_directory', 'cordis_inspect_list', 'cordis_inspect_query']) {
    assert.equal(byId.has(`tool:${name}`), false, `${name} should not be in the ledger`)
    assert.equal(graph.edges.some((e) => e.from === `tool:${name}`), false)
  }
  assert.ok(Array.isArray(ledger.snapshot?.removed))
  const removed = ledger.snapshot.removed.map((t) => t.name).sort()
  assert.deepEqual(removed, ['cordis_inspect_list', 'cordis_inspect_query', 'working_directory'])
  for (const item of ledger.snapshot.removed) assert.ok(item.reason.length > 0)
})

test('runtime-built tool names are not mistaken for removed tools', () => {
  // ds-bot builds these in a loop; the extractor cannot statically name them, but
  // the tools exist and must stay in the ledger.
  for (const name of ['attach_capability', 'detach_capability', 'prepare_ds_bot_issue']) {
    assert.ok(byId.has(`tool:${name}`), `${name} should stay in the ledger`)
    assert.match(byId.get(`tool:${name}`).outputSchemaReason, /builds its tool name at runtime/)
  }
})
