import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

test('cap.mjs works from a directory containing spaces and non-ASCII characters', () => {
  const tmp = path.join(os.tmpdir(), `cap map 空格 测试 ${process.pid}`)
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.mkdirSync(path.join(tmp, 'tools'), { recursive: true })
  fs.copyFileSync(path.join(ROOT, 'tools', 'cap.mjs'), path.join(tmp, 'tools', 'cap.mjs'))
  fs.cpSync(path.join(ROOT, 'lib'), path.join(tmp, 'lib'), { recursive: true })
  fs.copyFileSync(path.join(ROOT, 'capabilities.json'), path.join(tmp, 'capabilities.json'))
  fs.copyFileSync(path.join(ROOT, 'edges.json'), path.join(tmp, 'edges.json'))
  const ledger = JSON.parse(fs.readFileSync(path.join(tmp, 'capabilities.json'), 'utf8'))
  try {
    const result = spawnSync(process.execPath, ['tools/cap.mjs', 'stats'], {
      cwd: tmp,
      encoding: 'utf8',
      env: process.env,
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, new RegExp(`${ledger.capabilities.length} capabilities`))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
