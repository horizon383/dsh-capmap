/**
 * The ledger's content identity.
 *
 * sha256 over the id-sorted capability entries: it identifies content rather than
 * bytes, so a scan and a scrubbed scan of the same capabilities agree even though
 * the surrounding statistics differ, and `tools/diff.mjs` can say whether two
 * ledgers hold the same capabilities without comparing 900 KB.
 *
 * Keys are sorted at every level before hashing, so rebuilding an entry with a
 * different key order (a re-serialization, a regenerated object) does not look
 * like a hand edit. Arrays keep their order: it carries meaning.
 *
 * Callers must recompute it after changing any entry. `tools/scrub-local-paths.mjs`
 * rewrites path values, so it recomputes before writing.
 */
import crypto from 'node:crypto'

/**
 * Canonical JSON value: object keys sorted, arrays as they are.
 * @param {unknown} value
 * @returns {unknown}
 */
export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) out[key] = canonical(value[key])
    return out
  }
  return value
}

/**
 * @param {{capabilities?: any[]}} ledger
 * @returns {string} hex sha256
 */
export function contentHashOf(ledger) {
  const sorted = [...(ledger?.capabilities ?? [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return crypto.createHash('sha256').update(JSON.stringify(sorted.map(canonical))).digest('hex')
}

/**
 * Sort entries by id, the canonical order the hash is defined over.
 * @param {any[]} capabilities
 */
export function sortById(capabilities) {
  return [...capabilities].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}
