import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))
const COUNTS = fs.readFileSync(path.join(ROOT, 'docs', 'COUNTS.md'), 'utf8')

function fromCounts(pattern) {
  const match = pattern.exec(COUNTS)
  assert.ok(match, `docs/COUNTS.md does not match ${pattern}`)
  return Number(match[1])
}

test('gap analysis aggregates bridge families instead of raw prefixed ids', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'capmap-gap-'))
  try {
    for (const entry of ['capabilities.json', 'edges.json', 'bridges', 'lib', 'capmap.manifest.json']) {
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
    // The expected values are the published ones, not a second copy.
    assert.equal(report.completablePairs, fromCounts(/pairs a bridge could unlock: \*\*(\d+)\*\*/))
    assert.equal(report.projectedClean, fromCounts(/clean pairs after the implemented bridges: \*\*(\d+)\*\*/))
    const pathScope = report.projections.find((item) => item.bridge === 'path-scope-map')
    assert.ok(pathScope, 'path-scope-map must appear once as a family')
    assert.equal(pathScope.implemented, true)
    // golden: internal shape of the path-scope-map family; update with docs/COUNTS.md
    assert.equal(pathScope.existingTypeOnlyCleaned, 36)
    assert.equal(pathScope.newPairsUnlocked, 110)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('--suggest ranks bridge families by the edges they would rescue', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'capmap-gap-suggest-'))
  try {
    for (const entry of ['capabilities.json', 'edges.json', 'bridges', 'lib', 'capmap.manifest.json']) {
      fs.cpSync(path.join(ROOT, entry), path.join(tmp, entry), { recursive: true })
    }
    const json = spawnSync(process.execPath, ['bridges/gap-analysis.mjs', '--stdout', '--json', '--suggest'], {
      cwd: tmp,
      encoding: 'utf8',
      env: process.env,
    })
    assert.equal(json.status, 0, json.stderr)
    const report = JSON.parse(json.stdout.slice(json.stdout.indexOf('{')))
    assert.ok(Array.isArray(report.suggestions) && report.suggestions.length > 0)
    for (let i = 1; i < report.suggestions.length; i++) {
      assert.ok(
        report.suggestions[i - 1].edgesRescued >= report.suggestions[i].edgesRescued,
        'suggestions must be sorted by edges rescued',
      )
    }
    const top = report.suggestions[0]
    assert.equal(top.edgesRescued, top.wouldCleanExistingTypeOnlyEdges + top.wouldUnlockNewPairs)
    const human = spawnSync(process.execPath, ['bridges/gap-analysis.mjs', '--stdout', '--suggest'], {
      cwd: tmp,
      encoding: 'utf8',
      env: process.env,
    })
    assert.equal(human.status, 0, human.stderr)
    assert.match(human.stdout, /suggestions \(ranked by edges rescued/)
    assert.match(human.stdout, new RegExp(top.bridge))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
