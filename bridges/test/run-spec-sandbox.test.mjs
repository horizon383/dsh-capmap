import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

/** Copy the repository (minus git and run output) so a destructive bug cannot touch the real tree. */
function copyRepo() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'capmap-sandbox-'))
  fs.cpSync(ROOT, tmp, {
    recursive: true,
    filter: (source) => !source.includes(`${path.sep}.git`) && !source.includes(`${path.sep}chains${path.sep}out`),
  })
  return tmp
}

function runSpec(cwd, args) {
  return spawnSync(process.execPath, ['tools/run-spec.mjs', ...args], {
    cwd,
    encoding: 'utf8',
    env: process.env,
  })
}

test('refuses --out outside chains/out instead of deleting the current directory', () => {
  const tmp = copyRepo()
  try {
    const result = runSpec(tmp, ['chains/local-roundtrip.json', '--out', '.'])
    assert.equal(result.status, 2, result.stderr)
    assert.match(result.stderr, /outside|escapes/)
    // The refusal must happen before any deletion.
    assert.ok(fs.existsSync(path.join(tmp, 'tools', 'run-spec.mjs')))
    assert.ok(fs.existsSync(path.join(tmp, 'chains', 'local-roundtrip.json')))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('refuses a spec name that escapes with ..', () => {
  const tmp = copyRepo()
  try {
    const spec = JSON.parse(fs.readFileSync(path.join(tmp, 'chains', 'local-roundtrip.json'), 'utf8'))
    spec.name = '../..'
    fs.writeFileSync(path.join(tmp, 'evil-name.json'), JSON.stringify(spec))
    const result = runSpec(tmp, ['evil-name.json'])
    assert.equal(result.status, 2, result.stderr)
    assert.match(result.stderr, /spec\.name/)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('refuses an output file that escapes the run directory', () => {
  const tmp = copyRepo()
  try {
    const spec = JSON.parse(fs.readFileSync(path.join(tmp, 'chains', 'local-roundtrip.json'), 'utf8'))
    spec.name = 'escape-test'
    const output = spec.nodes.find((node) => node.kind === 'output')
    output.file = '../../escape.txt'
    fs.writeFileSync(path.join(tmp, 'evil-file.json'), JSON.stringify(spec))
    const result = runSpec(tmp, ['evil-file.json'])
    assert.equal(result.status, 2, result.stderr)
    assert.match(result.stderr, /\.\.|escape/)
    assert.ok(!fs.existsSync(path.resolve(tmp, 'escape.txt')), 'no file may be written outside the run directory')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
