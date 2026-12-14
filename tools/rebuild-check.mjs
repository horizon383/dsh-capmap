#!/usr/bin/env node
/**
 * Rebuild guard: the committed edges.json must be exactly what tools/edges.mjs
 * produces from the capabilities.json that is committed right now.
 *
 * What this proves
 *   - the graph is not stale: it was regenerated from this ledger, so a ledger
 *     change that was never followed by `npm run edges` fails here;
 *   - the builder is deterministic: two runs over the same input produce the
 *     same bytes;
 *   - edges.json still points at the ledger bytes it was built from
 *     (`from.sha256`), which is independent of the edge rules themselves.
 *
 * What this does NOT prove
 *   - that the edge rules are right. Both sides run the same code, so a wrong
 *     rule is reproduced faithfully on both sides. Rule correctness is covered
 *     by the unit tests under bridges/test and test/, not here.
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
const COMMITTED = path.join(ROOT, 'edges.json')
const BUILDER = path.join(HERE, 'edges.mjs')

const argv = process.argv.slice(2)
const edgesAt = argv.indexOf('--edges')
const target = edgesAt === -1 ? COMMITTED : path.resolve(argv[edgesAt + 1])

function die(message) {
  console.error(message)
  process.exit(2)
}

if (!fs.existsSync(target)) die(`no such edges file: ${target}`)
if (!fs.existsSync(LEDGER)) die(`no such ledger: ${LEDGER}`)

const ledgerBytes = fs.readFileSync(LEDGER)
const ledgerSha = crypto.createHash('sha256').update(ledgerBytes).digest('hex')

const tmp = path.join(os.tmpdir(), `capmap-rebuild-${process.pid}-${Date.now()}.json`)
const run = spawnSync(process.execPath, [BUILDER, '--out', tmp], { cwd: ROOT, stdio: 'inherit' })
if (run.error) die(`cannot run ${BUILDER}: ${run.error.message}`)
if (run.status !== 0) die(`edges.mjs failed with status ${run.status}`)
if (!fs.existsSync(tmp)) die('edges.mjs exited 0 but wrote nothing')

const freshBytes = fs.readFileSync(tmp)
const committedBytes = fs.readFileSync(target)
fs.rmSync(tmp, { force: true })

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

if (freshBytes.equals(committedBytes)) {
  const stats = committed.stats ?? {}
  console.log(
    `rebuild-check: identical (${freshBytes.length} bytes, sha256 ${ledgerSha.slice(0, 12)} of the ledger, ` +
      `${stats.edges ?? '?'} edges: exact ${stats.byConfidence?.exact ?? '?'}, ` +
      `semantic ${stats.byConfidence?.semantic ?? '?'}, type-only ${stats.byConfidence?.['type-only'] ?? '?'})`,
  )
  console.log('note: this proves the graph is not stale; it does not prove the edge rules are right.')
  process.exit(0)
}

let fresh
try {
  fresh = JSON.parse(freshBytes.toString('utf8'))
} catch (err) {
  die(`the rebuilt graph is not valid JSON: ${String(err?.message ?? err)}`)
}

const fmt = (doc) => {
  const s = doc?.stats ?? {}
  return `${s.edges ?? '?'} edges (exact ${s.byConfidence?.exact ?? '?'}, semantic ${s.byConfidence?.semantic ?? '?'}, type-only ${s.byConfidence?.['type-only'] ?? '?'})`
}
console.error(`${path.basename(target)} does not match a fresh build from capabilities.json`)
console.error(`  committed: ${fmt(committed)}`)
console.error(`  rebuilt:   ${fmt(fresh)}`)

const key = (edge) => `${edge.from} -> ${edge.to}`
const committedEdges = new Map((committed.edges ?? []).map((edge) => [key(edge), edge]))
const freshEdges = new Map((fresh.edges ?? []).map((edge) => [key(edge), edge]))
const added = [...freshEdges.keys()].filter((k) => !committedEdges.has(k))
const removed = [...committedEdges.keys()].filter((k) => !freshEdges.has(k))
const changed = [...freshEdges.keys()].filter(
  (k) => committedEdges.has(k) && JSON.stringify(committedEdges.get(k)) !== JSON.stringify(freshEdges.get(k)),
)

let shown = 0
for (const list of [
  ['in the rebuild, missing from the file', added],
  ['in the file, gone from the rebuild', removed],
  ['present in both but different', changed],
]) {
  const [label, items] = list
  if (!items.length) continue
  console.error(`  ${label} (${items.length}):`)
  for (const item of items.slice(0, 10)) {
    console.error(`    ${item}`)
    shown += 1
  }
  if (items.length > 10) console.error(`    ... ${items.length - 10} more`)
}
if (!shown) console.error('  the edge list is unchanged, so the difference is in stats, notes or ordering')

console.error('  run `npm run edges` (then `npm run counts`) and commit the result')
process.exit(2)
