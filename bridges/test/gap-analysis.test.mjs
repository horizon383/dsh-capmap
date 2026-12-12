import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

test('gap analysis aggregates bridge families instead of raw prefixed ids', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'capmap-gap-'))
  try {
    for (const entry of ['capabilities.json', 'edges.json', 'bridges', 'lib']) {
      fs.cpSync(path.join(ROOT, entry), path.join(tmp, entry), { recursive: true })
    }
    const result = spawnSync(process.execPath, ['bridges/gap-analysis.mjs', '--stdout', '--json'], {
      cwd: tmp,
      encoding: 'utf8',
      env: process.env,
    })
    assert.equal(result.status, 0, result.stderr)
    const start = result.stdout.indexOf('{')
    assert.ok(start >= 0, 'expected JSON on stdout')
    const report = JSON.parse(result.stdout.slice(start))

    // The regression: completablePairs used to be 6 and projectedClean 124
    // because `path-scope-map:...` never matched the family `IMPLEMENTED` set.
    assert.equal(report.completablePairs, 12)
    assert.equal(report.projectedClean, 130)
    const pathScope = report.projections.find((item) => item.bridge === 'path-scope-map')
    assert.ok(pathScope, 'path-scope-map must appear once as a family')
    assert.equal(pathScope.implemented, true)
    assert.equal(pathScope.existingTypeOnlyCleaned, 36)
    assert.equal(pathScope.newPairsUnlocked, 26)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
