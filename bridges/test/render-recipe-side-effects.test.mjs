import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { copyRepo, readJson, runCli, writeJson } from './support/cli.mjs'

const RENDER = 'tools/render-recipe.mjs'
const SPEC = 'chains/local-to-repo.json'
const OUT = 'recipes/generated-side-effects.md'

function detail(result) {
  const clip = (text) => (text.length > 300 ? `${text.slice(0, 300)}…` : text)
  return (
    `status=${result.status} signal=${result.signal} error=${result.error?.code ?? 'none'}\n` +
    `stdout:\n${clip(result.stdout)}\nstderr:\n${clip(result.stderr)}`
  )
}

/** Render the spec against a copy whose ledger carries `effect` for tool:read. */
function renderWith(effect) {
  const copy = copyRepo()
  const ledgerPath = path.join(copy.repo, 'capabilities.json')
  const ledger = readJson(ledgerPath)
  const tool = ledger.capabilities.find((entry) => entry.id === 'tool:read')
  assert.ok(tool, 'tool:read must exist in the ledger')
  tool.sideEffects = effect
  writeJson(ledgerPath, ledger)
  const result = runCli(copy.repo, [RENDER, SPEC, '--out', OUT])
  return { ...copy, result, outFile: path.join(copy.repo, OUT) }
}

test('fails closed on a sideEffects value the risk table does not know', () => {
  // `constructor` and `__proto__` reach the risk table through its prototype
  // chain, so a plain `in` check let them through; keep them in this list.
  for (const effect of ['destructve', 'remote-write', 'constructor', '__proto__']) {
    const run = renderWith(effect)
    try {
      assert.equal(
        run.result.status,
        2,
        `sideEffects=${effect} must be refused, not silently ranked low\n${detail(run.result)}`,
      )
      assert.match(
        run.result.stderr,
        /unregistered sideEffects/,
        `the refusal must say why\n${detail(run.result)}`,
      )
      assert.equal(
        fs.existsSync(run.outFile),
        false,
        `a refused render must not write ${OUT}\n${detail(run.result)}`,
      )
    } finally {
      run.cleanup()
    }
  }
})

test('still renders a registered destructive value with the warning banner', () => {
  const run = renderWith('destructive')
  try {
    assert.equal(run.result.status, 0, detail(run.result))
    const recipe = fs.readFileSync(run.outFile, 'utf8')
    assert.match(recipe, /本链包含不可逆操作/)
    assert.match(recipe, /🛑/)
  } finally {
    run.cleanup()
  }
})
