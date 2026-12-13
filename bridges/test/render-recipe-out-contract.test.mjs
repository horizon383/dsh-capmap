import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { copyRepo, runCli } from './support/cli.mjs'

const RENDER = 'tools/render-recipe.mjs'
const SPEC = 'chains/local-to-repo.json'

function detail(result) {
  const clip = (text) => (text.length > 300 ? `${text.slice(0, 300)}…` : text)
  return (
    `status=${result.status} signal=${result.signal} error=${result.error?.code ?? 'none'}\n` +
    `stdout:\n${clip(result.stdout)}\nstderr:\n${clip(result.stderr)}`
  )
}

test('refuses --out outside the repository and creates no file', () => {
  const { base, repo, cleanup } = copyRepo()
  try {
    const targets = ['../escaped-relative.md', path.join(base, 'escaped-absolute.md')]
    for (const target of targets) {
      const result = runCli(repo, [RENDER, SPEC, '--out', target])
      const resolved = path.resolve(repo, target)
      assert.equal(result.status, 2, `--out ${target} must be refused\n${detail(result)}`)
      assert.match(
        result.stderr,
        /refusing to write outside the repository/,
        `the refusal must say why\n${detail(result)}`,
      )
      assert.equal(
        fs.existsSync(resolved),
        false,
        `a refused --out must not create ${resolved}\n${detail(result)}`,
      )
    }
  } finally {
    cleanup()
  }
})

test('refuses --out without a value instead of printing the recipe', () => {
  const { repo, cleanup } = copyRepo()
  try {
    const result = runCli(repo, [RENDER, SPEC, '--out'])
    assert.equal(result.status, 2, `--out without a value must be a usage error\n${detail(result)}`)
    assert.match(result.stderr, /usage/i, `the usage error should be printed\n${detail(result)}`)
  } finally {
    cleanup()
  }
})

test('accepts --out inside the repository', () => {
  const { repo, cleanup } = copyRepo()
  try {
    const target = 'recipes/generated-out-contract.md'
    const result = runCli(repo, [RENDER, SPEC, '--out', target])
    assert.equal(result.status, 0, detail(result))
    assert.ok(
      fs.existsSync(path.join(repo, target)),
      `--out inside the repository must write the file\n${detail(result)}`,
    )
  } finally {
    cleanup()
  }
})
