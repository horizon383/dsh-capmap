/**
 * The ledger's content identity.
 *
 * sha256 over the id-sorted capability entries: it identifies content rather than
 * bytes, so a scan and a scrubbed scan of the same capabilities agree even though
 * the surrounding statistics differ, and `tools/diff.mjs` can say whether two
 * ledgers hold the same capabilities without comparing 900 KB.
 *
 * Callers must recompute it after changing any entry. `tools/scrub-local-paths.mjs`
 * rewrites path values, so it recomputes before writing.
 */
import crypto from 'node:crypto'

/**
 * @param {{capabilities?: any[]}} ledger
 * @returns {string} hex sha256
 */
export function contentHashOf(ledger) {
  const sorted = [...(ledger?.capabilities ?? [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return crypto.createHash('sha256').update(JSON.stringify(sorted)).digest('hex')
}

/**
 * Sort entries by id, the canonical order the hash is defined over.
 * @param {any[]} capabilities
 */
export function sortById(capabilities) {
  return [...capabilities].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}
