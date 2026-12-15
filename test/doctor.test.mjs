/**
 * `cap doctor` compares the ledger's recorded harness version with the install
 * it is run against, so a stale ledger is noticed instead of trusted.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const CAP = path.join(ROOT, 'tools', 'cap.mjs')
const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, 'capabilities.json'), 'utf8'))
const ledgerVersion = ledger.harness.version

function fakeInstall(version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capmap-doctor-'))
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version }))
  return dir
}

function runDoctor(args, env = {}) {
  return spawnSync(process.execPath, [CAP, 'doctor', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, DSH_INSTALL_DIR: '', ...env },
  })
}

test('a matching install exits 0 and names both versions', () => {
  const dir = fakeInstall(ledgerVersion)
  try {
    const result = runDoctor(['--install', dir])
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, new RegExp(`ledger ${ledgerVersion.replace(/[.%-]/g, '\\$&')}`))
    assert.match(result.stdout, new RegExp(`install ${ledgerVersion.replace(/[.%-]/g, '\\$&')}`))
    assert.match(result.stdout, /doctor: ok/)
    const json = runDoctor(['--install', dir, '--json'])
    const doc = JSON.parse(json.stdout)
    assert.equal(doc.ok, true)
    assert.equal(doc.ledgerVersion, ledgerVersion)
    assert.equal(doc.installVersion, ledgerVersion)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a mismatching install exits non-zero and names both versions', () => {
  const dir = fakeInstall('9.9.9')
  try {
    const result = runDoctor(['--install', dir])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /harness version mismatch/)
    assert.ok(result.stderr.includes(ledgerVersion), result.stderr)
    assert.ok(result.stderr.includes('9.9.9'), result.stderr)
    const json = JSON.parse(runDoctor(['--install', dir, '--json']).stdout)
    assert.equal(json.ok, false)
    assert.equal(json.ledgerVersion, ledgerVersion)
    assert.equal(json.installVersion, '9.9.9')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('no readable install is a usage error, not a pass', () => {
  const result = runDoctor([])
  assert.equal(result.status, 2)
  assert.match(result.stderr, /no install directory/)
})
