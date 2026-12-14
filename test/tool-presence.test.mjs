/**
 * Static tool discovery: a definition whose `name` is a constant/imported value
 * must still resolve, and a snapshot name must be classified as removed only when
 * the install no longer knows it — a tool built from a runtime loop stays.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { exportOutputSchemas, toolPresenceStatus } from '../lib/output-schemas.mjs'

function makeInstall() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'capmap-tools-'))
  const install = path.join(root, 'install')
  fs.mkdirSync(install, { recursive: true })
  fs.writeFileSync(path.join(install, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '1.0.0' }))
  const profile = path.join(root, 'profile')
  fs.mkdirSync(profile, { recursive: true })
  fs.writeFileSync(path.join(profile, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0' }))

  // A package whose tool name is an imported constant (the todo_write shape).
  const alpha = path.join(root, 'dsh-tool-alpha', 'lib')
  fs.mkdirSync(alpha, { recursive: true })
  fs.writeFileSync(
    path.join(root, 'dsh-tool-alpha', 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-tool-alpha', version: '1.0.0' }),
  )
  fs.writeFileSync(path.join(alpha, 'names.js'), "export const ALPHA_NAME = 'alpha_tool';\n")
  fs.writeFileSync(
    path.join(alpha, 'index.js'),
    [
      "import { ALPHA_NAME } from './names.js'",
      'const defineTool = (d) => d',
      'export const alpha = defineTool({ name: ALPHA_NAME, output: { schema: { type: "object" } } })',
      '',
    ].join('\n'),
  )

  // A package that mentions its tools but builds them in a loop (the ds-bot shape).
  const beta = path.join(root, 'dsh-tool-beta', 'lib')
  fs.mkdirSync(beta, { recursive: true })
  fs.writeFileSync(
    path.join(root, 'dsh-tool-beta', 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-tool-beta', version: '1.0.0' }),
  )
  fs.writeFileSync(
    path.join(beta, 'index.js'),
    [
      'const defineTool = (d) => d',
      "const names = [['beta_a', 'A'], ['beta_b', 'B']]",
      'for (const [name] of names) defineTool({ name })',
      '',
    ].join('\n'),
  )
  return { root, install, profile }
}

const opts = (i) => ({ profileDir: i.profile, installDir: i.install })
const ALPHA = [{ name: 'alpha_tool', packageName: '@deepseek-ai/dsh-tool-alpha' }]

test('a tool named through an imported constant is found and keeps its schema', (t) => {
  const i = makeInstall()
  t.after(() => fs.rmSync(i.root, { recursive: true, force: true }))

  const schemas = exportOutputSchemas(ALPHA, opts(i))
  assert.ok(schemas.get('alpha_tool')?.schema, 'schema should resolve across the import')
  assert.equal(toolPresenceStatus(ALPHA, opts(i)).get('alpha_tool'), 'definition')
})

test('a snapshot name is classified against what the install actually knows', (t) => {
  const i = makeInstall()
  t.after(() => fs.rmSync(i.root, { recursive: true, force: true }))

  const status = toolPresenceStatus(
    [
      ...ALPHA,
      { name: 'beta_a', packageName: '@deepseek-ai/dsh-tool-beta' },
      { name: 'gamma_tool', packageName: '@deepseek-ai/dsh-tool-gamma' },
      { name: 'delta_tool', packageName: null },
    ],
    opts(i),
  )
  assert.equal(status.get('alpha_tool'), 'definition')
  assert.equal(status.get('beta_a'), 'dynamic')
  assert.equal(status.get('gamma_tool'), 'missing')
  assert.equal(status.get('delta_tool'), 'unknown')
})

test('a dynamically named tool says so instead of claiming its definition is absent', (t) => {
  const i = makeInstall()
  t.after(() => fs.rmSync(i.root, { recursive: true, force: true }))

  const schemas = exportOutputSchemas(
    [
      { name: 'beta_a', packageName: '@deepseek-ai/dsh-tool-beta' },
      { name: 'gamma_tool', packageName: '@deepseek-ai/dsh-tool-gamma' },
    ],
    opts(i),
  )
  assert.match(schemas.get('beta_a').reason, /builds its tool name at runtime/)
  assert.match(schemas.get('gamma_tool').reason, /definition not found in installed packages/)
})
