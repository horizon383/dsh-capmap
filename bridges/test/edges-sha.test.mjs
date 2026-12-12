import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

test('edges.json is bound to the current capabilities.json', () => {
  const ledgerBytes = fs.readFileSync(path.join(ROOT, 'capabilities.json'))
  const edges = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))
  const sha = crypto.createHash('sha256').update(ledgerBytes).digest('hex')
  assert.equal(edges.from.sha256, sha)
  assert.equal(edges.edges.length, 1214)
  assert.deepEqual(edges.stats.byConfidence, { exact: 13, semantic: 68, 'type-only': 1133 })
})
