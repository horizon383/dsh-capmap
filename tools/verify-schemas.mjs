#!/usr/bin/env node
/**
 * Independent spot check of the ledger's input schemas.
 *
 * Ground truth below was transcribed from the shipped tool sources at Harness
 * 0.3.0-rc.1 (`parameters:` literals), not from the runtime snapshot the ledger
 * is built from. Each entry lists the properties the source declares; the
 * `sandbox:*` extras are config-dependent and therefore allowed to appear.
 *
 *   node tools/verify-schemas.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ledger = JSON.parse(fs.readFileSync(path.join(path.dirname(HERE), 'capabilities.json'), 'utf8'))

const ALLOWED_EXTRA = new Set(['sandbox_permissions', 'justification'])

const EXPECTED = {
  read: {
    source: '@deepseek-ai/dsh-tool-fs/src/read.ts',
    required: ['file_path'],
    properties: { file_path: 'string', offset: 'number', limit: 'number' },
  },
  write: {
    source: '@deepseek-ai/dsh-tool-fs/src/write.ts',
    required: ['file_path', 'content'],
    properties: { file_path: 'string', content: 'string' },
  },
  edit: {
    source: '@deepseek-ai/dsh-tool-fs/src/edit.ts',
    required: ['file_path', 'old_string', 'new_string'],
    properties: {
      file_path: 'string',
      old_string: 'string',
      new_string: 'string',
      replace_all: 'boolean',
    },
  },
  glob: {
    source: '@deepseek-ai/dsh-tool-fs-search/src/glob.ts',
    required: ['pattern'],
    properties: { pattern: 'string', path: 'string' },
  },
  pwsh: {
    source: '@deepseek-ai/dsh-tool-pwsh/src/index.ts',
    required: ['description', 'command'],
    properties: {
      description: 'string',
      command: 'string',
      timeoutMs: 'number',
      workdir: 'string',
      run_in_background: 'boolean',
    },
  },
}

let failures = 0
for (const [tool, expected] of Object.entries(EXPECTED)) {
  const entry = ledger.capabilities.find((c) => c.id === `tool:${tool}`)
  if (!entry) {
    console.error(`FAIL tool:${tool} missing from the ledger`)
    failures++
    continue
  }
  const schema = entry.inputSchema ?? {}
  const properties = schema.properties ?? {}
  const required = schema.required ?? []
  const diffs = []

  for (const [name, type] of Object.entries(expected.properties)) {
    const prop = properties[name]
    if (!prop) {
      diffs.push(`missing property ${name}`)
      continue
    }
    if (prop.type !== type) diffs.push(`${name}: type ${prop.type} != ${type}`)
    if (typeof prop.description !== 'string' || !prop.description.trim()) diffs.push(`${name}: no description`)
  }
  for (const name of expected.required) {
    if (!required.includes(name)) diffs.push(`required is missing ${name}`)
  }
  for (const name of Object.keys(properties)) {
    if (!(name in expected.properties) && !ALLOWED_EXTRA.has(name)) diffs.push(`unexpected property ${name}`)
  }
  for (const name of required) {
    if (!(name in expected.properties)) diffs.push(`unexpected required ${name}`)
    if (!expected.required.includes(name)) {
      diffs.push(`required lists ${name}, but the shipped source marks it optional`)
    }
  }

  const extras = Object.keys(properties).filter((n) => ALLOWED_EXTRA.has(n))
  const status = diffs.length ? 'FAIL' : 'ok'
  console.log(
    `${status.padEnd(4)} tool:${tool}  props=${Object.keys(properties).length}` +
      ` required=${required.join(',') || '—'}` +
      ` extra=${extras.join(',') || '—'}  (${expected.source})`,
  )
  for (const diff of diffs) console.error(`     - ${diff}`)
  failures += diffs.length ? 1 : 0
}

if (failures) {
  console.error(`\n${failures} tool schema check(s) failed`)
  process.exit(1)
}
console.log(`\n${Object.keys(EXPECTED).length} tool schemas match their shipped source.`)
