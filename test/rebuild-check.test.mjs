/**
 * The rebuild guard must fail on drift and pass on the committed graph.
 * A guard that only ever passes is worse than no guard.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const TOOL = path.join(ROOT, 'tools', 'rebuild-check.mjs')
const EDGES = path.join(ROOT, 'edges.json')

function run(args = []) {
  return spawnSync(process.execPath, [TOOL, ...args], { cwd: ROOT, encoding: 'utf8' })
}

function withTamperedEdges(mutate) {
  const doc = JSON.parse(fs.readFileSync(EDGES, 'utf8'))
  mutate(doc)
  const file = path.join(os.tmpdir(), `capmap-tampered-${process.pid}-${Date.now()}-${Math.random()}.json`)
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n')
  const result = run(['--edges', file])
  fs.rmSync(file, { force: true })
  return result
}

test('the committed graph passes the rebuild guard', () => {
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /rebuild-check: identical in a clean room/)
  // The guard must state what it does not prove; silence here would invite over-trust.
  assert.match(result.stdout, /not that the edge rules are right/)
})

test('a drift outside the edge list names the section that moved', () => {
  const result = withTamperedEdges((doc) => {
    // Projections come from the manifest, not the ledger: an edge-only diff
    // message would mislead here, so the report has to name the section.
    doc.projections.edges = doc.projections.edges.slice(0, -1)
  })
  assert.equal(result.status, 2)
  assert.match(result.stderr, /differing section\(s\): projections/)
  assert.match(result.stderr, /edge list is unchanged/)
})

test('a dropped edge is caught', () => {
  const result = withTamperedEdges((doc) => {
    doc.edges = doc.edges.slice(0, -1)
    doc.stats.edges = doc.edges.length
  })
  assert.equal(result.status, 2)
  assert.match(result.stderr, /does not match a clean-room rebuild/)
  assert.match(result.stderr, /missing from the file/)
})

test('an extra edge is caught', () => {
  const result = withTamperedEdges((doc) => {
    doc.edges.push({ ...doc.edges[0], to: 'tool:does-not-exist' })
    doc.stats.edges = doc.edges.length
  })
  assert.equal(result.status, 2)
  assert.match(result.stderr, /gone from the rebuild/)
})

test('a graph bound to another ledger never passes', () => {
  const result = withTamperedEdges((doc) => {
    doc.from.sha256 = '0'.repeat(64)
  })
  assert.equal(result.status, 2)
  assert.match(result.stderr, /built from a different ledger/)
})

test('a manifest-only change is reported, even though the ledger did not move', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capmap-manifest-drift-'))
  try {
    for (const entry of ['lib', 'tools', 'capabilities.json', 'capmap.manifest.json', 'edges.json']) {
      fs.cpSync(path.join(ROOT, entry), path.join(dir, entry), { recursive: true })
    }
    const manifest = path.join(dir, 'capmap.manifest.json')
    fs.writeFileSync(manifest, fs.readFileSync(manifest, 'utf8') + ' ')
    const result = spawnSync(process.execPath, [path.join(dir, 'tools', 'rebuild-check.mjs')], {
      cwd: dir,
      encoding: 'utf8',
    })
    assert.equal(result.status, 2, result.stderr)
    assert.match(result.stderr, /built from a different manifest/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a missing edges file is a failure, not a pass', () => {
  const result = run(['--edges', path.join(os.tmpdir(), `no-such-edges-${process.pid}.json`)])
  assert.equal(result.status, 2)
  assert.match(result.stderr, /no such edges file/)
})
