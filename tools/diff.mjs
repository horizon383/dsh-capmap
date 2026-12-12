#!/usr/bin/env node
/**
 * Compare two capability ledgers.
 *
 * Answers "what changed between these snapshots" without diffing 900 KB of JSON:
 * which capabilities were added, removed or changed (per top-level field), and
 * how the edge counts moved when an `edges.json` sits next to each ledger.
 *
 * The ledger's `contentHash` is a sha256 over the id-sorted capability entries,
 * computed before the statistics block exists, so it identifies content rather
 * than bytes: two scans with identical capabilities share it even when a count
 * line differs.
 *
 *   node tools/diff.mjs <old-ledger.json> <new-ledger.json>
 *   node tools/diff.mjs <old-ledger.json> <new-ledger.json> --json
 *
 * Exit code is 0 whether or not there are differences: this is a report, not a
 * gate. Use `--exit-code` to make it exit 1 when anything changed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { contentHashOf } from '../lib/ledger-hash.mjs'

export { contentHashOf }

/** Top-level fields that differ between two entries. */
export function changedFields(before, after) {
  const fields = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])
  const changed = []
  for (const field of [...fields].sort()) {
    const left = JSON.stringify(before?.[field] ?? null)
    const right = JSON.stringify(after?.[field] ?? null)
    if (left !== right) changed.push(field)
  }
  return changed
}

/** Summarize one changed value so the report stays readable. */
function short(value) {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'string') return value.length > 60 ? `${value.slice(0, 57)}...` : value
  if (Array.isArray(value)) return `[${value.length} item(s)]`
  if (typeof value === 'object') return `{${Object.keys(value).length} key(s)}`
  return String(value)
}

/** Edge counts beside a ledger, when that file exists. */
function edgeCounts(ledgerFile) {
  const candidate = path.join(path.dirname(ledgerFile), 'edges.json')
  try {
    const graph = JSON.parse(fs.readFileSync(candidate, 'utf8'))
    return {
      file: candidate,
      total: graph.stats?.edges ?? graph.edges?.length ?? 0,
      byConfidence: graph.stats?.byConfidence ?? null,
    }
  } catch {
    return null
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    console.error(`cannot read ${file}: ${String(err?.message ?? err)}`)
    process.exit(2)
  }
}

/**
 * @param {string} oldFile
 * @param {string} newFile
 */
export function diffLedgers(oldFile, newFile) {
  const before = readJson(oldFile)
  const after = readJson(newFile)
  const oldById = new Map((before.capabilities ?? []).map((entry) => [entry.id, entry]))
  const newById = new Map((after.capabilities ?? []).map((entry) => [entry.id, entry]))

  const added = [...newById.keys()].filter((id) => !oldById.has(id)).sort()
  const removed = [...oldById.keys()].filter((id) => !newById.has(id)).sort()
  const changed = []
  for (const id of [...oldById.keys()].filter((key) => newById.has(key)).sort()) {
    const fields = changedFields(oldById.get(id), newById.get(id))
    if (!fields.length) continue
    changed.push({
      id,
      fields,
      detail: fields.map((field) => ({ field, from: short(oldById.get(id)[field]), to: short(newById.get(id)[field]) })),
    })
  }

  const oldHash = contentHashOf(before)
  const newHash = contentHashOf(after)
  const oldEdges = edgeCounts(oldFile)
  const newEdges = edgeCounts(newFile)

  return {
    old: { file: oldFile, recordedHash: before.contentHash ?? null, computedHash: oldHash, capabilities: oldById.size },
    new: { file: newFile, recordedHash: after.contentHash ?? null, computedHash: newHash, capabilities: newById.size },
    sameContent: oldHash === newHash,
    // A recorded hash that does not match the content means the file was edited
    // by hand or produced by an older scanner.
    hashTrust: {
      old: before.contentHash ? before.contentHash === oldHash : null,
      new: after.contentHash ? after.contentHash === newHash : null,
    },
    added,
    removed,
    changed,
    edges: {
      old: oldEdges,
      new: newEdges,
      delta:
        oldEdges && newEdges
          ? {
              total: newEdges.total - oldEdges.total,
              byConfidence: Object.fromEntries(
                [...new Set([...Object.keys(oldEdges.byConfidence ?? {}), ...Object.keys(newEdges.byConfidence ?? {})])]
                  .sort()
                  .map((tier) => [tier, (newEdges.byConfidence?.[tier] ?? 0) - (oldEdges.byConfidence?.[tier] ?? 0)]),
              ),
            }
          : null,
    },
  }
}

function main() {
  const argv = process.argv.slice(2)
  const asJson = argv.includes('--json')
  const exitCode = argv.includes('--exit-code')
  const files = argv.filter((arg) => !arg.startsWith('--'))
  if (files.length !== 2) {
    console.error('usage: node tools/diff.mjs <old-ledger.json> <new-ledger.json> [--json] [--exit-code]')
    process.exit(2)
  }

  const report = diffLedgers(files[0], files[1])
  const changedAnything = report.added.length + report.removed.length + report.changed.length > 0 || !report.sameContent

  if (asJson) {
    console.log(JSON.stringify(report, null, 2))
    process.exit(exitCode && changedAnything ? 1 : 0)
  }

  console.log(`old: ${report.old.file}  (${report.old.capabilities} capabilities, content ${report.old.computedHash.slice(0, 12)})`)
  console.log(`new: ${report.new.file}  (${report.new.capabilities} capabilities, content ${report.new.computedHash.slice(0, 12)})`)
  if (report.sameContent) console.log('capability content is identical')
  for (const [side, trusted] of Object.entries(report.hashTrust)) {
    if (trusted === true) console.log(`note: ${side} ledger contentHash matches its content`)
    if (trusted === false) console.log(`warning: ${side} ledger contentHash does NOT match its content (edited by hand?)`)
  }
  console.log('')
  console.log(`added (${report.added.length})`)
  for (const id of report.added) console.log(`  + ${id}`)
  console.log(`removed (${report.removed.length})`)
  for (const id of report.removed) console.log(`  - ${id}`)
  console.log(`changed (${report.changed.length})`)
  for (const entry of report.changed) {
    console.log(`  ~ ${entry.id}  [${entry.fields.join(', ')}]`)
    for (const detail of entry.detail.slice(0, 4)) console.log(`      ${detail.field}: ${detail.from} -> ${detail.to}`)
    if (entry.detail.length > 4) console.log(`      ... ${entry.detail.length - 4} more field(s)`)
  }
  if (report.edges.delta) {
    const byTier = Object.entries(report.edges.delta.byConfidence)
      .map(([tier, delta]) => `${tier} ${delta >= 0 ? '+' : ''}${delta}`)
      .join(', ')
    console.log('')
    console.log(
      `edges: ${report.edges.old.total} -> ${report.edges.new.total} (${report.edges.delta.total >= 0 ? '+' : ''}${report.edges.delta.total}); ${byTier}`,
    )
  } else {
    console.log('')
    console.log('edges: no edges.json next to one or both ledgers, so only capabilities were compared')
  }

  process.exit(exitCode && changedAnything ? 1 : 0)
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) main()
