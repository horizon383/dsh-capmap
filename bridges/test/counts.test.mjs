import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))
const COUNTS_FILE = path.join(ROOT, 'docs', 'COUNTS.md')
const COUNTS = fs.readFileSync(COUNTS_FILE, 'utf8')

function fromCounts(pattern) {
  const match = pattern.exec(COUNTS)
  assert.ok(match, `docs/COUNTS.md does not match ${pattern}`)
  return Number(match[1])
}

const FIGURES = {
  capabilities: fromCounts(/\*\*Total: (\d+) capabilities\.\*\*/),
  edges: fromCounts(/\| total \| (\d+) \|/),
  exact: fromCounts(/\| exact \| (\d+) \|/),
  semantic: fromCounts(/\| semantic \| (\d+) \|/),
  'type-only': fromCounts(/\| type-only \| (\d+) \|/),
  clean: fromCounts(/joined by an exact or semantic edge\): \*\*(\d+)\*\*/),
  bridges: fromCounts(/Bridge classes: \*\*(\d+)\*\*/),
}

test('docs/COUNTS.md is not stale', () => {
  const result = spawnSync(process.execPath, ['tools/counts.mjs', '--check'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`)
})

test('COUNTS.md restates the ledger and graph totals exactly', () => {
  const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, 'capabilities.json'), 'utf8'))
  const graph = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))
  assert.equal(ledger.stats.total, FIGURES.capabilities)
  assert.equal(graph.stats.edges, FIGURES.edges)
  assert.equal(graph.stats.byConfidence.exact, FIGURES.exact)
  assert.equal(graph.stats.byConfidence.semantic, FIGURES.semantic)
  assert.equal(graph.stats.byConfidence['type-only'], FIGURES['type-only'])
})

// ---------------------------------------------------------------------------
// The numbers must not be copied into other files
// ---------------------------------------------------------------------------

const SKIP_DIRS = new Set(['.git', 'node_modules', 'raw', 'out', 'history'])
const TEXT_FILE = /\.(md|mjs|js|json|yml|yaml)$/
const SELF = 'bridges/test/counts.test.mjs'

function textFiles(dir, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      textFiles(path.join(dir, entry.name), found)
    } else if (TEXT_FILE.test(entry.name)) {
      found.push(path.join(dir, entry.name))
    }
  }
  return found
}

/** Phrases a hand-copied count would use, built from COUNTS.md itself. */
function forbiddenPhrases() {
  return [
    `${FIGURES.capabilities} capabilities`,
    `${FIGURES.edges} edges`,
    `${FIGURES.exact} exact`,
    `${FIGURES.semantic} semantic`,
    `${FIGURES['type-only']} type-only`,
    `${FIGURES.clean} clean`,
    `${FIGURES.bridges} bridge`,
  ]
}

test('no file except docs/COUNTS.md states a derived count', () => {
  const offenders = []
  const phrases = forbiddenPhrases()
  for (const file of textFiles(ROOT)) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/')
    if (rel === 'docs/COUNTS.md' || rel === SELF) continue
    const text = fs.readFileSync(file, 'utf8')
    for (const phrase of phrases) {
      if (text.includes(phrase)) offenders.push(`${rel}: "${phrase}"`)
    }
  }
  assert.deepEqual(offenders, [], `hand-copied counts found:\n${offenders.join('\n')}`)
})

test('the README points at the single source instead of quoting a count', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  assert.match(readme, /docs\/COUNTS\.md/)
})

test('golden: the published totals (update together with docs/COUNTS.md)', () => {
  assert.deepEqual(FIGURES, {
    capabilities: 316,
    edges: 5728,
    exact: 12,
    semantic: 64,
    'type-only': 5652,
    clean: 76,
    bridges: 123,
  })
})
