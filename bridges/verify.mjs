#!/usr/bin/env node
/**
 * Acceptance run for the three data bridges, against real files in this
 * ledger directory. Run it with the same executable you use for the scanner:
 *
 *   $env:ELECTRON_RUN_AS_NODE = '1'
 *   & $env:DSH_NODE_EXECUTABLE bridges/verify.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { joinLines, readLinesFromText } from './join-lines.mjs'
import { toFileContent } from './text-to-file-content.mjs'
import { PathScopeError, toRepoPath } from './path-scope-map.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const checks = []

function check(name, fn) {
  try {
    const detail = fn()
    checks.push(`PASS ${name}${detail ? ` — ${detail}` : ''}`)
  } catch (error) {
    checks.push(`FAIL ${name} — ${String(error?.message ?? error)}`)
  }
}

// 1. join-lines on a real file: read semantics -> join -> byte compare.
const target = path.join(ROOT, 'lib', 'semantics.mjs')
const original = fs.readFileSync(target, 'utf8')
const originalBytes = fs.readFileSync(target)
const lineCount = original.split('\n').length - (original.endsWith('\n') ? 1 : 0)
check('join-lines reproduces a real file byte for byte', () => {
  assert.ok(lineCount >= 200, `expected >= 200 lines, got ${lineCount}`)
  assert.ok(!original.includes('\r'), 'test file must be LF for a byte-exact check')
  assert.ok(original.endsWith('\n'), 'test file must end with a newline')
  const lines = readLinesFromText(original)
  const joined = joinLines(lines, { trailingNewline: true })
  const joinedBytes = Buffer.from(joined, 'utf8')
  assert.ok(joinedBytes.equals(originalBytes), `byte mismatch: ${joinedBytes.length} vs ${originalBytes.length}`)
  return `${lineCount} lines, ${originalBytes.length} bytes, identical`
})

// 2. text-to-file-content: normalize, write, read back, compare.
check('text-to-file-content round trips through a utf8 file', () => {
  const content = toFileContent(original, { eol: 'lf', finalNewline: 'ensure' })
  const file = path.join(os.tmpdir(), `cap-bridge-verify-${process.pid}.txt`)
  fs.writeFileSync(file, content, 'utf8')
  try {
    const back = fs.readFileSync(file, 'utf8')
    assert.ok(Buffer.from(back, 'utf8').equals(originalBytes), 'read-back differs from the original bytes')
    return `${Buffer.byteLength(back, 'utf8')} bytes identical after write+read`
  } finally {
    fs.rmSync(file, { force: true })
  }
})

// 2b. CRLF policy: the bridge is what converts.
check('text-to-file-content converts LF to CRLF and back', () => {
  const crlf = toFileContent(original, { eol: 'crlf', finalNewline: 'ensure' })
  assert.ok(crlf.includes('\r\n'))
  const back = toFileContent(crlf, { eol: 'lf', finalNewline: 'ensure' })
  assert.ok(Buffer.from(back, 'utf8').equals(originalBytes))
  return `${crlf.split('\r\n').length - 1} CRLF breaks, reversible`
})

// 3. path-scope-map on real paths.
check('path-scope-map maps real ledger paths and rejects an outside one', () => {
  const samples = [
    path.join(ROOT, 'bridges', 'join-lines.mjs'),
    path.join(ROOT, 'capabilities.json'),
    path.join(ROOT, 'lib', 'semantics.mjs'),
    path.join(ROOT, 'bridges', 'test', 'join-lines.test.mjs'),
  ]
  const mapped = samples.map((sample) => {
    const result = toRepoPath(sample, { root: ROOT })
    assert.ok(!path.isAbsolute(result.repoPath), 'mapped path must be relative')
    assert.ok(!result.repoPath.includes('\\'), 'mapped path must use posix separators')
    return `${path.basename(sample)} -> ${result.repoPath}`
  })
  const dir = toRepoPath(path.join(ROOT, 'bridges'), { root: ROOT, kind: 'dir' })
  assert.equal(dir.kind, 'dir')
  assert.throws(
    () => toRepoPath(path.resolve(ROOT, '..', 'outside.txt'), { root: ROOT }),
    (error) => error instanceof PathScopeError && error.code === 'outside-root',
  )
  return `${mapped.length} files + 1 dir mapped, outside rejected: ${mapped.join(', ')}`
})

for (const line of checks) console.log(line)
const failures = checks.filter((line) => line.startsWith('FAIL'))
if (failures.length) {
  console.error(`\n${failures.length} check(s) failed`)
  process.exit(1)
}
console.log(`\nAll ${checks.length} bridge checks passed.`)
