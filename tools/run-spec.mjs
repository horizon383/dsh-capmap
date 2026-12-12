#!/usr/bin/env node
/**
 * Offline chain runner.
 *
 * Runs a spec whose nodes are inputs, pure data bridges and file outputs. It
 * refuses anything that would need a real DSH tool call: a script cannot invoke
 * tools, and silently pretending to would be worse than refusing.
 *
 * Usage:
 *   node tools/run-spec.mjs chains/local-roundtrip.json \
 *     [--fixtures chains/fixtures/local-roundtrip] [--out chains/out/local-roundtrip] [--log run.log]
 *
 * Exit codes: 0 pass, 1 execution/assert failure, 2 spec refused.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import crypto from 'node:crypto'
import { joinLines, readLinesFromText } from '../bridges/join-lines.mjs'
import { toFileContent } from '../bridges/text-to-file-content.mjs'
import { toRepoPath } from '../bridges/path-scope-map.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const LEDGER = path.join(ROOT, 'capabilities.json')

const BRIDGES = {
  'read-lines': ({ text }) => ({ lines: readLinesFromText(text) }),
  'join-lines': ({ lines }, options = {}) => ({ text: joinLines(lines, options) }),
  'text-to-file-content': ({ text }, options = {}) => ({ content: toFileContent(text, options) }),
  'path-scope-map': ({ path: localPath }, options = {}) => toRepoPath(localPath, options),
}

const FIXTURES_ROOT = path.join(ROOT, 'chains', 'fixtures')
const OUT_ROOT = path.join(ROOT, 'chains', 'out')
const SAFE_NAME = /^[a-z0-9][a-z0-9._-]*$/

class SandboxError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'SandboxError'
    this.code = code
  }
}

/** Resolve `candidate` and require it to stay inside `root`. */
function resolveInside(root, candidate, label) {
  const resolvedRoot = path.resolve(root)
  const resolved = path.resolve(candidate)
  if (resolved === resolvedRoot) throw new SandboxError('root-itself', `${label} must be a subdirectory, not the root: ${candidate}`)
  if (!resolved.startsWith(resolvedRoot + path.sep)) {
    throw new SandboxError('escape', `${label} escapes the sandbox ${resolvedRoot}: ${candidate}`)
  }
  return resolved
}

/** Resolve a spec-relative path inside a sandbox root, rejecting absolute and `..`. */
function safeChild(root, relative, label) {
  if (typeof relative !== 'string' || relative.length === 0) {
    throw new SandboxError('invalid', `${label} must be a non-empty string`)
  }
  if (path.isAbsolute(relative)) throw new SandboxError('absolute', `${label} must be relative: ${relative}`)
  if (relative.split(/[\\/]/).includes('..')) throw new SandboxError('dotdot', `${label} must not contain '..': ${relative}`)
  return resolveInside(root, path.join(root, relative), label)
}

/** A run directory must be a direct child of chains/out. */
function resolveRunDir(candidate, label) {
  const resolved = resolveInside(OUT_ROOT, candidate, label)
  if (path.dirname(resolved) !== path.resolve(OUT_ROOT)) {
    throw new SandboxError('not-direct-child', `${label} must be a direct child of chains/out: ${candidate}`)
  }
  return resolved
}

const OFFLINE_ASSERTS = new Set(['exists', 'nonEmpty', 'equals', 'lineCount', 'bytesEqual', 'sha256Equal'])
const ALLOWED_KINDS = new Set(['input', 'bridge', 'output'])

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex')
const bytesOf = (value) => (Buffer.isBuffer(value) ? value : Buffer.from(String(value ?? ''), 'utf8'))

function parseArgs(argv) {
  const args = argv.slice(2)
  const positional = []
  const options = {}
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg.startsWith('--')) {
      options[arg.slice(2)] = args[i + 1] && !args[i + 1].startsWith('--') ? args[++i] : true
    } else {
      positional.push(arg)
    }
  }
  return { specPath: positional[0], options }
}

/** Refuse, listing every reason at once. */
function audit(spec, ledger) {
  const reasons = []
  if (spec.format !== 'dsh-chain-spec/1') reasons.push(`unknown format "${spec.format}"`)
  if (spec.mode !== 'offline') reasons.push(`mode is "${spec.mode}"; only "offline" specs can run`)

  const byId = new Map((ledger?.capabilities ?? []).map((entry) => [entry.id, entry]))
  for (const node of spec.nodes ?? []) {
    if (node.kind === 'tool' || node.kind === 'mcp') {
      const entry = byId.get(node.tool)
      const effect = entry?.sideEffects ?? 'unknown'
      const extra = effect === 'destructive' || effect === 'spend' ? `, sideEffects=${effect} (approval-only)` : ''
      reasons.push(`node "${node.id}" is kind "${node.kind}" (${node.tool})${extra}; a script cannot call DSH tools`)
      continue
    }
    if (!ALLOWED_KINDS.has(node.kind)) {
      reasons.push(`node "${node.id}" has unknown kind "${node.kind}"`)
      continue
    }
    if (node.kind === 'bridge' && !BRIDGES[node.bridge]) {
      reasons.push(`node "${node.id}" uses unknown bridge "${node.bridge}"`)
    }
  }
  for (const assert of spec.asserts ?? []) {
    if (!OFFLINE_ASSERTS.has(assert.type)) reasons.push(`assert type "${assert.type}" is not supported offline`)
  }
  return reasons
}

function makeResolver(vars) {
  return (ref) => {
    if (typeof ref !== 'string') return undefined
    if (ref.startsWith('node:')) {
      const parts = ref.slice('node:'.length).split('.')
      let value = vars
      for (const part of parts) {
        if (value === undefined || value === null) return undefined
        value = value[part]
      }
      return value
    }
    if (ref.startsWith('first:node:')) {
      const parts = ref.slice('first:node:'.length).split('.')
      let value = vars
      for (const part of parts) {
        if (value === undefined || value === null) return undefined
        value = value[part]
        if (Array.isArray(value)) value = value[0]
      }
      return value
    }
    return undefined
  }
}

function resolveValue(ref, { resolve, fixturesDir, outDir }) {
  if (typeof ref === 'string' && ref.startsWith('file:')) {
    return fs.readFileSync(safeChild(outDir, ref.slice('file:'.length), `assert file: reference`))
  }
  if (typeof ref === 'string' && ref.startsWith('fixture:')) {
    return fs.readFileSync(safeChild(fixturesDir, ref.slice('fixture:'.length), `assert fixture: reference`))
  }
  if (typeof ref === 'string' && ref.startsWith('param:')) return undefined
  return resolve(ref)
}

function summarize(value) {
  if (Buffer.isBuffer(value)) return `bytes=${value.length} sha256=${sha256(value)}`
  if (typeof value === 'string') return `bytes=${Buffer.byteLength(value, 'utf8')} sha256=${sha256(value)}`
  if (Array.isArray(value)) return `items=${value.length}`
  if (value && typeof value === 'object') {
    const fields = Object.keys(value).sort()
    return `{${fields.join(',')}}`
  }
  return `${typeof value}`
}

function countLines(text) {
  const value = String(text ?? '')
  if (value === '') return 0
  return value.split('\n').length - (value.endsWith('\n') ? 1 : 0)
}

function runAssert(assert, context, resolve) {
  const { fixturesDir, outDir } = context
  const left = assert.left !== undefined ? resolveValue(assert.left, { resolve, fixturesDir, outDir }) : undefined
  const right = assert.right !== undefined ? resolveValue(assert.right, { resolve, fixturesDir, outDir }) : undefined
  const target = assert.target !== undefined ? resolveValue(assert.target, { resolve, fixturesDir, outDir }) : undefined

  switch (assert.type) {
    case 'exists':
      return { pass: target !== undefined, detail: `target=${summarize(target)}` }
    case 'nonEmpty': {
      const empty = target === undefined || (typeof target === 'string' && target.length === 0) || (Array.isArray(target) && target.length === 0)
      return { pass: !empty, detail: `target=${summarize(target)}` }
    }
    case 'equals': {
      const expected = assert.ref !== undefined ? resolve(assert.ref) : assert.equals
      const pass = typeof target === 'string' || typeof expected === 'string' ? String(target) === String(expected) : JSON.stringify(target) === JSON.stringify(expected)
      return { pass, detail: `left=${summarize(target)} right=${summarize(expected)}` }
    }
    case 'lineCount': {
      const lines = countLines(target)
      const pass = assert.atLeast !== undefined ? lines >= assert.atLeast : lines === assert.equals
      return { pass, detail: `lines=${lines}` }
    }
    case 'bytesEqual':
    case 'sha256Equal': {
      const pass = assert.type === 'bytesEqual' ? bytesOf(left).equals(bytesOf(right)) : sha256(bytesOf(left)) === sha256(bytesOf(right))
      return { pass, detail: `left=${summarize(left)} right=${summarize(right)}` }
    }
    default:
      return { pass: false, detail: `unsupported assert type ${assert.type}` }
  }
}

function main() {
  const { specPath, options } = parseArgs(process.argv)
  if (!specPath) {
    console.error('usage: node tools/run-spec.mjs <spec.json> [--fixtures dir] [--out dir] [--log file]')
    process.exit(2)
  }
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'))
  const ledger = JSON.parse(fs.readFileSync(LEDGER, 'utf8'))
  const reasons = audit(spec, ledger)
  if (reasons.length) {
    console.error(`REFUSED ${spec.name ?? specPath}:`)
    for (const reason of reasons) console.error(`  - ${reason}`)
    process.exit(2)
  }

  let fixturesDir
  let outDir
  let logPath
  try {
    if (!SAFE_NAME.test(String(spec.name ?? ''))) {
      throw new SandboxError('unsafe-name', `spec.name must match ${SAFE_NAME}: ${JSON.stringify(spec.name)}`)
    }
    fixturesDir = options.fixtures
      ? resolveInside(FIXTURES_ROOT, options.fixtures, '--fixtures')
      : resolveInside(FIXTURES_ROOT, path.join(FIXTURES_ROOT, spec.name), 'fixtures directory')
    outDir = options.out
      ? resolveRunDir(options.out, '--out')
      : resolveRunDir(path.join(OUT_ROOT, spec.name), 'run directory')
    logPath = options.log
      ? path.isAbsolute(options.log)
        ? resolveInside(OUT_ROOT, options.log, '--log')
        : safeChild(OUT_ROOT, options.log, '--log')
      : null

    for (const node of spec.nodes) {
      if (node.kind === 'input') safeChild(fixturesDir, node.fixture, `node "${node.id}" fixture`)
      if (node.kind === 'output') safeChild(outDir, node.file, `node "${node.id}" output file`)
    }
    for (const assert of spec.asserts ?? []) {
      if (typeof assert.left === 'string' && assert.left.startsWith('file:')) safeChild(outDir, assert.left.slice(5), `assert left "${assert.left}"`)
      if (typeof assert.right === 'string' && assert.right.startsWith('file:')) safeChild(outDir, assert.right.slice(5), `assert right "${assert.right}"`)
      if (typeof assert.left === 'string' && assert.left.startsWith('fixture:')) safeChild(fixturesDir, assert.left.slice(8), `assert left "${assert.left}"`)
      if (typeof assert.right === 'string' && assert.right.startsWith('fixture:')) safeChild(fixturesDir, assert.right.slice(8), `assert right "${assert.right}"`)
    }
  } catch (error) {
    if (error instanceof SandboxError) {
      console.error(`REFUSED ${spec.name}: ${error.message}`)
      process.exit(2)
    }
    throw error
  }

  fs.rmSync(outDir, { recursive: true, force: true })
  fs.mkdirSync(outDir, { recursive: true })

  const vars = {}
  const log = []
  const resolve = makeResolver(vars)
  log.push(`chain ${spec.name} mode=${spec.mode}`)
  let failed = false

  for (const node of spec.nodes) {
    if (failed) break
    if (node.kind === 'input') {
      const fixtureRel = node.fixture
      const text = fs.readFileSync(safeChild(fixturesDir, fixtureRel, `node "${node.id}" fixture`), 'utf8')
      vars[node.id] = { text, path: fixtureRel, bytes: Buffer.byteLength(text, 'utf8'), sha256: sha256(Buffer.from(text, 'utf8')) }
      log.push(`node ${node.id} kind=input fixture=${fixtureRel} ${summarize(text)}`)
    } else if (node.kind === 'bridge') {
      const input = {}
      for (const [field, ref] of Object.entries(node.input ?? {})) input[field] = resolve(ref)
      const output = BRIDGES[node.bridge](input, node.options ?? {})
      vars[node.id] = output
      const fields = Object.keys(output).sort()
      log.push(`node ${node.id} kind=bridge bridge=${node.bridge} out={${fields.join(',')}}`)
      for (const field of fields) log.push(`  ${node.id}.${field} ${summarize(output[field])}`)
    } else if (node.kind === 'output') {
      const content = resolve(node.from)
      const file = safeChild(outDir, node.file, `node "${node.id}" output file`)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, bytesOf(content))
      vars[node.id] = { file: node.file, bytes: bytesOf(content).length, sha256: sha256(bytesOf(content)) }
      log.push(`node ${node.id} kind=output file=${node.file} bytes=${bytesOf(content).length} sha256=${sha256(bytesOf(content))}`)
    }

    for (const assert of (spec.asserts ?? []).filter((entry) => entry.after === node.id)) {
      const result = runAssert(assert, { fixturesDir, outDir }, resolve)
      log.push(`assert after=${assert.after} type=${assert.type} ${result.detail} ${result.pass ? 'PASS' : 'FAIL'}`)
      if (!result.pass) {
        failed = true
        log.push(`FAILED at node ${node.id}`)
        break
      }
    }
  }

  if (failed) {
    log.push('rollback:')
    const executed = new Set(spec.nodes.map((node) => node.id))
    for (const entry of spec.rollback ?? []) {
      if (executed.has(entry.after)) log.push(`  ${entry.after}: ${entry.action} ${entry.target} (manual: ${entry.note ?? entry.when})`)
    }
    log.push('RESULT FAIL')
  } else {
    log.push(`RESULT PASS nodes=${spec.nodes.length} asserts=${(spec.asserts ?? []).length}`)
  }

  const output = log.join('\n') + '\n'
  if (logPath) fs.writeFileSync(logPath, Buffer.from(output, 'utf8'))
  process.stdout.write(output)
  process.exit(failed ? 1 : 0)
}

main()
