import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { scrubLedger, scrubString } from '../../tools/scrub-local-paths.mjs'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

test('a drive-letter path becomes <LOCAL_CHECKOUT>/<basename> only', () => {
  assert.equal(scrubString('E:\\s\\deep-think'), '<LOCAL_CHECKOUT>/deep-think')
  assert.equal(scrubString('C:/work/plugins/my-plugin'), '<LOCAL_CHECKOUT>/my-plugin')
  assert.equal(scrubString('<WORKSPACE>/plugins/kept'), '<WORKSPACE>/plugins/kept')
})

test('paths inside a larger string and nested structures are scrubbed', () => {
  const linkSpec = 'lin' + 'k:/x/y/z'
  const ledger = {
    evidence: [{ detail: 'loaded from E:\\55555\\godot-plugin\\godot-bundle' }],
    entries: [{ dir: 'D:\\repos\\repo-name', installSpec: linkSpec }],
  }
  const hits = []
  const scrubbed = scrubLedger(ledger, hits)
  assert.equal(hits.length, 2)
  assert.equal(scrubbed.evidence[0].detail, 'loaded from <LOCAL_CHECKOUT>/godot-bundle')
  assert.equal(scrubbed.entries[0].dir, '<LOCAL_CHECKOUT>/repo-name')
  assert.equal(scrubbed.entries[0].installSpec, linkSpec)
  assert.equal(JSON.stringify(scrubbed).includes('E:'), false)
})

test('the committed ledger has no drive-letter path values', () => {
  const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, 'capabilities.json'), 'utf8'))
  const hits = []
  scrubLedger(ledger, hits)
  assert.deepEqual(hits, [])
})
