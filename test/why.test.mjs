/**
 * `cap why` must answer "where is it blocked", with stable reason codes:
 * type-only-edge, destructive-target, required-fields, no-path, reachable.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createGraph } from '../lib/graph.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const CAP = path.join(ROOT, 'tools', 'cap.mjs')

function entry(id, fields = {}) {
  return {
    id: `tool:${id}`,
    kind: 'tool',
    name: id,
    description: '',
    inputSchema: fields.inputSchema ?? { type: 'object', properties: {} },
    outputSchema: fields.outputSchema ?? null,
    sideEffects: fields.sideEffects ?? 'read',
    irreversible: fields.irreversible ?? false,
    typeSignature: { input: null, output: null },
    semantics: { scope: 'local', input: {}, output: {} },
  }
}

const ledger = {
  format: 'dsh-capabilities/1',
  capabilities: [
    entry('a', { outputSchema: { type: 'object', properties: { text: { type: 'string' } } } }),
    entry('b'),
    entry('c', { inputSchema: { type: 'object', properties: { body: { type: 'string' } } } }),
    entry('d', { inputSchema: { type: 'object', properties: { body: { type: 'string' } } }, sideEffects: 'destructive', irreversible: true }),
    entry('e', {
      inputSchema: {
        type: 'object',
        properties: { body: { type: 'string' }, other: { type: 'string' } },
        required: ['other'],
      },
    }),
    entry('f'),
  ],
}

const confidenceByTo = { 'tool:b': 'semantic', 'tool:c': 'type-only', 'tool:d': 'semantic', 'tool:e': 'semantic' }
const edges = {
  edges: ['tool:b', 'tool:c', 'tool:d', 'tool:e'].map((to) => ({
    from: 'tool:a',
    to,
    confidence: confidenceByTo[to],
    basis: 'tag+scope',
    provides: confidenceByTo[to] === 'type-only' ? [] : ['body'],
    mappings: [{ fromField: 'text', toField: 'body', fromTag: 'text', toTag: 'text', fromScope: 'local', toScope: 'local' }],
    why: 'fixture',
  })),
}
const graph = createGraph({ ledger, edges })

test('reachable: a safe path is reported with no blockers', () => {
  const why = graph.whyPath('tool:a', 'tool:b')
  assert.equal(why.reachable, true)
  assert.deepEqual(why.reasonCodes, [])
  assert.deepEqual(why.requiredGates, [])
  assert.equal(why.path.length, 1)
  assert.equal(why.path[0].edge.confidence, 'semantic')
})

test('type-only-edge: only a type-only edge connects the pair', () => {
  const why = graph.whyPath('tool:a', 'tool:c')
  assert.equal(why.reachable, false)
  assert.deepEqual(why.reasonCodes, ['type-only-edge'])
  assert.deepEqual(why.requiredGates, ['loose'])
  assert.match(why.blockers[0].detail, /is type-only/)
  assert.equal(why.blockers[0].hop, 1)
})

test('destructive-target: the only path enters a destructive or irreversible tool', () => {
  const why = graph.whyPath('tool:a', 'tool:d')
  assert.equal(why.reachable, false)
  assert.deepEqual(why.reasonCodes, ['destructive-target'])
  assert.deepEqual(why.requiredGates, ['allowDestructive'])
  assert.match(why.blockers[0].detail, /destructive/)
})

test('required-fields: the target keeps a required field unfilled', () => {
  const why = graph.whyPath('tool:a', 'tool:e')
  assert.equal(why.reachable, false)
  assert.deepEqual(why.reasonCodes, ['required-fields'])
  assert.deepEqual(why.requiredGates, ['allowIncomplete'])
  assert.match(why.blockers[0].detail, /missing required fields \[other\]/)
})

test('no-path: even every waiver finds nothing', () => {
  const why = graph.whyPath('tool:a', 'tool:f')
  assert.equal(why.reachable, false)
  assert.deepEqual(why.reasonCodes, ['no-path'])
  assert.deepEqual(why.requiredGates, [])
})

test('cli: --json exposes the same contract on the real graph', () => {
  const result = spawnSync(
    process.execPath,
    [CAP, 'why', 'tool:web_search', 'tool:web_fetch', '--json'],
    { cwd: ROOT, encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr)
  const doc = JSON.parse(result.stdout)
  assert.equal(doc.contract, 'capmap-why-json/1')
  assert.equal(doc.reachable, true)
  assert.deepEqual(doc.reasonCodes, [])
})

test('cli: a blocked pair prints one human line with the reason codes', () => {
  const result = spawnSync(process.execPath, [CAP, 'why', 'tool:job_output', 'tool:job_kill'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  assert.equal(result.status, 1, result.stderr)
  const first = result.stdout.split('\n')[0]
  assert.match(first, /blocked/)
  assert.match(first, /destructive-target|required-fields/)
  assert.match(result.stdout, /needs --/)
})
