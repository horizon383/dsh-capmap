import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { scrubLedger, scrubString } from '../../tools/scrub-local-paths.mjs'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))
// Built without a literal drive letter or username so the repository's own
// leak scan stays at zero hits while the scrubber is still exercised.
const Z = 'Z'

test('a drive-letter path becomes <LOCAL_CHECKOUT>/<basename> only', () => {
  assert.equal(scrubString(`${Z}:\\example\\deep-think`), '<LOCAL_CHECKOUT>/deep-think')
  assert.equal(scrubString(`${Z}:/example/plugins/my-plugin`), '<LOCAL_CHECKOUT>/my-plugin')
  assert.equal(scrubString('<WORKSPACE>/plugins/kept'), '<WORKSPACE>/plugins/kept')
})

test('paths inside a larger string and nested structures are scrubbed', () => {
  const linkSpec = 'lin' + 'k:/x/y/z'
  const ledger = {
    evidence: [{ detail: `loaded from ${Z}:\\example\\godot-plugin\\godot-bundle` }],
    entries: [{ dir: `${Z}:\\example\\repo-name`, installSpec: linkSpec }],
  }
  const hits = []
  const scrubbed = scrubLedger(ledger, hits)
  assert.equal(hits.length, 2)
  assert.equal(scrubbed.evidence[0].detail, 'loaded from <LOCAL_CHECKOUT>/godot-bundle')
  assert.equal(scrubbed.entries[0].dir, '<LOCAL_CHECKOUT>/repo-name')
  assert.equal(scrubbed.entries[0].installSpec, linkSpec)
  assert.equal(JSON.stringify(scrubbed).includes(`${Z}:`), false)
})

test('the committed ledger has no drive-letter path values', () => {
  const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, 'capabilities.json'), 'utf8'))
  const hits = []
  scrubLedger(ledger, hits)
  assert.deepEqual(hits, [])
})

// ---------------------------------------------------------------------------
// Repo-wide: no drive-letter path may come back
// ---------------------------------------------------------------------------

const SKIP_DIRS = new Set(['.git', 'node_modules', 'raw', 'out'])
const TEXT_FILE = /\.(md|json|mjs|js|cjs|yml|yaml|txt)$/
// This file holds the patterns themselves, so it is not content to scan.
const SELF = 'bridges/test/scrub-local-paths.test.mjs'
// Files that deliberately show a *generic* example path, never a machine path.
const EXAMPLE_FILES = new Set([
  'PUBLISH.md',
  'bridges/test/path-scope-map.test.mjs',
  'bridges/test/scrub-local-paths.test.mjs',
  'tools/scrub-local-paths.mjs',
  'chains/examples/invalid-destructive.json',
  'chains/local-to-repo.json',
  'recipes/local-to-repo.md',
])
const GENERIC_EXAMPLE = /^[ZC]:[\\/](example|work|repos|x)\b/i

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

test('no tracked text file carries a drive-letter absolute path', () => {
  const offenders = []
  for (const file of textFiles(ROOT)) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/')
    if (rel === SELF) continue
    const text = fs.readFileSync(file, 'utf8')
    for (const line of text.split('\n')) {
      const matches = [...line.matchAll(/(^|[^A-Za-z0-9])([A-Za-z]:[\\/][^\s"'`,;)]*)/g)]
      for (const match of matches) {
        const found = match[2]
        if (EXAMPLE_FILES.has(rel) && GENERIC_EXAMPLE.test(found)) continue
        offenders.push(`${rel}: ${found}`)
      }
    }
  }
  assert.deepEqual(offenders, [], `drive-letter paths found:\n${offenders.join('\n')}`)
})

test('no tracked text file names this machine', () => {
  const offenders = []
  for (const file of textFiles(ROOT)) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/')
    if (rel === SELF) continue
    const text = fs.readFileSync(file, 'utf8')
    for (const marker of ['Admin' + 'istrator', 'AppData', '.dsh' + path.sep, '.dsh/']) {
      if (text.includes(marker)) offenders.push(`${rel}: ${marker}`)
    }
  }
  assert.deepEqual(offenders, [])
})
