/**
 * The `raw/` snapshots are the only source of the tool list, so a snapshot from
 * another DSH release makes the ledger report tools the target install no longer
 * has — while the rest of the file still looks freshly scanned. Refuse that by
 * default; `--allow-stale-snapshot` downgrades it to a recorded warning.
 */
export function checkSnapshotVersion({ snapshotVersion, targetVersion, allowStale = false }) {
  const snapshot = snapshotVersion ?? null
  const target = targetVersion ?? null

  if (!snapshot) {
    return { ok: true, stale: false, message: 'raw/tools.json does not record a harnessVersion' }
  }
  if (!target) {
    return { ok: false, stale: true, message: 'cannot read the target DSH version from the install' }
  }
  if (snapshot === target) return { ok: true, stale: false, message: null }

  const message = `raw/ snapshots were captured on DSH ${snapshot}, but the target install is ${target}`
  return allowStale
    ? { ok: true, stale: true, message: `${message}; continuing because --allow-stale-snapshot was passed` }
    : { ok: false, stale: true, message }
}
