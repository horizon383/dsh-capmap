import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { contentHashOf } from '../../lib/ledger-hash.mjs'
import { changedFields, diffLedgers } from '../../tools/diff.mjs'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

function makeLedger(capabilities) {
  return { format: 'dsh-capabilities/1', contentHash: contentHashOf({ capabilities }), capabilities }
}

function writeTemp(dir, name, value) {
  const file = path.join(dir, name)
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
  return file
}

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-diff-'))
  try {
    return fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('the committed ledger records the hash of its own content', () => {
  const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, 'capabilities.json'), 'utf8'))
  assert.ok(ledger.contentHash, 'capabilities.json should carry a contentHash')
  assert.equal(ledger.contentHash, contentHashOf(ledger))
})

test('the hash ignores the statistics block and the entry order', () => {
  const a = { id: 'tool:a', semantics: { scope: 'local' } }
  const b = { id: 'tool:b', semantics: { scope: 'repo' } }
  const first = contentHashOf({ capabilities: [a, b], stats: { total: 2 } })
  const second = contentHashOf({ capabilities: [b, a], stats: { total: 99 } })
  assert.equal(first, second)
})

test('the hash ignores key order inside an entry', () => {
  // Re-serializing an entry must not look like a hand edit: keys are canonicalised
  // at every level before hashing, arrays keep their order.
  const one = contentHashOf({ capabilities: [{ id: 'tool:a', semantics: { scope: 'local', input: { p: { tag: 'path' } } } }] })
  const two = contentHashOf({ capabilities: [{ semantics: { input: { p: { tag: 'path' } }, scope: 'local' }, id: 'tool:a' }] })
  assert.equal(one, two)
})

test('a removed capability changes the hash', () => {
  const one = contentHashOf({ capabilities: [{ id: 'tool:a' }] })
  const two = contentHashOf({ capabilities: [{ id: 'tool:a' }, { id: 'tool:b' }] })
  assert.notEqual(one, two)
})

test('added, removed and changed capabilities are reported per field', () => {
  withTempDir((dir) => {
    const before = makeLedger([
      { id: 'tool:keep', description: 'same' },
      { id: 'tool:gone', description: 'removed' },
      { id: 'tool:edit', description: 'old', sideEffects: 'read' },
    ])
    const after = makeLedger([
      { id: 'tool:keep', description: 'same' },
      { id: 'tool:edit', description: 'new', sideEffects: 'read' },
      { id: 'tool:new', description: 'added' },
    ])
    const report = diffLedgers(writeTemp(dir, 'before.json', before), writeTemp(dir, 'after.json', after))
    assert.deepEqual(report.added, ['tool:new'])
    assert.deepEqual(report.removed, ['tool:gone'])
    assert.equal(report.changed.length, 1)
    assert.equal(report.changed[0].id, 'tool:edit')
    assert.deepEqual(report.changed[0].fields, ['description'])
    assert.equal(report.sameContent, false)
    assert.equal(report.hashTrust.old, true)
    assert.equal(report.hashTrust.new, true)
  })
})

test('edge counts are compared when an edges.json sits beside each ledger', () => {
  withTempDir((dir) => {
    const before = makeLedger([{ id: 'tool:a' }])
    const after = makeLedger([{ id: 'tool:a' }])
    writeTemp(dir, 'before.json', before)
    writeTemp(dir, 'after.json', after)
    // The diff reads <dir>/edges.json, so each side needs its own directory.
    const dirs = [path.join(dir, 'old'), path.join(dir, 'new')]
    for (const sub of dirs) fs.mkdirSync(sub)
    fs.copyFileSync(path.join(dir, 'before.json'), path.join(dirs[0], 'capabilities.json'))
    fs.copyFileSync(path.join(dir, 'after.json'), path.join(dirs[1], 'capabilities.json'))
    writeTemp(dirs[0], 'edges.json', { stats: { edges: 10, byConfidence: { exact: 2, semantic: 3, 'type-only': 5 } } })
    writeTemp(dirs[1], 'edges.json', { stats: { edges: 12, byConfidence: { exact: 2, semantic: 5, 'type-only': 5 } } })

    const report = diffLedgers(path.join(dirs[0], 'capabilities.json'), path.join(dirs[1], 'capabilities.json'))
    assert.equal(report.sameContent, true)
    assert.equal(report.edges.delta.total, 2)
    assert.deepEqual(report.edges.delta.byConfidence, { exact: 0, semantic: 2, 'type-only': 0 })
  })
})

test('a ledger whose recorded hash does not match its content is called out', () => {
  withTempDir((dir) => {
    const tampered = { format: 'dsh-capabilities/1', contentHash: 'deadbeef', capabilities: [{ id: 'tool:a' }] }
    const honest = makeLedger([{ id: 'tool:a' }])
    const report = diffLedgers(writeTemp(dir, 'a.json', tampered), writeTemp(dir, 'b.json', honest))
    assert.equal(report.hashTrust.old, false)
    assert.equal(report.hashTrust.new, true)
    assert.equal(report.sameContent, true)
  })
})

test('changedFields lists every differing top-level field, sorted', () => {
  assert.deepEqual(changedFields({ a: 1, b: 2, c: [1] }, { b: 3, c: [1], d: 4 }), ['a', 'b', 'd'])
  assert.deepEqual(changedFields({ a: 1 }, { a: 1 }), [])
})

test('the diff of two identical ledgers is empty and deterministic', () => {
  const ledger = makeLedger([{ id: 'tool:a', description: 'x' }])
  withTempDir((dir) => {
    const left = writeTemp(dir, 'left.json', ledger)
    const right = writeTemp(dir, 'right.json', ledger)
    const first = diffLedgers(left, right)
    const second = diffLedgers(left, right)
    assert.deepEqual(first, second)
    assert.equal(first.sameContent, true)
    assert.equal(first.added.length + first.removed.length + first.changed.length, 0)
  })
})
