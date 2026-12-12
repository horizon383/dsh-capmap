#!/usr/bin/env node
/**
 * Replace machine-local absolute paths in capabilities.json with placeholders.
 *
 * Any drive-letter absolute path (`Z:\example\file`, `Z:/example/file`) becomes
 * `<LOCAL_CHECKOUT>/<basename>`: the last path segment only, so no parent
 * directory name can leak. The script is generic — it knows no concrete path.
 *
 * Usage: node tools/scrub-local-paths.mjs [--check]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { contentHashOf } from '../lib/ledger-hash.mjs'

const DRIVE_PATH = /\b[A-Za-z]:[\\/][^\s"']*/g

/** @param {string} value */
export function scrubString(value) {
  return value.replace(DRIVE_PATH, (match) => {
    const segments = match.split(/[\\/]+/).filter(Boolean)
    return `<LOCAL_CHECKOUT>/${segments[segments.length - 1] ?? 'path'}`
  })
}

/**
 * Walk every string value; return the scrubbed copy and the list of changes.
 * @param {unknown} node
 * @param {Array<{from: string, to: string}>} hits
 */
export function scrubLedger(node, hits = []) {
  if (Array.isArray(node)) return node.map((item) => scrubLedger(item, hits))
  if (node && typeof node === 'object') {
    const result = {}
    for (const key of Object.keys(node)) result[key] = scrubLedger(node[key], hits)
    return result
  }
  if (typeof node !== 'string') return node
  const scrubbed = scrubString(node)
  if (scrubbed !== node) hits.push({ from: node, to: scrubbed })
  return scrubbed
}

function main() {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
  const file = path.join(root, 'capabilities.json')
  const before = fs.readFileSync(file, 'utf8')
  const ledger = JSON.parse(before)
  const hits = []
  const scrubbed = scrubLedger(ledger, hits)
  // Scrubbing rewrites capability fields, so the content identity must be
  // recomputed before the file is written; a stale hash would make
  // tools/diff.mjs report content it already has.
  if (hits.length) scrubbed.contentHash = contentHashOf(scrubbed)
  const after = JSON.stringify(scrubbed, null, 2) + '\n'

  if (process.argv.includes('--check')) {
    if (hits.length) {
      console.error(`found ${hits.length} absolute path value(s) in capabilities.json`)
      for (const hit of hits.slice(0, 10)) console.error(`  ${hit.from} -> ${hit.to}`)
      process.exit(1)
    }
    console.log('capabilities.json has no drive-letter absolute paths')
    return
  }

  if (hits.length) {
    fs.writeFileSync(file, after)
    console.log(`scrubbed ${hits.length} path value(s)`)
    for (const hit of hits.slice(0, 10)) console.log(`  ${hit.from} -> ${hit.to}`)
  } else {
    console.log('nothing to scrub')
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main()
