import assert from 'node:assert/strict'
import test from 'node:test'
import { checkSnapshotVersion } from '../../lib/snapshot-guard.mjs'

test('matching snapshot and target versions pass quietly', () => {
  const result = checkSnapshotVersion({ snapshotVersion: '0.3.0-rc.1', targetVersion: '0.3.0-rc.1' })
  assert.equal(result.ok, true)
  assert.equal(result.stale, false)
  assert.equal(result.message, null)
})

test('a stale snapshot is refused by default', () => {
  const result = checkSnapshotVersion({ snapshotVersion: '0.2.2-rc.5', targetVersion: '0.3.0-rc.1' })
  assert.equal(result.ok, false)
  assert.equal(result.stale, true)
  assert.match(result.message, /captured on DSH 0\.2\.2-rc\.5/)
  assert.match(result.message, /target install is 0\.3\.0-rc\.1/)
})

test('--allow-stale-snapshot continues and says so', () => {
  const result = checkSnapshotVersion({
    snapshotVersion: '0.2.2-rc.5',
    targetVersion: '0.3.0-rc.1',
    allowStale: true,
  })
  assert.equal(result.ok, true)
  assert.equal(result.stale, true)
  assert.match(result.message, /allow-stale-snapshot/)
})

test('a snapshot without a recorded version warns but does not block', () => {
  const result = checkSnapshotVersion({ snapshotVersion: null, targetVersion: '0.3.0-rc.1' })
  assert.equal(result.ok, true)
  assert.equal(result.stale, false)
  assert.match(result.message, /does not record a harnessVersion/)
})

test('an unreadable target version is never treated as a match', () => {
  const result = checkSnapshotVersion({ snapshotVersion: '0.3.0-rc.1', targetVersion: null })
  assert.equal(result.ok, false)
  assert.equal(result.stale, true)
})
