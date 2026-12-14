/**
 * Static export of tool output schemas from installed packages.
 *
 * A `ToolDefinition` carries `output: { schema, render }`. In shipped code that
 * is an object literal, sometimes held in a local or imported `const`, and
 * sometimes built from a spread of a local constant (`[...STATUSES]`). This
 * module resolves exactly those static shapes and refuses anything that depends
 * on runtime values.
 *
 * It never calls a tool. It DOES evaluate static JavaScript literals with
 * `new Function` inside the scanner process, resolving the local and imported
 * constants they reference; an identifier that cannot be resolved is reported
 * as a reason, not guessed. Evaluating package source is a trust boundary:
 * run the scanner only against installations you trust.
 */
import fs from 'node:fs'
import path from 'node:path'

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'locale', 'assets'])

function exists(p) {
  try {
    return fs.existsSync(p)
  } catch {
    return false
  }
}
function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

export function resolvePackageDir(name, { profileDir, packagesRoot }) {
  const candidates = [path.join(profileDir, 'node_modules', name)]
  if (name.startsWith('@deepseek-ai/')) candidates.push(path.join(packagesRoot, name.slice('@deepseek-ai/'.length)))
  else if (!name.includes('/')) candidates.push(path.join(packagesRoot, name))
  for (const dir of candidates) if (exists(path.join(dir, 'package.json'))) return dir
  return null
}

function jsFiles(root, depth = 0, out = []) {
  if (depth > 3) return out
  let entries
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const p = path.join(root, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) jsFiles(p, depth + 1, out)
    } else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) {
      out.push(p)
    }
  }
  return out
}

/** Index just past the brace matching `text[open]`. */
function matchBraces(text, open) {
  let depth = 0
  let quote = null
  let escaped = false
  for (let i = open; i < text.length; i++) {
    const ch = text[i]
    const next = text[i + 1]
    if (quote) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '/' && next === '/') {
      const nl = text.indexOf('\n', i)
      i = nl < 0 ? text.length : nl
      continue
    }
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i)
      i = end < 0 ? text.length : end + 1
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return i + 1
    }
  }
  return -1
}

function topLevelEntries(body) {
  const chunks = []
  let depth = 0
  let quote = null
  let escaped = false
  let start = 0
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (quote) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '/' && body[i + 1] === '/') {
      const nl = body.indexOf('\n', i)
      i = nl < 0 ? body.length : nl
      continue
    }
    if (ch === '/' && body[i + 1] === '*') {
      const end = body.indexOf('*/', i)
      i = end < 0 ? body.length : end + 1
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '{' || ch === '[' || ch === '(') depth++
    else if (ch === '}' || ch === ']' || ch === ')') depth--
    else if (ch === ',' && depth === 0) {
      chunks.push(body.slice(start, i))
      start = i + 1
    }
  }
  chunks.push(body.slice(start))
  return chunks
    .map((chunk) => {
      const shorthand = /^\s*(["']?)([A-Za-z_$][\w$]*)\1\s*$/.exec(chunk)
      if (shorthand) return { key: shorthand[2], value: shorthand[2], shorthand: true }
      const m = /^\s*["']?([A-Za-z_$][\w$]*)["']?\s*:\s*([\s\S]*)$/.exec(chunk)
      return m ? { key: m[1], value: m[2].trim(), shorthand: false } : null
    })
    .filter(Boolean)
}

/** Find `const|let|var NAME = <expr>` and return the expression text. */
function localConst(fileText, name) {
  const re = new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*=\\s*`)
  const m = re.exec(fileText)
  if (!m) return null
  let i = m.index + m[0].length
  if (fileText[i] === '{' || fileText[i] === '[') {
    const close = fileText[i] === '{' ? matchBraces(fileText, i) : matchBrackets(fileText, i)
    return close < 0 ? null : fileText.slice(i, close)
  }
  const end = fileText.indexOf(';', i)
  if (end < 0) return null
  return fileText.slice(i, end).trim()
}

function matchBrackets(text, open) {
  let depth = 0
  let quote = null
  let escaped = false
  for (let i = open; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '[') depth++
    else if (ch === ']') {
      depth--
      if (depth === 0) return i + 1
    }
  }
  return -1
}

/** Find `name` imported from a relative module or a package specifier in this file. */
function importedFrom(fileText, name) {
  const re = /import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g
  let m
  while ((m = re.exec(fileText))) {
    for (const spec of m[1].split(',')) {
      const parts = spec.trim().split(/\s+as\s+/)
      const exported = parts[0].trim()
      const local = (parts[1] ?? parts[0]).trim()
      if (local === name && exported) return { from: m[2], exported }
    }
  }
  return null
}

function filesOfPackage(pkgName, ctx) {
  const dir = resolvePackageDir(pkgName, ctx)
  if (!dir) return []
  return [...jsFiles(path.join(dir, 'lib')), ...jsFiles(path.join(dir, 'src'))]
}

/** Resolve one identifier to its static initializer expression, locally or through an import. */
function findBinding(name, file, fileText, ctx, depth = 0) {
  if (depth > 2) return null
  const local = localConst(fileText, name)
  if (local) return { expr: local, file, fileText }

  const imported = importedFrom(fileText, name)
  if (!imported) return null
  let candidates = []
  if (imported.from.startsWith('.')) {
    const target = path.resolve(path.dirname(file), imported.from)
    candidates = [target, `${target}.js`, path.join(target, 'index.js')]
  } else {
    candidates = filesOfPackage(imported.from, ctx)
  }
  for (const candidate of candidates) {
    const text = readText(candidate)
    if (!text) continue
    const expr = localConst(text, imported.exported)
    if (expr) return { expr, file: candidate, fileText: text }
  }
  return null
}

/**
 * Evaluate a static JS literal, resolving local and imported constants it
 * references. Returns `{value}` or `{error}`.
 */
function evalStatic(text, file, fileText, ctx, depth = 0) {
  if (depth > 6) return { error: 'static value nested too deep' }
  try {
    return { value: new Function(`"use strict";return (${text});`)() }
  } catch (err) {
    const missing = /^(\w+) is not defined$/.exec(String(err?.message ?? ''))
    if (!missing) return { error: `unevaluable (${String(err?.message ?? err).slice(0, 60)})` }
    const binding = findBinding(missing[1], file, fileText, ctx, depth)
    if (!binding) return { error: `unevaluable (${missing[1]} is not a static local or imported value)` }
    const resolved = evalStatic(binding.expr, binding.file, binding.fileText, ctx, depth + 1)
    if (resolved.error) return resolved
    try {
      const value = new Function(missing[1], `"use strict";return (${text});`)(resolved.value)
      return { value }
    } catch (err2) {
      return { error: `unevaluable (${String(err2?.message ?? err2).slice(0, 60)})` }
    }
  }
}

/**
 * Resolve the `name` of a definition. Shipped code sometimes names a tool
 * through a constant (`name: TODO_WRITE_TOOL_NAME`, imported from a sibling
 * module), so a literal-only rule silently drops such a definition.
 */
function resolveDefinitionName(entry, file, fileText, ctx) {
  const literal = /^["'](.+)["']$/.exec(entry.value)
  if (literal) return literal[1]
  if (!/^[A-Za-z_$][\w$]*$/.test(entry.value)) return null
  const binding = findBinding(entry.value, file, fileText, ctx)
  if (!binding) return null
  const evaluated = evalStatic(binding.expr, binding.file, binding.fileText, ctx)
  return typeof evaluated.value === 'string' ? evaluated.value : null
}

function definitionsIn(text, file, ctx) {
  const found = []
  const pattern = /defineTool\(\s*\{/g
  let match
  while ((match = pattern.exec(text))) {
    const open = text.indexOf('{', match.index)
    const close = matchBraces(text, open)
    if (close < 0) continue
    const body = text.slice(open + 1, close - 1)
    const nameEntry = topLevelEntries(body).find((e) => e.key === 'name')
    if (!nameEntry || nameEntry.shorthand) continue
    const name = resolveDefinitionName(nameEntry, file, text, ctx)
    if (!name) continue
    found.push({ name, body, file, fileText: text })
  }
  return found
}

/** Packages that can define model-facing tools: the hinted ones and anything depending on dsh-tools. */
function candidatePackages({ profileDir, packagesRoot }, hinted) {
  const out = new Set(hinted)
  const roots = [path.join(profileDir, 'node_modules'), packagesRoot]
  for (const root of roots) {
    let scopes
    try {
      scopes = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    } catch {
      continue
    }
    for (const scope of scopes) {
      const names = scope.startsWith('@') ? jsDirs(path.join(root, scope)).map((n) => `${scope}/${n}`) : [scope]
      for (const name of names) {
        if (out.has(name)) continue
        const dir = path.join(root, ...name.split('/'))
        const manifest = readJson(path.join(dir, 'package.json'))
        if (!manifest) continue
        const deps = { ...(manifest.dependencies ?? {}), ...(manifest.peerDependencies ?? {}) }
        if (deps['@deepseek-ai/dsh-tools'] || deps['@deepseek-ai/dsh-plugin-manager']) out.add(name)
      }
    }
  }
  return [...out].sort()
}

function jsDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch {
    return []
  }
}

/** Index every `defineTool({...})` definition in the candidate packages by name. */
function buildDefinitionIndex(ctx, hinted) {
  const index = new Map()
  for (const pkg of candidatePackages(ctx, hinted)) {
    const dir = resolvePackageDir(pkg, ctx)
    if (!dir) continue
    const files = [...jsFiles(path.join(dir, 'lib')), ...jsFiles(path.join(dir, 'src'))]
    for (const file of files) {
      const text = readText(file)
      if (!text || !text.includes('defineTool(')) continue
      for (const definition of definitionsIn(text, file, ctx)) {
        if (!index.has(definition.name)) index.set(definition.name, { pkg, dir, ...definition })
      }
    }
  }
  return index
}

/**
 * Every tool name an installed package registers, whether or not its output
 * schema is statically exportable. `packageNames` are the packages the ledger
 * already attributes tools to: a host bundle such as `ds-bot` defines tools
 * without depending on `dsh-tools`, so the dependency heuristic alone would miss
 * them.
 */
export function exportRegisteredToolNames({ profileDir, installDir, packageNames = [] }) {
  const ctx = { profileDir, packagesRoot: path.dirname(installDir) }
  return new Set(buildDefinitionIndex(ctx, packageNames).keys())
}

/** Does the package the ledger attributes this tool to still mention the name? */
function ownerMentions(name, packageName, ctx) {
  if (!packageName) return false
  const dir = resolvePackageDir(packageName, ctx)
  if (!dir) return false
  for (const file of [...jsFiles(path.join(dir, 'lib')), ...jsFiles(path.join(dir, 'src'))]) {
    const text = readText(file)
    if (text && text.includes(name)) return true
  }
  return false
}

/**
 * Presence of each tool name in the target install, used to reconcile a
 * snapshot's tool list against what the install can still produce.
 *
 *   definition — a `defineTool({ name })` literal or constant resolves to it
 *   dynamic    — the owning package mentions the name but builds it at runtime
 *                (for example a loop `for (const [name] of [...]) defineTool({ name })`)
 *                so it exists even though the static extractor cannot name it
 *   missing    — the owning package does not exist, or never mentions the name:
 *                the release removed this tool
 *   unknown    — no owning package is recorded, so nothing can be inferred
 */
export function toolPresenceStatus(tools, { profileDir, installDir }) {
  const ctx = { profileDir, packagesRoot: path.dirname(installDir) }
  const hinted = [...new Set(tools.map((t) => t.packageName).filter(Boolean))]
  const index = buildDefinitionIndex(ctx, hinted)
  const status = new Map()
  for (const tool of tools) {
    if (index.has(tool.name)) status.set(tool.name, 'definition')
    else if (!tool.packageName) status.set(tool.name, 'unknown')
    else if (ownerMentions(tool.name, tool.packageName, ctx)) status.set(tool.name, 'dynamic')
    else status.set(tool.name, 'missing')
  }
  return status
}

/**
 * @param {Array<{name: string, packageName: string | null}>} tools
 * @param {{profileDir: string, installDir: string}} options
 * @returns {Map<string, {schema: any, source: string} | {reason: string}>}
 */
export function exportOutputSchemas(tools, { profileDir, installDir }) {
  const packagesRoot = path.dirname(installDir)
  const ctx = { profileDir, packagesRoot }
  const hinted = [...new Set(tools.map((t) => t.packageName).filter(Boolean))]
  const index = buildDefinitionIndex(ctx, hinted)

  const results = new Map()
  for (const tool of tools) {
    const hit = index.get(tool.name)
    if (!hit) {
      // Two different facts, never conflated: the package still builds this tool
      // at runtime (so the schema exists but is not statically reachable), or no
      // installed package knows the name any more.
      const reason = ownerMentions(tool.name, tool.packageName, ctx)
        ? 'definition exists but builds its tool name at runtime (no static defineTool literal)'
        : 'definition not found in installed packages that register tools'
      results.set(tool.name, { reason })
      continue
    }
    const entries = topLevelEntries(hit.body)
    const outputEntry = entries.find((e) => e.key === 'output')
    if (!outputEntry) {
      results.set(tool.name, { reason: 'definition has no output block' })
      continue
    }
    const outputValue = outputEntry.shorthand ? outputEntry.key : outputEntry.value
    const outputText = resolveExpression(outputValue, hit.file, hit.fileText, ctx)
    if (!outputText) {
      results.set(tool.name, { reason: 'output block is not a static object literal' })
      continue
    }
    const schemaEntry = topLevelEntries(outputText.slice(1, -1)).find((e) => e.key === 'schema')
    if (!schemaEntry) {
      results.set(tool.name, { reason: 'output block has no schema' })
      continue
    }
    const schemaValue = schemaEntry.shorthand ? schemaEntry.key : schemaEntry.value
    const schemaText = resolveExpression(schemaValue, hit.file, hit.fileText, ctx)
    if (!schemaText) {
      results.set(tool.name, { reason: 'output schema is not a static object literal' })
      continue
    }
    const evaluated = evalStatic(schemaText, hit.file, hit.fileText, ctx)
    if (evaluated.error) {
      results.set(tool.name, { reason: evaluated.error })
      continue
    }
    results.set(tool.name, {
      schema: evaluated.value,
      source: `${hit.pkg}/${path.relative(hit.dir, hit.file).replace(/\\/g, '/')}`,
    })
  }
  return results
}

/** Resolve an identifier or inline object literal to its object text (local const or one-hop import). */
function resolveExpression(expr, file, fileText, ctx) {
  const text = String(expr ?? '').trim()
  if (!text) return null
  if (text.startsWith('{')) {
    const end = matchBraces(text, 0)
    return end < 0 ? null : text.slice(0, end)
  }
  if (!/^[A-Za-z_$][\w$]*$/.test(text)) return null
  const binding = findBinding(text, file, fileText, ctx)
  if (!binding || !binding.expr.startsWith('{')) return null
  const end = matchBraces(binding.expr, 0)
  return end < 0 ? null : binding.expr.slice(0, end)
}
