import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { copyRepo, readJson, runCli, writeJson } from './support/cli.mjs'

const CLI = 'tools/verify-schemas.mjs'

function detail(result) {
  const clip = (text) => (text.length > 300 ? `${text.slice(0, 300)}…` : text)
  return (
    `status=${result.status} signal=${result.signal} error=${result.error?.code ?? 'none'}\n` +
    `stdout:\n${clip(result.stdout)}\nstderr:\n${clip(result.stderr)}`
  )
}

test('passes on the shipped ledger', () => {
  const { repo, cleanup } = copyRepo()
  try {
    const result = runCli(repo, [CLI])
    assert.equal(result.status, 0, detail(result))
    assert.match(result.stdout, /5 tool schemas match/)
  } finally {
    cleanup()
  }
})

test('fails when an optional parameter is marked required in the ledger', () => {
  const { repo, cleanup } = copyRepo()
  try {
    const ledgerPath = path.join(repo, 'capabilities.json')
    const ledger = readJson(ledgerPath)
    const read = ledger.capabilities.find((entry) => entry.id === 'tool:read')
    assert.ok(read, 'tool:read must exist in the ledger')
    read.inputSchema.required ??= []
    read.inputSchema.required.push('offset') // offset is optional in the shipped read tool
    writeJson(ledgerPath, ledger)

    const result = runCli(repo, [CLI])
    assert.notEqual(
      result.status,
      0,
      `a wrong required list must fail the check\n${detail(result)}`,
    )
    assert.match(
      `${result.stdout}\n${result.stderr}`,
      /offset/,
      `the failure must name the drifted field\n${detail(result)}`,
    )
  } finally {
    cleanup()
  }
})
