#!/usr/bin/env node
/**
 * Rebuild guard: the committed edges.json must be exactly what tools/edges.mjs
 * produces from the committed capabilities.json, in a directory that holds
 * nothing else.
 *
 * Why a clean room: running the builder inside the repository proves "this
 * working tree produces these bytes". Copying only the inputs (tools/, lib/,
 * capabilities.json, capmap.manifest.json) into a temp directory and building
 * there proves the weaker, more useful claim: no hidden input (raw/, another
 * snapshot, a stray file) takes part, so another machine can reproduce the graph.
 *
 * What this proves
 *   - the graph is not stale: a ledger change that never reached `npm run edges`
 *     fails here;
 *   - the build is deterministic and self-contained;
 *   - edges.json still points at the ledger bytes it was built from
 *     (`from.sha256`), which is independent of the edge rules themselves.
 *
 * What this does NOT prove
 *   - that the edge rules are right. Both sides run the same code, so a wrong
 *     rule is reproduced faithfully. Rule correctness needs a golden fixture and
 *     structural invariants checked without the builder.
 *
 *   node tools/rebuild-check.mjs [--edges <path>]
 *
 * Exit 0 = identical bytes, 2 = drifted or the rebuild failed.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const LEDGER = path.join(ROOT, 'capabilities.json')
const MANIFEST = path.join(ROOT, 'capmap.manifest.json')
const COMMITTED = path.join(ROOT, 'edges.json')

const argv = process.argv.slice(2)
const edgesAt = argv.indexOf('--edges')
const target = edgesAt === -1 ? COMMITTED : path.resolve(argv[edgesAt + 1])

function die(message) {
  console.error(message)
  process.exit(2)
}

if (!fs.existsSync(target)) die(`no such edges file: ${target}`)
if (!fs.existsSync(LEDGER)) die(`no such ledger: ${LEDGER}`)

const ledgerSha = crypto.createHash('sha256').update(fs.readFileSync(LEDGER)).digest('hex')

// --- clean room ------------------------------------------------------------
const room = fs.mkdtempSync(path.join(os.tmpdir(), 'capmap-room-'))
let freshBytes
let committedBytes

try {
  for (const dir of ['tools', 'lib']) {
    const from = path.join(ROOT, dir)
    if (!fs.existsSync(from)) die(`missing ${dir}/ in the repository`)
    fs.cpSync(from, path.join(room, dir), { recursive: true })
  }
  fs.copyFileSync(LEDGER, path.join(room, 'capabilities.json'))
  if (fs.existsSync(MANIFEST)) fs.copyFileSync(MANIFEST, path.join(room, 'capmap.manifest.json'))

  const out = path.join(room, 'edges.json')
  const run = spawnSync(process.execPath, [path.join(room, 'tools', 'edges.mjs'), '--out', out], {
    cwd: room,
    stdio: 'inherit',
  })
  if (run.error) die(`cannot run the builder: ${run.error.message}`)
  if (run.status !== 0) die(`the builder failed with status ${run.status}`)
  if (!fs.existsSync(out)) die('the builder exited 0 but wrote nothing')

  freshBytes = fs.readFileSync(out)
  committedBytes = fs.readFileSync(target)
} finally {
  fs.rmSync(room, { recursive: true, force: true })
}

let committed
try {
  committed = JSON.parse(committedBytes.toString('utf8'))
} catch (err) {
  die(`${target} is not valid JSON: ${String(err?.message ?? err)}`)
}

const bound = committed?.from?.sha256 ?? null
if (bound !== ledgerSha) {
  console.error(`${path.basename(target)} was built from a different ledger`)
  console.error(`  bound to:   ${bound ?? '(none)'}`)
  console.error(`  ledger now: ${ledgerSha}`)
  console.error('  run `npm run edges` (then `npm run counts`) to rebuild it')
  process.exit(2)
}

const manifestSha = fs.existsSync(MANIFEST) ? crypto.createHash('sha256').update(fs.readFileSync(MANIFEST)).digest('hex') : null
const boundManifest = committed?.from?.manifest?.sha256 ?? null
if (boundManifest !== manifestSha) {
  console.error(`${path.basename(target)} was built from a different manifest`)
  console.error(`  bound to:   ${boundManifest ?? '(none)'}`)
  console.error(`  manifest now: ${manifestSha ?? '(none)'}`)
  console.error('  a manifest-only change does not touch the ledger; run `npm run edges` (then `npm run counts`)')
  process.exit(2)
}

if (freshBytes.equals(committedBytes)) {
  const stats = committed.stats ?? {}
  console.log(
    `rebuild-check: identical in a clean room (${freshBytes.length} bytes, ledger sha256 ${ledgerSha.slice(0, 12)}, ` +
      `${stats.edges ?? '?'} edges: exact ${stats.byConfidence?.exact ?? '?'}, ` +
      `semantic ${stats.byConfidence?.semantic ?? '?'}, type-only ${stats.byConfidence?.['type-only'] ?? '?'})`,
  )
  console.log('note: this proves the graph is reproducible and not stale; not that the edge rules are right.')
  process.exit(0)
}

let fresh
try {
  fresh = JSON.parse(freshBytes.toString('utf8'))
} catch (err) {
  die(`the rebuilt graph is not valid JSON: ${String(err?.message ?? err)}`)
}

console.error(`${path.basename(target)} does not match a clean-room rebuild from capabilities.json`)

// Say which section drifted, not just "the bytes differ".
const sections = [
  ['edges', (doc) => doc.edges],
  ['projections', (doc) => doc.projections],
  ['stats', (doc) => doc.stats],
  ['notes', (doc) => doc.notes],
  ['format/from', (doc) => ({ format: doc.format, from: doc.from })],
]
const differing = sections.filter(([, pick]) => JSON.stringify(pick(committed)) !== JSON.stringify(pick(fresh)))
if (differing.length) {
  console.error(`  differing section(s): ${differing.map(([name]) => name).join(', ')}`)
}

const edgeKey = (edge) => `${edge.from} -> ${edge.to}`
const committedEdges = new Map((committed.edges ?? []).map((edge) => [edgeKey(edge), edge]))
const freshEdges = new Map((fresh.edges ?? []).map((edge) => [edgeKey(edge), edge]))
const added = [...freshEdges.keys()].filter((k) => !committedEdges.has(k))
const removed = [...committedEdges.keys()].filter((k) => !freshEdges.has(k))
const changed = [...freshEdges.keys()].filter(
  (k) => committedEdges.has(k) && JSON.stringify(committedEdges.get(k)) !== JSON.stringify(freshEdges.get(k)),
)

for (const [label, items] of [
  ['in the rebuild, missing from the file', added],
  ['in the file, gone from the rebuild', removed],
  ['present in both but different', changed],
]) {
  if (!items.length) continue
  console.error(`  ${label} (${items.length}):`)
  for (const item of items.slice(0, 10)) console.error(`    ${item}`)
  if (items.length > 10) console.error(`    ... ${items.length - 10} more`)
}
if (!added.length && !removed.length && !changed.length) {
  console.error('  the edge list is unchanged, so the drift is in the section(s) named above')
}

console.error('  run `npm run edges` (then `npm run counts`) and commit the result')
process.exit(2)
