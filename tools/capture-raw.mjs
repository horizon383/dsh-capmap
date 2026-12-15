#!/usr/bin/env node
/**
 * Capture raw/tools.json from the installed DSH packages and the profile
 * packages, by statically reading their `defineTool({...})` calls.
 *
 * Availability is read from two real sources, never from a hand-kept list:
 *
 *  1. The newest session's `request/header` event (`session.v4.jsonl.zstd`
 *     under $DSH_HOME/sessions), which carries the exact model-facing tool
 *     table of the running host (descriptions and JSON Schemas included).
 *     This is the authoritative "available now" list.
 *  2. `@deepseek-ai/dsh-app-boot` (loadProfileDirectory + readProfilePatches
 *     + composeEntries), the same composition path the DSH boot uses, to
 *     classify static definitions that are not in the runtime table:
 *     mounted in the active preset/top level and platform-enabled, or not
 *     mounted / platform-disabled / from a skipped bundle.
 *
 * Static parsing of installed packages is only a supplement: it finds
 * definitions that are not currently exposed (and carries their package).
 * Anything mounted but absent from the runtime table is marked `unknown`
 * unless the package is known to be disclosed conditionally; it is never
 * counted as available by default.
 *
 * Run with the asar-aware Node runtime:
 *   $env:ELECTRON_RUN_AS_NODE=1
 *   & $env:DSH_NODE_EXECUTABLE tools/capture-raw.mjs
 *
 * Options: --install <dir> --profile <dir> --out <file> --session <file-or-dir>
 *          --no-fallback
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import zlib from 'node:zlib'
import { normalizeSchema } from '../lib/schema.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..')

function arg(name, fallback) {
  const args = process.argv.slice(2)
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const installDir = arg('install', process.env.DSH_INSTALL_DIR ?? '')
const profileDir = arg('profile', process.env.DSH_PROFILE_DIR ?? '')
const outFile = path.resolve(REPO, arg('out', 'raw/tools.json'))
const noFallback = process.argv.includes('--no-fallback')
const home = process.env.DSH_HOME || path.dirname(path.dirname(profileDir))

if (!installDir || !profileDir) {
  console.error('capture-raw: set DSH_INSTALL_DIR and DSH_PROFILE_DIR (or --install/--profile)')
  process.exit(2)
}

const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch {
    return null
  }
}
const exists = (p) => {
  try {
    return fs.existsSync(p)
  } catch {
    return false
  }
}

const installPkg = readJson(path.join(installDir, 'package.json'))
if (!installPkg?.version) {
  console.error(`capture-raw: cannot read the DSH version from ${installDir}/package.json`)
  process.exit(2)
}

// ---------------------------------------------------------------------------
// acorn: already shipped inside the DSH node_modules tree. We prefer the
// install copy, then the profile copy. Parsing source is a read-only step.
// ---------------------------------------------------------------------------
function loadAcorn() {
  const candidates = [
    path.join(path.dirname(path.dirname(installDir)), 'acorn'),
    path.join(profileDir, 'node_modules', 'acorn'),
  ]
  const require = createRequire(import.meta.url)
  for (const dir of candidates) {
    if (!exists(path.join(dir, 'package.json'))) continue
    try {
      return require(path.join(dir, 'dist', 'acorn.js'))
    } catch {
      // try next
    }
  }
  return null
}
const acorn = loadAcorn()
if (!acorn) {
  console.error('capture-raw: acorn was not found next to the DSH install or in the profile; cannot parse package source')
  process.exit(2)
}

// ---------------------------------------------------------------------------
// Candidate packages: installed @deepseek-ai packages that depend on the tool
// runtime (dsh-tools / plugin-manager), plus every direct profile dependency.
// ---------------------------------------------------------------------------
const scopeRoot = path.dirname(installDir)
const packages = []
function addPackage(dir) {
  const manifest = readJson(path.join(dir, 'package.json'))
  if (!manifest) return
  if (packages.some((p) => p.dir === dir)) return
  packages.push({ dir, manifest })
}
for (const entry of fs.readdirSync(scopeRoot, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  const dir = path.join(scopeRoot, entry.name)
  const manifest = readJson(path.join(dir, 'package.json'))
  if (!manifest) continue
  const deps = { ...(manifest.dependencies ?? {}), ...(manifest.peerDependencies ?? {}) }
  if (deps['@deepseek-ai/dsh-tools'] || deps['@deepseek-ai/dsh-plugin-manager']) addPackage(dir)
}
const profileManifest = readJson(path.join(profileDir, 'package.json'))
for (const dep of Object.keys(profileManifest?.dependencies ?? {})) {
  const dir = path.join(profileDir, 'node_modules', ...dep.split('/'))
  addPackage(dir)
}
packages.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name))

// Packages named by the profile's bundle patches (or its direct dependencies)
// are the ones actually mounted; when two installed packages define the same
// tool name (pwsh vs pwsh-persistent, bash vs bash-persistent), prefer the
// mounted one so the static catalogue matches this host.
function resolvePkgDir(name) {
  const base = name.startsWith('@')
    ? name.split('/').slice(0, 2).join('/')
    : name.split('/')[0]
  const candidates = [path.join(profileDir, 'node_modules', ...base.split('/'))]
  if (base.startsWith('@deepseek-ai/')) candidates.push(path.join(path.dirname(installDir), base.slice('@deepseek-ai/'.length)))
  else candidates.push(path.join(path.dirname(installDir), base))
  for (const dir of candidates) if (exists(path.join(dir, 'package.json'))) return dir
  return null
}
const mountedBases = new Set()
function collectPatchNames(text) {
  for (const m of text.matchAll(/(?:^|\s)name:\s*['"]?([@\w./-]+)['"]?/g)) {
    const n = m[1]
    if (n.startsWith('.') || n.startsWith('/') || n === 'cordis') continue
    mountedBases.add(n)
    mountedBases.add(n.startsWith('@') ? n.split('/').slice(0, 2).join('/') : n.split('/')[0])
  }
}
for (const dep of Object.keys(profileManifest?.dependencies ?? {})) mountedBases.add(dep)
for (const bundle of profileManifest?.dsh?.profile?.bundles ?? []) {
  mountedBases.add(bundle)
  const dir = resolvePkgDir(bundle)
  if (!dir) continue
  const patch = path.join(dir, 'cordis.patch.yml')
  if (exists(patch)) collectPatchNames(fs.readFileSync(patch, 'utf8'))
}
const profilePatch = path.join(profileDir, 'cordis.patch.yml')
if (exists(profilePatch)) collectPatchNames(fs.readFileSync(profilePatch, 'utf8'))
function isMounted(pkgName) {
  if (!pkgName) return false
  return mountedBases.has(pkgName)
}

function basePackageName(spec) {
  if (!spec || typeof spec !== 'string' || spec.startsWith('cordis:')) return null
  if (spec.startsWith('@')) {
    const parts = spec.split('/')
    return parts.length >= 2 ? parts.slice(0, 2).join('/') : spec
  }
  return spec.split('/')[0]
}

// ---------------------------------------------------------------------------
// Runtime tool table: the newest session's request/header carries the exact
// tool list the host sends to the model (name, description, JSON Schema).
// `--session` picks one session file/directory; otherwise the newest readable
// session with a non-empty request/header is used.
// ---------------------------------------------------------------------------
function sessionFiles(root, depth = 0, out = []) {
  if (depth > 3) return out
  let entries
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const p = path.join(root, entry.name)
    if (entry.isDirectory()) sessionFiles(p, depth + 1, out)
    else if (entry.name === 'session.v4.jsonl.zstd') out.push(p)
  }
  return out
}

function readRuntimeSession() {
  const selected = arg('session', null)
  let files = []
  if (selected) {
    const p = path.resolve(selected)
    if (exists(p) && fs.statSync(p).isDirectory()) files = [path.join(p, 'session.v4.jsonl.zstd')].filter(exists)
    else files = [p]
  } else {
    const root = path.join(home, 'sessions')
    files = sessionFiles(root).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
  }
  for (const file of files.slice(0, selected ? files.length : 30)) {
    let text
    try {
      text = zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8')
    } catch {
      continue
    }
    let preset = null
    let tools = null
    let headerSeq = null
    let model = null
    for (const line of text.split('\n')) {
      if (!line) continue
      let event
      try {
        event = JSON.parse(line)
      } catch {
        continue
      }
      if (event.type === 'session') preset = event.agentPreset ?? null
      if (event.type === 'request/header' && Array.isArray(event.data?.header?.tools) && event.data.header.tools.length > 0) {
        tools = event.data.header.tools
        headerSeq = event.seq
        model = event.data.header?.config?.model ?? null
      }
    }
    if (!tools) continue
    return {
      file,
      mtime: fs.statSync(file).mtimeMs,
      preset,
      model,
      headerSeq,
      tools,
      toolNames: new Set(tools.map((t) => t.name)),
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Effective profile composition through the DSH boot helpers themselves.
// ---------------------------------------------------------------------------
async function loadProfileComposition() {
  const bootPath = path.join(path.dirname(path.dirname(installDir)), '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js')
  if (!exists(bootPath)) return { error: 'dsh-app-boot not found next to the install' }
  try {
    const boot = await import(pathToFileURL(bootPath).href)
    const installAnchor = path.join(installDir, 'package.json')
    const context = {
      binName: 'dsh',
      dir: profileDir,
      installAnchor,
      home,
      patchPath: path.join(profileDir, 'cordis.patch.yml'),
      overlayPaths: [],
      telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED,
    }
    const initial = boot.loadProfileDirectory('dsh', profileDir, installAnchor)
    const patches = boot.readProfilePatches('dsh', context, initial)
    const entries = boot.composeEntries([patches])
    return {
      entries,
      skippedBundles: initial.skippedBundles ?? [],
      bundles: (initial.layers ?? []).map((layer) => layer.packageName),
    }
  } catch (err) {
    return { error: String(err?.message ?? err) }
  }
}

const composition = await loadProfileComposition()

function evaluateDisabled(value) {
  if (value === undefined || value === null || value === false) return { enabled: true }
  if (value === true) return { enabled: false, reason: 'plugin-disabled', expr: null }
  if (value && typeof value === 'object' && typeof value.__jsExpr === 'string') {
    try {
      const profileName = path.basename(profileDir)
      const ctx = { get: (key) => (key === 'profileContext' ? { name: profileName } : undefined) }
      const result = new Function('process', 'ctx', `"use strict";return (${value.__jsExpr});`)(process, ctx)
      return { enabled: !result, expr: value.__jsExpr, evaluated: result }
    } catch (err) {
      return { enabled: null, reason: `disabled-expression-failed: ${String(err?.message ?? err).slice(0, 60)}`, expr: value.__jsExpr }
    }
  }
  return { enabled: null, reason: 'unrecognized-disabled-value', expr: null }
}

const compositionRows = []
function collectComposedRows(entries, preset, scope = { isolated: false, group: null }) {
  for (const entry of entries ?? []) {
    if (!entry || typeof entry !== 'object') continue
    if (entry.name === 'cordis:group' && Array.isArray(entry.config)) {
      const isolated = scope.isolated || Boolean(entry.isolate && Object.keys(entry.isolate).length > 0)
      collectComposedRows(entry.config, preset, { isolated, group: entry.id ?? scope.group })
      continue
    }
    if (entry.name === '@deepseek-ai/dsh-agent-preset' && Array.isArray(entry.config?.plugins)) {
      const presetId = entry.config?.id ?? entry.id ?? null
      collectComposedRows(entry.config.plugins, presetId, { isolated: false, group: null })
      continue
    }
    if (typeof entry.name !== 'string') continue
    const pkg = basePackageName(entry.name)
    if (!pkg) continue
    compositionRows.push({
      id: entry.id ?? null,
      name: entry.name,
      package: pkg,
      preset: preset ?? null,
      disabled: entry.disabled,
      disabledInfo: evaluateDisabled(entry.disabled),
      isolated: scope.isolated,
      group: scope.group,
    })
  }
}
if (composition.entries) collectComposedRows(composition.entries, null)

const runtimeSession = readRuntimeSession()
const runtimeToolMap = new Map((runtimeSession?.tools ?? []).map((tool) => [tool.name, tool]))
const activePreset = runtimeSession?.preset ?? null

// DS Bot masks a few inherited DSH tool groups in Bot sessions
// (`HIDDEN_TOOL_GROUPS` in ds-bot/src/host/tools.js). Read that list from the
// installed DS Bot source instead of repeating it here.
function readDsBotHiddenTools() {
  const dir = path.join(profileDir, 'node_modules', 'ds-bot')
  const file = path.join(dir, 'src', 'host', 'tools.js')
  if (!exists(file)) return new Set()
  try {
    const state = loadModule(file)
    if (!state.ast) return new Set()
    const resolved = evalExpr({ type: 'Identifier', name: 'HIDDEN_TOOL_GROUPS' }, state.top)
    if (resolved.error || !Array.isArray(resolved.value)) return new Set()
    return new Set(resolved.value.flat().filter((name) => typeof name === 'string'))
  } catch {
    return new Set()
  }
}
function rowInActiveScope(row) {
  if (row.preset === null) return true
  if (activePreset === null) return true // no runtime session: all configured presets count as profile-mounted
  return row.preset === activePreset
}

function packageMountInfo(packageName) {
  if (!packageName) return { mounted: false, reason: 'owning package unknown', state: 'unknown' }
  const all = compositionRows.filter((row) => row.package === packageName)
  if (all.length === 0) {
    const skipped = (composition.skippedBundles ?? []).find((entry) => entry.packageName === packageName)
    if (skipped) {
      const reason = String(skipped.reason ?? '').replace(/\s+/g, ' ').slice(0, 140)
      return {
        mounted: false,
        state: 'unavailable',
        reason: `bundle-skipped (incompatible with this harness): ${reason}`,
      }
    }
    return { mounted: false, state: 'unavailable', reason: 'package is not referenced by any enabled plugin in this profile' }
  }
  const active = all.filter(rowInActiveScope)
  if (active.length === 0) {
    const presets = [...new Set(all.map((row) => row.preset).filter(Boolean))]
    return {
      mounted: false,
      state: 'unavailable',
      reason: `not mounted in the active preset (${activePreset ?? 'unknown'}); configured only in ${presets.join(', ') || 'none'}`,
    }
  }
  if (active.some((row) => row.disabledInfo.enabled === true)) {
    const enabled = active.filter((row) => row.disabledInfo.enabled === true)
    return {
      mounted: true,
      state: 'available',
      isolatedOnly: enabled.every((row) => row.isolated === true),
      groups: [...new Set(enabled.map((row) => row.group).filter(Boolean))],
    }
  }
  if (active.some((row) => row.disabledInfo.enabled === null)) {
    const row = active.find((r) => r.disabledInfo.enabled === null)
    return { mounted: true, state: 'unknown', reason: row.disabledInfo.reason ?? 'disabled condition unknown' }
  }
  const platformRow = active.find((row) => row.disabledInfo.expr && /process\.platform/.test(row.disabledInfo.expr))
  if (platformRow) {
    return {
      mounted: false,
      state: 'unavailable',
      reason: `platform-disabled (${platformRow.disabledInfo.expr})`,
    }
  }
  const disabledRow = active.find((row) => row.disabledInfo.expr)
  return {
    mounted: false,
    state: 'unavailable',
    reason: disabledRow ? `plugin-disabled (${disabledRow.disabledInfo.expr})` : 'plugin-disabled (disabled: true)',
  }
}

function jsFiles(root, out = [], depth = 0) {
  if (depth > 4) return out
  let entries
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const p = path.join(root, entry.name)
    if (entry.isDirectory()) {
      if (!['node_modules', '.git', 'dist', 'locale', 'assets'].includes(entry.name)) jsFiles(p, out, depth + 1)
    } else if (/\.(js|mjs|cjs)$/.test(entry.name)) out.push(p)
  }
  return out
}

// ---------------------------------------------------------------------------
// Module state cache: parsed AST and top-level bindings per file.
// ---------------------------------------------------------------------------
const moduleCache = new Map()
function loadModule(file) {
  if (moduleCache.has(file)) return moduleCache.get(file)
  const source = fs.readFileSync(file, 'utf8')
  let ast
  for (const sourceType of ['module', 'script']) {
    try {
      ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType, allowHashBang: true })
      break
    } catch {
      ast = null
    }
  }
  const state = { file, source, ast, imports: new Map(), top: null }
  moduleCache.set(file, state)
  if (!ast) return state
  const scope = new Scope(null, file)
  collectScopeBindings(ast.body, scope)
  for (const stmt of ast.body) {
    if (stmt.type === 'ImportDeclaration') {
      for (const spec of stmt.specifiers) {
        if (spec.type === 'ImportSpecifier') {
          state.imports.set(spec.local.name, {
            from: stmt.source.value,
            imported: spec.imported.name ?? spec.imported.value,
          })
        } else if (spec.type === 'ImportDefaultSpecifier') {
          state.imports.set(spec.local.name, { from: stmt.source.value, imported: 'default' })
        } else if (spec.type === 'ImportNamespaceSpecifier') {
          state.imports.set(spec.local.name, { from: stmt.source.value, imported: '*' })
        }
      }
    }
  }
  state.top = scope
  return state
}

function resolveModuleFile(fromFile, spec) {
  let base
  if (spec.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), spec)
  } else {
    const parts = spec.split('/')
    const pkgName = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
    const sub = spec.slice(pkgName.length + 1)
    const dirs = [path.join(profileDir, 'node_modules', ...pkgName.split('/')), path.join(path.dirname(path.dirname(installDir)), ...pkgName.split('/'))]
    for (const dir of dirs) {
      const manifest = readJson(path.join(dir, 'package.json'))
      if (!manifest) continue
      if (sub) {
        base = path.join(dir, sub)
      } else {
        const main = manifest.module ?? manifest.main ?? 'index.js'
        base = path.join(dir, main)
      }
      const found = resolveCandidate(base)
      if (found) return found
      for (const guess of ['lib/index.js', 'dist/index.js', 'index.js', 'src/index.js']) {
        const f = path.join(dir, guess)
        if (exists(f)) return f
      }
    }
    return null
  }
  return resolveCandidate(base)
}
function resolveCandidate(base) {
  const candidates = [base, `${base}.js`, `${base}.mjs`, `${base}.cjs`, path.join(base, 'index.js'), path.join(base, 'index.mjs')]
  for (const c of candidates) if (exists(c) && fs.statSync(c).isFile()) return c
  return null
}

// ---------------------------------------------------------------------------
// Lexical scopes and tiny static evaluator.
// ---------------------------------------------------------------------------
class Scope {
  constructor(parent, file) {
    this.parent = parent
    this.file = file
    this.vars = new Map()
  }
  define(name, binding) {
    if (!this.vars.has(name)) this.vars.set(name, binding)
  }
  lookup(name) {
    if (this.vars.has(name)) return { binding: this.vars.get(name), scope: this }
    return this.parent ? this.parent.lookup(name) : null
  }
}

function collectScopeBindings(statements, scope) {
  for (const stmt of statements) {
    if (stmt.type === 'ExportNamedDeclaration' && stmt.declaration) collectScopeBindings([stmt.declaration], scope)
    else if (stmt.type === 'FunctionDeclaration' && stmt.id) scope.define(stmt.id.name, { kind: 'fn', node: stmt })
    else if (stmt.type === 'VariableDeclaration') {
      for (const decl of stmt.declarations) {
        if (decl.id.type === 'Identifier' && decl.init) scope.define(decl.id.name, { kind: 'expr', node: decl.init })
        else if (decl.id.type === 'Identifier') scope.define(decl.id.name, { kind: 'value', value: undefined })
      }
    }
  }
}

function bindPattern(pattern, value, scope) {
  if (!pattern) return
  if (pattern.type === 'Identifier') scope.define(pattern.name, { kind: 'value', value })
  else if (pattern.type === 'ArrayPattern') {
    pattern.elements.forEach((el, i) => {
      if (!el) return
      if (el.type === 'RestElement') bindPattern(el.argument, Array.isArray(value) ? value.slice(i) : undefined, scope)
      else bindPattern(el, Array.isArray(value) ? value[i] : undefined, scope)
    })
  } else if (pattern.type === 'ObjectPattern') {
    for (const prop of pattern.properties) {
      if (prop.type === 'RestElement') {
        const { [prop.argument?.name]: _drop, ...rest } = value ?? {}
        bindPattern(prop.argument, rest, scope)
      } else {
        const key = prop.key?.name ?? prop.key?.value
        bindPattern(prop.value, value == null ? undefined : value[key], scope)
      }
    }
  }
}

let lenientSpreads = false

function evalExpr(node, scope, seen = new Set()) {
  if (!node) return { error: 'missing expression' }
  if (seen.has(node)) return { error: 'cycle' }
  seen.add(node)
  const done = (r) => {
    seen.delete(node)
    return r
  }
  try {
    switch (node.type) {
      case 'Literal':
        return done(node.regex ? { error: 'regex literal' } : { value: node.value })
      case 'TemplateLiteral': {
        let text = ''
        for (let i = 0; i < node.quasis.length; i++) {
          text += node.quasis[i].value.cooked ?? node.quasis[i].value.raw
          if (i < node.expressions.length) {
            const r = evalExpr(node.expressions[i], scope, seen)
            if ('error' in r) return done(r)
            text += String(r.value)
          }
        }
        return done({ value: text })
      }
      case 'ArrayExpression': {
        const out = []
        for (const el of node.elements) {
          if (!el) {
            out.push(undefined)
            continue
          }
          if (el.type === 'SpreadElement') {
            const r = evalExpr(el.argument, scope, seen)
            if ('error' in r) return done(r)
            if (Array.isArray(r.value)) out.push(...r.value)
            else if (typeof r.value === 'string') out.push(...r.value)
            else return done({ error: 'spread of non-iterable' })
          } else {
            const r = evalExpr(el, scope, seen)
            if ('error' in r) return done(r)
            out.push(r.value)
          }
        }
        return done({ value: out })
      }
      case 'ObjectExpression': {
        const out = {}
        for (const prop of node.properties) {
          if (prop.type === 'SpreadElement') {
            const r = evalExpr(prop.argument, scope, seen)
            if ('error' in r) {
              if (lenientSpreads) continue
              return done(r)
            }
            if (r.value && typeof r.value === 'object') Object.assign(out, r.value)
            continue
          }
          if (prop.type !== 'Property' || prop.kind !== 'init') return done({ error: 'unsupported object member' })
          let key
          if (prop.computed) {
            const k = evalExpr(prop.key, scope, seen)
            if ('error' in k) return done(k)
            key = String(k.value)
          } else key = prop.key.name ?? prop.key.value
          const value = evalExpr(prop.value, scope, seen)
          if ('error' in value) return done({ error: `${key}: ${value.error}` })
          out[key] = value.value
        }
        return done({ value: out })
      }
      case 'Identifier': {
        const hit = scope.lookup(node.name)
        if (hit) {
          const b = hit.binding
          if (b.kind === 'value') return done({ value: b.value })
          if (b.kind === 'expr') return done(evalExpr(b.node, hit.scope, seen))
          if (b.kind === 'fn') return done({ value: { __fn: true, node: b.node, scope: hit.scope } })
          if (b.kind === 'builtin') return done({ value: b.value })
        }
        const state = loadModule(scope.file)
        const imp = state.imports?.get(node.name)
        if (imp) return done(resolveImport(scope.file, imp))
        if (node.name === 'undefined') return done({ value: undefined })
        return done({ error: `${node.name} is not statically resolvable` })
      }
      case 'MemberExpression': {
        const obj = evalExpr(node.object, scope, seen)
        if ('error' in obj) return done(obj)
        let key
        if (node.computed) {
          const k = evalExpr(node.property, scope, seen)
          if ('error' in k) return done(k)
          key = k.value
        } else key = node.property.name
        if (obj.value == null) return done({ error: `member ${String(key)} of null/undefined` })
        return done({ value: obj.value[key] })
      }
      case 'UnaryExpression': {
        const r = evalExpr(node.argument, scope, seen)
        if ('error' in r) return done(r)
        if (node.operator === '!') return done({ value: !r.value })
        if (node.operator === '-') return done({ value: -r.value })
        if (node.operator === '+') return done({ value: +r.value })
        if (node.operator === 'void') return done({ value: undefined })
        if (node.operator === 'typeof') return done({ value: typeof r.value })
        return done({ error: `operator ${node.operator}` })
      }
      case 'BinaryExpression': {
        const l = evalExpr(node.left, scope, seen)
        if ('error' in l) return done(l)
        const r = evalExpr(node.right, scope, seen)
        if ('error' in r) return done(r)
        const a = l.value
        const b = r.value
        switch (node.operator) {
          case '+': return done({ value: a + b })
          case '-': return done({ value: a - b })
          case '*': return done({ value: a * b })
          case '/': return done({ value: a / b })
          case '%': return done({ value: a % b })
          case '===': return done({ value: a === b })
          case '!==': return done({ value: a !== b })
          case '==': return done({ value: a == b })
          case '!=': return done({ value: a != b })
          case '>': return done({ value: a > b })
          case '<': return done({ value: a < b })
          case '>=': return done({ value: a >= b })
          case '<=': return done({ value: a <= b })
          case '??': return done({ value: a ?? b })
          default: return done({ error: `operator ${node.operator}` })
        }
      }
      case 'LogicalExpression': {
        const l = evalExpr(node.left, scope, seen)
        if ('error' in l) return done(l)
        if (node.operator === '&&') return done(l.value ? evalExpr(node.right, scope, seen) : l)
        if (node.operator === '||') return done(l.value ? l : evalExpr(node.right, scope, seen))
        if (node.operator === '??') return done(l.value != null ? l : evalExpr(node.right, scope, seen))
        return done({ error: `operator ${node.operator}` })
      }
      case 'ConditionalExpression': {
        const t = evalExpr(node.test, scope, seen)
        if ('error' in t) return done(t)
        return done(evalExpr(t.value ? node.consequent : node.alternate, scope, seen))
      }
      case 'CallExpression': {
        const fn = evalExpr(node.callee, scope, seen)
        if ('error' in fn) return done(fn)
        const args = []
        for (const a of node.arguments) {
          if (a.type === 'SpreadElement') return done({ error: 'call spread' })
          const r = evalExpr(a, scope, seen)
          if ('error' in r) return done(r)
          args.push(r.value)
        }
        if (fn.value && fn.value.__fn) return done(callFunction(fn.value.node, fn.value.scope, args))
        if (typeof fn.value === 'function') {
          try {
            return done({ value: fn.value.apply(null, args) })
          } catch (err) {
            return done({ error: String(err?.message ?? err).slice(0, 60) })
          }
        }
        return done({ error: 'call of non-function' })
      }
      case 'NewExpression':
        return done({ error: 'new expression' })
      default:
        return done({ error: `unsupported ${node.type}` })
    }
  } catch (err) {
    return done({ error: String(err?.message ?? err).slice(0, 60) })
  }
}

function callFunction(node, closureScope, args) {
  const callScope = new Scope(closureScope, closureScope.file)
  if (node.params) {
    node.params.forEach((p, i) => bindPattern(p, args[i], callScope))
  }
  if (!node.body) return { error: 'no function body' }
  if (node.body.type !== 'BlockStatement') return evalExpr(node.body, callScope)
  const stmts = node.body.body
  for (const stmt of stmts) {
    if (stmt.type === 'VariableDeclaration') {
      for (const decl of stmt.declarations) {
        if (decl.id.type === 'Identifier') {
          const r = decl.init ? evalExpr(decl.init, callScope) : { value: undefined }
          if ('error' in r) return r
          callScope.define(decl.id.name, { kind: 'value', value: r.value })
        }
      }
    } else if (stmt.type === 'ReturnStatement') {
      return evalExpr(stmt.argument, callScope)
    }
  }
  return { error: 'no static return' }
}

function resolveImport(fromFile, imp) {
  const target = resolveModuleFile(fromFile, imp.from)
  if (!target) return { error: `cannot resolve module ${imp.from}` }
  const mod = loadModule(target)
  if (!mod.ast) return { error: `cannot parse ${path.basename(target)}` }
  if (imp.imported === '*') return { value: { __namespace: true } }
  const b = mod.top.lookup(imp.imported)
  if (!b) return { error: `${imp.imported} not exported by ${imp.from}` }
  const binding = b.binding
  if (binding.kind === 'value') return { value: binding.value }
  if (binding.kind === 'expr') return evalExpr(binding.node, b.scope)
  if (binding.kind === 'fn') return { value: { __fn: true, node: binding.node, scope: b.scope } }
  return { error: `${imp.imported} not static` }
}

// ---------------------------------------------------------------------------
// Find `defineTool({...})` expressions and evaluate their top-level fields.
// ---------------------------------------------------------------------------
const definitions = []
function walk(node, scope, ancestors) {
  if (!node || typeof node !== 'object') return
  const nextAncestors = ancestors
  switch (node.type) {
    case 'Program': {
      const inner = new Scope(scope, scope.file)
      collectScopeBindings(node.body, inner)
      for (const stmt of node.body) walk(stmt, inner, nextAncestors)
      return
    }
    case 'BlockStatement': {
      const inner = new Scope(scope, scope.file)
      collectScopeBindings(node.body, inner)
      for (const stmt of node.body) walk(stmt, inner, nextAncestors)
      return
    }
    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression': {
      if (node.id?.name && node.type === 'FunctionDeclaration') {
        // already bound by collectScopeBindings
      }
      const inner = new Scope(scope, scope.file)
      for (const param of node.params ?? []) {
        if (param.type === 'Identifier') inner.define(param.name, { kind: 'value', value: undefined })
      }
      if (node.body?.type === 'BlockStatement') {
        collectScopeBindings(node.body.body, inner)
        for (const stmt of node.body.body) walk(stmt, inner, nextAncestors)
      } else walk(node.body, inner, nextAncestors)
      return
    }
    case 'ForOfStatement': {
      const iter = evalExpr(node.right, scope)
      const leftPattern =
        node.left?.type === 'VariableDeclaration'
          ? node.left.declarations[0]?.id
          : node.left
      if (!('error' in iter) && Array.isArray(iter.value)) {
        iter.value.forEach((item) => {
          const inner = new Scope(scope, scope.file)
          bindPattern(leftPattern, item, inner)
          if (node.body.type === 'BlockStatement') {
            const blockScope = new Scope(inner, scope.file)
            collectScopeBindings(node.body.body, blockScope)
            for (const stmt of node.body.body) walk(stmt, blockScope, nextAncestors)
          } else walk(node.body, inner, nextAncestors)
        })
      } else {
        const inner = new Scope(scope, scope.file)
        bindPattern(leftPattern, undefined, inner)
        walk(node.body, inner, nextAncestors)
      }
      return
    }
    case 'CallExpression': {
      const calleeName =
        node.callee?.type === 'Identifier'
          ? node.callee.name
          : node.callee?.type === 'MemberExpression' && !node.callee.computed
            ? node.callee.property.name
            : null
      if (calleeName === 'defineTool' && node.arguments[0]?.type === 'ObjectExpression') {
        captureDefinition(node.arguments[0], scope, node)
        return
      }
      break
    }
  }
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue
    const child = node[key]
    if (Array.isArray(child)) {
      for (const item of child) if (item && typeof item.type === 'string') walk(item, scope, nextAncestors)
    } else if (child && typeof child.type === 'string') walk(child, scope, nextAncestors)
  }
}

function propertyOf(obj, name) {
  for (const prop of obj.properties) {
    if (prop.type !== 'Property' || prop.kind !== 'init') continue
    if (prop.computed) continue
    const key = prop.key.name ?? prop.key.value
    if (key === name) return prop
  }
  return null
}

function captureDefinition(obj, scope, callNode) {
  const nameProp = propertyOf(obj, 'name')
  const descProp = propertyOf(obj, 'description')
  const parProp = propertyOf(obj, 'parameters')
  if (!nameProp) return
  const nameVal = evalExpr(nameProp.value, scope)
  if (nameVal.error || typeof nameVal.value !== 'string') return
  let description = null
  if (descProp) {
    const r = evalExpr(descProp.value, scope)
    if (!r.error && typeof r.value === 'string') description = r.value
  }
  let parameters = null
  let paramsLenient = false
  if (parProp) {
    let r = evalExpr(parProp.value, scope)
    if (r.error) {
      lenientSpreads = true
      try {
        r = evalExpr(parProp.value, scope)
      } finally {
        lenientSpreads = false
      }
      if (!r.error) paramsLenient = true
    }
    if (!r.error && r.value && typeof r.value === 'object' && !Array.isArray(r.value)) {
      parameters = normalizeSchema({ type: 'object', properties: r.value })
    }
  }
  definitions.push({
    name: nameVal.value,
    description,
    parameters,
    paramsLenient,
    package: scopePackage(scope.file),
    file: path.relative(REPO, scope.file).replace(/\\/g, '/'),
  })
}
function scopePackage(file) {
  const p = packages.find((pkg) => file.startsWith(pkg.dir + path.sep))
  return p?.manifest.name ?? null
}

// Walk every file once. `defineTool` bodies can contain nested function
// expressions (execute, render); those are walked too, harmless.
const parsedFiles = []
for (const pkg of packages) {
  for (const file of jsFiles(pkg.dir)) {
    let state
    try {
      state = loadModule(file)
    } catch {
      continue
    }
    if (!state.ast) continue
    if (!state.source.includes('defineTool(')) continue
    parsedFiles.push(file)
    walk(state.ast, state.top, [])
  }
}
const dsBotHiddenTools = readDsBotHiddenTools()

// ---------------------------------------------------------------------------
// Merge, dedupe, fall back to the previous snapshot for runtime-configured
// fields, and carry MCP entries forward.
// ---------------------------------------------------------------------------
const previous = readJson(outFile)
const previousTools = new Map((previous?.tools ?? []).map((t) => [t.name, t]))
const fallback = { description: 0, parameters: 0 }
const unresolved = []
const byName = new Map()
for (const def of definitions) {
  const prev = previousTools.get(def.name)
  if (!def.description && prev && typeof prev.description === 'string') {
    def.description = prev.description
    fallback.description++
  }
  if ((!def.parameters || def.paramsLenient) && prev && prev.parameters) {
    def.parameters = prev.parameters
    fallback.parameters++
  }
  if (!def.description || !def.parameters) unresolved.push(def)
  const existing = byName.get(def.name)
  if (!existing) byName.set(def.name, def)
  else {
    const score = (d) => (isMounted(d.package) ? 100 : 0) + (d.description ? 2 : 0) + (d.parameters ? 1 : 0)
    if (score(def) > score(existing)) byName.set(def.name, def)
    else if (score(def) === score(existing) && def.file < existing.file) byName.set(def.name, def)
  }
}

// ---------------------------------------------------------------------------
// Merge the runtime table with the static catalogue. The runtime table wins
// for description/parameters; a static definition is only `available` when
// it is in that table (or, with no runtime session at all, when its package
// is mounted in the profile). Everything else carries a reason.
// ---------------------------------------------------------------------------
const toolMap = new Map()
for (const tool of runtimeSession?.tools ?? []) {
  toolMap.set(tool.name, {
    name: tool.name,
    description: tool.description ?? null,
    parameters: tool.parameters ?? null,
    availability: { state: 'available', reason: 'runtime tool table (session request/header)' },
  })
}
const runtimeOnlyPlain = []
for (const def of byName.values()) {
  const runtimeTool = runtimeToolMap.get(def.name)
  if (runtimeTool) {
    const entry = toolMap.get(def.name)
    if (entry && def.package) entry.package = def.package
    continue
  }
  if (!/^mcp__/.test(def.name)) runtimeOnlyPlain.push(def.name)
  let availability
  const mount = packageMountInfo(def.package)
  if (!runtimeSession) {
    availability =
      mount.state === 'available'
        ? { state: 'available', reason: 'mounted in the profile composition (no runtime session table found)' }
        : { state: mount.state, reason: mount.reason }
  } else if (mount.state !== 'available') {
    availability = { state: mount.state, reason: mount.reason }
  } else if (dsBotHiddenTools.has(def.name)) {
    availability = {
      state: 'unavailable',
      reason: 'masked by DS Bot for Bot sessions (HIDDEN_TOOL_GROUPS in ds-bot/src/host/tools.js)',
    }
  } else if (def.package === 'ds-bot') {
    availability = {
      state: 'unknown',
      reason: 'mounted in the profile but absent from the current runtime tool table (DS Bot registers or restricts its tools per session)',
    }
  } else if (mount.isolatedOnly) {
    availability = {
      state: 'available',
      reason: `mounted in an isolated preset group (${mount.groups.join(', ') || 'group'}) and not masked by DS Bot; disclosed only while that scope is active`,
    }
  } else {
    availability = {
      state: 'unknown',
      reason: 'mounted in the active preset but absent from the current runtime tool table (service-gated or not registered)',
    }
  }
  toolMap.set(def.name, {
    name: def.name,
    description: def.description,
    parameters: def.parameters,
    ...(def.package ? { package: def.package } : {}),
    availability,
  })
}

// MCP tools are connector-provided. The current runtime table is authoritative;
// entries only present in an older snapshot are kept as unavailable evidence
// rather than silently counted.
const staleMcp = (previous?.tools ?? []).filter((t) => /^mcp__/.test(t.name) && !runtimeToolMap.has(t.name))
for (const tool of staleMcp) {
  toolMap.set(tool.name, {
    name: tool.name,
    description: tool.description ?? null,
    parameters: tool.parameters ?? null,
    availability: {
      state: 'unavailable',
      reason: 'not in the current runtime connector tool table (carried from an older snapshot)',
    },
  })
}

const tools = [...toolMap.values()].sort((a, b) => a.name.localeCompare(b.name))
const availabilityCounts = { available: 0, unavailable: 0, unknown: 0 }
for (const tool of tools) {
  const state = tool.availability?.state ?? 'unknown'
  availabilityCounts[state] = (availabilityCounts[state] ?? 0) + 1
}
const notAvailable = tools
  .filter((tool) => tool.availability?.state !== 'available')
  .map((tool) => ({
    name: tool.name,
    state: tool.availability?.state ?? 'unknown',
    reason: tool.availability?.reason ?? 'no availability evidence',
    ...(tool.package ? { package: tool.package } : {}),
  }))

const out = {
  source:
    'tools/capture-raw.mjs: runtime tool table from the newest session request/header, ' +
    'supplemented by a static defineTool scan of installed packages and profile composition ' +
    '(@deepseek-ai/dsh-app-boot composeEntries)',
  harnessVersion: installPkg.version,
  capturedFormat: 2,
  count: tools.length,
  runtime: runtimeSession
    ? {
        source: 'session request/header tools',
        session: path.basename(path.dirname(runtimeSession.file)),
        preset: runtimeSession.preset,
        model: runtimeSession.model,
        headerSeq: runtimeSession.headerSeq,
        toolCount: runtimeSession.tools.length,
        plainTools: runtimeSession.tools.filter((t) => !/^mcp__/.test(t.name)).length,
        mcpTools: runtimeSession.tools.filter((t) => /^mcp__/.test(t.name)).length,
      }
    : null,
  composition: composition.error
    ? { error: composition.error }
    : {
        source: '@deepseek-ai/dsh-app-boot loadProfileDirectory + readProfilePatches + composeEntries',
        activePreset,
        bundles: composition.bundles,
        skippedBundles: composition.skippedBundles.map((entry) => ({
          packageName: entry.packageName,
          reason: String(entry.reason ?? '').replace(/\s+/g, ' ').slice(0, 200),
        })),
      },
  availability: availabilityCounts,
  notAvailable,
  tools,
}
fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, JSON.stringify(out, null, 2) + '\n')

console.log(`capture-raw: harness ${installPkg.version}`)
console.log(`capture-raw: scanned ${parsedFiles.length} files in ${packages.length} packages`)
console.log(`capture-raw: ${definitions.length} defineTool definitions, ${byName.size} unique plain tools`)
if (runtimeSession) {
  const plain = runtimeSession.tools.filter((t) => !/^mcp__/.test(t.name)).length
  const mcp = runtimeSession.tools.length - plain
  console.log(
    `capture-raw: runtime table from session ${path.basename(path.dirname(runtimeSession.file))} (preset ${runtimeSession.preset ?? 'unknown'}): ` +
      `${runtimeSession.tools.length} tools (${plain} plain, ${mcp} mcp)`,
  )
} else {
  console.log('capture-raw: no runtime session request/header found; availability falls back to profile composition only')
}
if (!composition.error) {
  console.log(
    `capture-raw: profile bundles: ${composition.bundles.join(', ') || '(none)'}` +
      (composition.skippedBundles.length ? `; skipped: ${composition.skippedBundles.map((b) => b.packageName).join(', ')}` : ''),
  )
}
console.log(`capture-raw: availability: ${availabilityCounts.available ?? 0} available, ${availabilityCounts.unavailable ?? 0} unavailable, ${availabilityCounts.unknown ?? 0} unknown`)
if (fallback.description || fallback.parameters) {
  console.log(`capture-raw: carried fields from the previous snapshot: ${fallback.description} description(s), ${fallback.parameters} parameter schema(s)`)
}
if (unresolved.length) {
  const names = [...new Set(unresolved.map((d) => `${d.name}${d.description ? '' : ' (no description)'}${d.parameters ? '' : ' (no parameters)'}`))]
  console.log(`capture-raw: ${names.length} definitions with an unresolved field: ${names.slice(0, 20).join(', ')}${names.length > 20 ? ', ...' : ''}`)
}
console.log(`capture-raw: wrote ${path.relative(REPO, outFile).replace(/\\/g, '/')} (${tools.length} tools)`)
