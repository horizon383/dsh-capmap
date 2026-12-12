import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

test('docs/COUNTS.md is not stale', () => {
  const result = spawnSync(process.execPath, ['tools/counts.mjs', '--check'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`)
})

test('COUNTS.md restates the ledger and graph totals exactly', () => {
  const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, 'capabilities.json'), 'utf8'))
  const graph = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))
  const counts = fs.readFileSync(path.join(ROOT, 'docs', 'COUNTS.md'), 'utf8')
  assert.match(counts, new RegExp(`\\*\\*Total: ${ledger.stats.total} capabilities\\.\\*\\*`))
  assert.match(counts, new RegExp(`\\| total \\| ${graph.stats.edges} \\|`))
  assert.match(counts, new RegExp(`\\| exact \\| ${graph.stats.byConfidence.exact} \\|`))
  assert.match(counts, new RegExp(`\\| semantic \\| ${graph.stats.byConfidence.semantic} \\|`))
})

test('the README points at the single source instead of quoting a count', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  assert.match(readme, /docs\/COUNTS\.md/)
  assert.doesNotMatch(readme, /\b223 capabilities\b/)
  assert.doesNotMatch(readme, /1133 of 1214/)
})

test('no document hand-copies the edge count', () => {
  const graph = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))
  const forbidden = `${graph.stats.edges} 条边`
  for (const rel of ['README.md', 'docs/BRIDGE-GAPS.md', 'docs/REPORT6.md']) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    assert.ok(!text.includes(forbidden), `${rel} quotes the edge count; link to docs/COUNTS.md instead`)
  }
})
