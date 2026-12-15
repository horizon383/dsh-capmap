#!/usr/bin/env node
/**
 * Build the DSH capability ledger from (a) runtime snapshot files under raw/
 * and (b) a read-only scan of the running profile and installation.
 *
 * Deterministic by construction: inputs are files, nothing is time-stamped,
 * every list is sorted, and JSON keys are written in a fixed order. Running it
 * twice must produce byte-identical output; `--check` enforces that.
 *
 * Usage (the Desktop Electron binary is asar-aware, plain `node` is not):
 *   $env:ELECTRON_RUN_AS_NODE = '1'
 *   & $env:DSH_NODE_EXECUTABLE tools/scan-capabilities.mjs
 *   & $env:DSH_NODE_EXECUTABLE tools/scan-capabilities.mjs --check
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import crypto from 'node:crypto'
import { classifyTool, toolLayer, toolPackage } from '../lib/classify.mjs'
import { scanProfile } from '../lib/profile-scan.mjs'
import { exportOutputSchemas, toolPresenceStatus } from '../lib/output-schemas.mjs'
import { checkSnapshotVersion } from '../lib/snapshot-guard.mjs'
import { normalizeSchema, typeSignature } from '../lib/schema.mjs'
import { attachSemantics, SCOPES, SCOPE_REFINEMENTS, SEMANTIC_TAGS } from '../lib/semantics.mjs'
import { mcpOutputFor, probeSummary, splitMcpId } from '../lib/mcp-output.mjs'
import { applyDeclaration, loadManifest, planDeclarations, validateManifest } from '../lib/manifest.mjs'
import { contentHashOf, sortById } from '../lib/ledger-hash.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const RAW = path.join(ROOT, 'raw')
const OUT_JSON = path.join(ROOT, 'capabilities.json')
const OUT_MD = path.join(ROOT, 'capabilities.md')
const FORMAT = 'dsh-capabilities/1'

const argv = process.argv.slice(2)
const check = argv.includes('--check')

function arg(name, fallback) {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}

const profileDir = arg('profile', process.env.DSH_PROFILE_DIR ?? '')
const installDir = arg('install', process.env.DSH_INSTALL_DIR ?? '')
if (!profileDir || !installDir) {
  console.error('DSH_PROFILE_DIR and DSH_INSTALL_DIR must be set (or pass --profile/--install).')
  process.exit(2)
}

function readRaw(name) {
  const file = path.join(RAW, name)
  const text = fs.readFileSync(file, 'utf8')
  return { data: JSON.parse(text), sha256: crypto.createHash('sha256').update(text).digest('hex') }
}

if (!fs.existsSync(RAW)) {
  console.error(
    'raw/ snapshots are missing. They are a capture of one DSH host (tools, connectors, skills)\n' +
      'and are intentionally not committed. Generate them against a live DSH installation first;\n' +
      'see README "Known boundaries" and docs/REPORT3.md for the capture procedure.',
  )
  process.exit(2)
}

const toolsRaw = readRaw('tools.json')
const connectorsRaw = readRaw('connectors.json')
const skillsRaw = readRaw('skills.json')

/**
 * Optional: the recorded result of one read-only `tools/list` per MCP server.
 * Without it, MCP output schemas stay null with a "not probed" reason.
 */
function readMcpSnapshot() {
  try {
    const file = path.join(RAW, 'mcp-output-schemas.json')
    const text = fs.readFileSync(file, 'utf8')
    return { data: JSON.parse(text), sha256: crypto.createHash('sha256').update(text).digest('hex') }
  } catch {
    return null
  }
}
const mcpSnapshot = readMcpSnapshot()

/**
 * Optional: declared consumes/emits. A declaration wins over the inference for
 * the fields it names and is validated against the same fixed vocabularies, so a
 * typo fails the scan instead of quietly dropping an edge.
 */
const { manifest, errors: manifestErrors } = loadManifest(ROOT)
if (manifestErrors.length) {
  console.error(`capmap.manifest.json is invalid:\n  ${manifestErrors.join('\n  ')}`)
  process.exit(2)
}
const scan = scanProfile({ profileDir, installDir })

// A degraded read (wrong runtime, wrong --install, asar not readable) produces a
// smaller ledger with a null harness version, and would silently overwrite a good
// file. Refuse instead: the only safe outcome of an unreadable install is failure.
if (!scan.harness.readable || !scan.harness.version) {
  console.error(
    `cannot read the DSH installation at ${installDir}: no package name/version.\n` +
      'A plain node cannot read an app.asar install; run `npm run scan`, which picks the\n' +
      'asar-aware runtime from DSH_NODE_EXECUTABLE, or pass --install <dir> explicitly.\n' +
      'Nothing was written.',
  )
  process.exit(2)
}

// The tool list comes from a captured snapshot, not from the running process, so a
// snapshot from another release reports tools this install no longer has while the
// rest of the ledger looks freshly scanned.
const snapshotVersion = toolsRaw.data.harnessVersion ?? null
const staleGuard = checkSnapshotVersion({
  snapshotVersion,
  targetVersion: scan.harness.version,
  allowStale: argv.includes('--allow-stale-snapshot'),
})
if (staleGuard.message) console.error(`snapshot: ${staleGuard.message}`)
if (!staleGuard.ok) {
  console.error(
    'refusing to scan: the ledger would list tools this install does not have.\n' +
      'Recapture raw/ against this release, or pass --allow-stale-snapshot to scan anyway\n' +
      '(the ledger then records which snapshot it was built from).',
  )
  process.exit(2)
}

// Which names does this install actually know? A name the snapshot lists but no
// package defines — and whose owning package no longer even mentions it — is a
// *removed* tool, not a tool whose schema could not be read. Names built at
// runtime stay: they exist, the static extractor just cannot name them.
const rawToolPresence = toolPresenceStatus(
  toolsRaw.data.tools
    .filter((tool) => !/^mcp__/.test(tool.name))
    .map((tool) => ({ name: tool.name, packageName: toolPackage(tool.name) })),
  { profileDir, installDir },
)
const removedTools = []
const notAvailableTools = []

const capabilities = []
const blindSpots = []
/** @param {any} entry */
function add(entry) {
  capabilities.push(entry)
}

// ---------------------------------------------------------------------------
// 1. Model-callable tools, split into DSH/DS Bot tools and MCP tools.
// ---------------------------------------------------------------------------
const mcpServers = new Map()
const toolEntries = []

for (const tool of toolsRaw.data.tools) {
  const name = tool.name
  const cls = classifyTool(name)
  const inputSchema = tool.parameters ?? null
  const mcp = /^mcp__([a-z0-9_-]+)__(.+)$/.exec(name)

  // Availability is decided by capture-raw from the runtime tool table
  // (session request/header) and the profile composition. Only entries the
  // capture marked `available` (or legacy snapshots without a marker) enter
  // the ledger and the graph; the rest stay recorded in snapshot.notAvailable.
  const availability = tool.availability ?? { state: 'available', reason: 'legacy snapshot without an availability marker' }
  if (availability.state !== 'available') {
    notAvailableTools.push({
      name,
      state: availability.state,
      reason: availability.reason ?? 'availability state without a reason',
      ...(tool.package ? { package: tool.package } : {}),
    })
    continue
  }

  // A snapshot entry no installed package knows is a tool the target release
  // removed. Recorded and excluded, never turned into an entry with a null schema.
  if (!mcp && rawToolPresence.get(name) === 'missing') {
    removedTools.push({ name, reason: 'no installed package registers this name' })
    continue
  }

  const base = {
    description: tool.description ?? null,
    inputSchema,
    outputSchema: null,
    sideEffects: cls.sideEffects,
    writes: cls.writes,
    irreversible: cls.irreversible,
    sideEffectsBasis: cls.basis,
    sideEffectsNote: cls.note,
    cost: {
      tokens: 'unknown',
      latency: 'unknown',
      billing: /^(web_|mail_|request_connector|retry_connector|read_browser|list_mcp_|read_mcp_)/.test(name)
        ? 'external'
        : cls.sideEffects === 'network'
          ? 'external'
          : 'none',
    },
    availability: { state: 'available' },
  }

  if (mcp) {
    const server = mcp[1]
    const short = mcp[2]
    add({
      id: `mcp:${server}.${short}`,
      kind: 'mcp',
      name: short,
      description: base.description,
      inputSchema: base.inputSchema,
      outputSchema: null,
      sideEffects: base.sideEffects,
      writes: base.writes,
      irreversible: base.irreversible,
      sideEffectsBasis: base.sideEffectsBasis,
      sideEffectsNote: base.sideEffectsNote,
      cost: base.cost,
      source: { layer: 'mcp', package: `connector:${server}`, origin: 'connector-injected MCP tool' },
      availability: { state: 'available' },
      evidence: [
        {
          source: 'cordis_inspect_query host/Tool.listTools',
          detail: `tool "${name}" with its runtime JSON Schema`,
        },
      ],
    })
    if (!mcpServers.has(server)) mcpServers.set(server, [])
    mcpServers.get(server).push(short)
    continue
  }

  toolEntries.push({
    id: `tool:${name}`,
    kind: 'tool',
    name,
    ...base,
    source: {
      layer: toolLayer(name),
      package: toolPackage(name),
      origin: toolLayer(name) === 'dsh' ? 'running Harness tool registry' : 'DS Bot tool layer',
    },
    evidence: [
      {
        source: 'cordis_inspect_query host/Tool.listTools',
        detail: 'name, description and parameters captured verbatim',
      },
    ],
  })
}

for (const entry of toolEntries) add(entry)

// MCP server containers, so "which servers are mounted" is queryable directly.
const connectorById = new Map((connectorsRaw.data.connected ?? []).map((c) => [c.id, c]))
for (const [server, shortNames] of [...mcpServers].sort(([a], [b]) => (a < b ? -1 : 1))) {
  const connector = connectorById.get(server)
  add({
    id: `mcp:${server}`,
    kind: 'mcp',
    name: connector?.name ?? server,
    description: connector?.description ?? `MCP server "${server}"`,
    inputSchema: null,
    outputSchema: null,
    sideEffects: 'network',
    writes: 'remote',
    irreversible: false,
    sideEffectsBasis: 'manual-review',
    sideEffectsNote: 'an MCP server is reached over the network; per-tool risk is on each mcp:<server>.* entry',
    cost: { tokens: 'unknown', latency: 'unknown', billing: 'external' },
    source: { layer: 'mcp', package: `connector:${server}`, origin: 'connected DS Bot connector' },
    availability: { state: connector ? 'connected' : 'unknown' },
    evidence: [
      { source: 'list_connectors', detail: connector ? `${connector.name} reported connected` : 'server not in the connector catalog snapshot' },
      { source: 'cordis_inspect_query host/Tool.listTools', detail: `${shortNames.length} tools exposed as mcp__${server}__*` },
    ],
  })
}

// ---------------------------------------------------------------------------
// 2. Installed plugin packages and bundles.
// ---------------------------------------------------------------------------
for (const pkg of scan.packages) {
  const provided = pkg.provides.length
  add({
    id: `plugin:${pkg.name}`,
    kind: 'plugin',
    name: pkg.name,
    description: pkg.description,
    inputSchema: null,
    outputSchema: null,
    sideEffects: 'unknown',
    writes: 'unknown',
    irreversible: false,
    sideEffectsBasis: 'unknown',
    sideEffectsNote: 'a plugin runs inside the Host process; its effect depends on its code and config',
    cost: { tokens: 'unknown', latency: 'unknown', billing: 'none' },
    source: {
      layer: pkg.scope === 'install' ? 'dsh-install' : 'profile',
      package: pkg.name,
      version: pkg.version,
      installType: pkg.installType,
      installSpec: pkg.installSpec,
      dir: pkg.realDir ?? pkg.dir,
      origin: pkg.isBundle ? 'profile bundle' : 'profile dependency',
    },
    availability: {
      state: pkg.readable ? 'installed' : 'unresolved',
      mounted: pkg.isBundle,
    },
    provides: pkg.provides,
    presets: pkg.presets.map((p) => p.id),
    evidence: [
      { source: `profile package.json`, detail: `"${pkg.name}": "${pkg.installSpec}"` },
      {
        source: pkg.hasPatch ? `${pkg.name} patch` : 'package manifest',
        detail: pkg.hasPatch ? `${provided} loader row(s): ${pkg.provides.map((r) => r.id).join(', ')}` : 'no dsh.bundle.patch declared',
      },
    ],
  })
}

// ---------------------------------------------------------------------------
// 3. Skills (session catalog snapshot) and presets (declared by bundle patches).
// ---------------------------------------------------------------------------
for (const skill of skillsRaw.data.skills) {
  const owner = scan.skillOwners[skill.name] ?? null
  add({
    id: `skill:${skill.name}`,
    kind: 'skill',
    name: skill.name,
    description: skill.description,
    inputSchema: null,
    outputSchema: null,
    sideEffects: 'read',
    writes: 'none',
    irreversible: false,
    sideEffectsBasis: 'manual-review',
    sideEffectsNote: 'loading a skill adds instructions; the tools it tells the model to call carry their own risk',
    cost: { tokens: 'unknown', latency: 'unknown', billing: 'none' },
    source: { layer: 'dsh-install', package: owner, origin: 'session skill catalog' },
    availability: { state: 'available' },
    evidence: [
      { source: 'session skill catalog', detail: 'name and description as offered to this agent' },
      ...(owner ? [{ source: `${owner}/skills/${skill.name}/SKILL.md`, detail: 'skill file found in the installed package' }] : []),
    ],
  })
}

const presetEntries = []
for (const pkg of scan.packages) {
  for (const preset of pkg.presets) {
    presetEntries.push({
      id: `preset:${preset.id}`,
      kind: 'preset',
      name: preset.name ?? preset.id,
      description: preset.description ?? null,
      inputSchema: null,
      outputSchema: null,
      sideEffects: 'read',
      writes: 'none',
      irreversible: false,
      sideEffectsBasis: 'manual-review',
      sideEffectsNote: 'a preset is a composition declaration; choosing it changes which plugins a new session mounts',
      cost: { tokens: 'unknown', latency: 'unknown', billing: 'none' },
      source: {
        layer: pkg.scope === 'install' ? 'dsh-install' : 'profile',
        package: pkg.name,
        origin: preset.file ? `${pkg.name}/${preset.file}` : 'package patch',
      },
      availability: { state: pkg.isBundle ? 'declared-by-mounted-bundle' : 'declared-by-installed-package' },
      order: preset.order,
      pluginCount: preset.pluginCount,
      evidence: [
        {
          source: preset.file ? `${pkg.name}/${preset.file}` : `${pkg.name} patch`,
          detail: `loader row ${preset.loaderRow}, ${preset.pluginCount} top-level plugin row(s)`,
        },
      ],
    })
  }
}
for (const entry of presetEntries.sort((a, b) => (a.id < b.id ? -1 : 1))) add(entry)

// ---------------------------------------------------------------------------
// 4. Output schemas: static export from the package that owns each tool.
// ---------------------------------------------------------------------------
const outputSchemas = exportOutputSchemas(
  capabilities
    .filter((entry) => entry.kind === 'tool')
    .map((entry) => ({ name: entry.name, packageName: entry.source?.package ?? null })),
  { profileDir, installDir },
)

const REASONS = {
  mcp: 'MCP tool: its output schema lives in the remote server and is not in any installed package',
  'mcp-server': 'an MCP server is a container; its tools carry their own schemas',
  plugin: 'a plugin package has no model-visible output schema',
  skill: 'a skill supplies instructions, not a typed value',
  preset: 'a preset is a composition declaration',
}

for (const entry of capabilities) {
  if (entry.kind === 'tool') {
    const found = outputSchemas.get(entry.name)
    if (found?.schema) {
      entry.outputSchema = normalizeSchema(found.schema)
      entry.outputSchemaSource = found.source
      entry.outputSchemaReason = null
    } else {
      entry.outputSchema = null
      entry.outputSchemaSource = null
      entry.outputSchemaReason = found?.reason ?? 'not exported'
    }
  } else if (entry.kind === 'mcp') {
    // Filled from the recorded tools/list response when one exists; otherwise
    // every entry records why it is still null.
    const found = mcpOutputFor(mcpSnapshot?.data, entry)
    entry.outputSchema = found.schema ? normalizeSchema(found.schema) : null
    entry.outputSchemaSource = found.schema ? found.source : null
    entry.outputSchemaReason = found.schema ? null : found.reason
  } else {
    entry.outputSchema = null
    entry.outputSchemaSource = null
    entry.outputSchemaReason = REASONS[entry.kind] ?? 'no output schema'
  }
  entry.typeSignature = {
    input: entry.inputSchema ? typeSignature(normalizeSchema(entry.inputSchema)) : null,
    output: entry.outputSchema ? typeSignature(entry.outputSchema) : null,
  }
  attachSemantics(entry)
  applyDeclaration(entry, manifest)
}

// A declaration naming an id or field the ledger does not have is a typo that
// would otherwise be silently ignored. Validate against the finished entries, and
// report per declaration what was applied.
if (manifest) {
  const declarationErrors = validateManifest(manifest, { capabilities })
  if (declarationErrors.length) {
    console.error(`capmap.manifest.json does not match the ledger:\n  ${declarationErrors.join('\n  ')}`)
    process.exit(2)
  }
}
const declarations = manifest ? planDeclarations(manifest, { capabilities }) : null
if (declarations) {
  console.log(
    `manifest: ${declarations.applied.length} declaration(s) applied, ${declarations.ignored.length} ignored, ` +
      `${declarations.bridges.length} bridge(s)`,
  )
  for (const entry of declarations.ignored) console.log(`  ignored ${entry.id}: ${entry.reason}`)
}

const toolEntriesWithSchema = capabilities.filter((e) => e.kind === 'tool' && e.outputSchema)
const toolEntriesWithout = capabilities.filter((e) => e.kind === 'tool' && !e.outputSchema)
const mcpToolEntries = capabilities.filter((e) => e.kind === 'mcp' && splitMcpId(e.id).tool !== null)
const mcpEntriesWithSchema = mcpToolEntries.filter((e) => e.outputSchema)

const tagCounts = { input: {}, output: {} }
const scopeCounts = { input: {}, output: {} }
for (const entry of capabilities) {
  for (const label of Object.values(entry.semantics?.input ?? {})) {
    tagCounts.input[label.tag] = (tagCounts.input[label.tag] ?? 0) + 1
    scopeCounts.input[label.scope] = (scopeCounts.input[label.scope] ?? 0) + 1
  }
  for (const label of Object.values(entry.semantics?.output ?? {})) {
    tagCounts.output[label.tag] = (tagCounts.output[label.tag] ?? 0) + 1
    scopeCounts.output[label.scope] = (scopeCounts.output[label.scope] ?? 0) + 1
  }
}

// ---------------------------------------------------------------------------
// Stats, blind spots, and deterministic serialization.
// ---------------------------------------------------------------------------
const byKind = {}
const bySideEffect = {}
for (const entry of capabilities) {
  byKind[entry.kind] = (byKind[entry.kind] ?? 0) + 1
  bySideEffect[entry.sideEffects] = (bySideEffect[entry.sideEffects] ?? 0) + 1
}

blindSpots.push(
  `Output schemas: statically exportable for ${toolEntriesWithSchema.length}/${toolEntriesWithSchema.length + toolEntriesWithout.length} DSH/DS Bot tools; the other ${toolEntriesWithout.length} are null with a per-entry reason (computed tool names, non-literal schema expressions, or no installed source).`,
  `MCP output schemas: ${mcpEntriesWithSchema.length} of ${mcpToolEntries.length} MCP tools have one. They come from one recorded read-only \`tools/list\` per server (tools/mcp-tools-list.mjs); each null MCP entry states whether the server declared nothing, or the probe could not read it. See docs/MCP-OUTPUT.md.`,
  'Costs: token, latency and billing figures are not measured; billing is a static label (external|none), the rest is "unknown".',
  'Loader activation: per-row status (schema/inactive/absent) from Config.listConfigs was not captured, so availability is "installed/mounted", not "active".',
  'Active preset: the preset this session runs cannot be read from the filesystem, so presets are listed as declared, not as active.',
  'Skills: the list is the session skill catalog snapshot; a skill installed but not offered to this agent is not listed.',
  'MCP: only servers whose tools reached this agent are listed; a configured-but-broken server is invisible here.',
  `Plugin to tool ownership: tool source packages are inferred from the shipped layout or a curated table; null means unknown.`,
  `Raw tool snapshot: ${toolsRaw.data.tools.length} name(s) listed, ${removedTools.length} excluded because no installed package registers them` +
    (removedTools.length ? ` (${removedTools.map((t) => t.name).join(', ')})` : '') +
    '.',
)

/**
 * Stable identity of the capability content, independent of the statistics block
 * and of any timestamp: sha256 over the id-sorted entries. `tools/diff.mjs` uses
 * it to say whether two ledgers hold the same content without comparing bytes.
 */
const sortedCapabilities = sortById(capabilities)
const contentHash = contentHashOf({ capabilities: sortedCapabilities })

const doc = {
  format: FORMAT,
  generatedBy: 'tools/scan-capabilities.mjs',
  contentHash,
  manifest: manifest
    ? {
        file: 'capmap.manifest.json',
        declarations: manifest.capabilities.length,
        applied: declarations.applied,
        ignored: declarations.ignored,
        bridges: declarations.bridges,
      }
    : null,
  harness: { version: scan.harness.version, package: scan.harness.name },
  profile: { name: scan.profile.name, bundles: scan.profile.bundles, dependencies: scan.profile.dependencies },
  // Which capture the tool list came from, and what the target install no longer
  // registers. A stale snapshot is never allowed to look like a clean scan.
  snapshot: {
    tools: 'raw/tools.json',
    harnessVersion: snapshotVersion,
    targetHarnessVersion: scan.harness.version,
    stale: staleGuard.stale,
    removed: removedTools,
    notAvailable: notAvailableTools,
    availability: {
      declared: toolsRaw.data.tools.length,
      available: toolsRaw.data.tools.length - notAvailableTools.length,
      unavailable: notAvailableTools.filter((tool) => tool.state === 'unavailable').length,
      unknown: notAvailableTools.filter((tool) => tool.state === 'unknown').length,
    },
  },
  inputs: [
    { path: 'raw/tools.json', sha256: toolsRaw.sha256, count: toolsRaw.data.tools.length },
    { path: 'raw/connectors.json', sha256: connectorsRaw.sha256, count: connectorsRaw.data.connected.length },
    { path: 'raw/skills.json', sha256: skillsRaw.sha256, count: skillsRaw.data.skills.length },
    ...(mcpSnapshot
      ? [{ path: 'raw/mcp-output-schemas.json', sha256: mcpSnapshot.sha256, count: mcpSnapshot.data.servers?.length ?? 0 }]
      : []),
    { path: 'profile package.json', sha256: null, count: scan.packages.length },
  ],
  stats: {
    total: capabilities.length,
    byKind,
    bySideEffect,
    outputSchema: {
      tool: {
        total: toolEntriesWithSchema.length + toolEntriesWithout.length,
        withSchema: toolEntriesWithSchema.length,
        withoutSchema: toolEntriesWithout.length,
      },
      mcp: {
        total: mcpToolEntries.length,
        withSchema: mcpEntriesWithSchema.length,
      },
    },
    mcpProbe: probeSummary(mcpSnapshot?.data),
    semantics: {
      vocabulary: SEMANTIC_TAGS,
      scopes: SCOPES,
      refinements: SCOPE_REFINEMENTS,
      inputFields: Object.values(tagCounts.input).reduce((n, v) => n + v, 0),
      outputFields: Object.values(tagCounts.output).reduce((n, v) => n + v, 0),
      byTag: {
        input: Object.fromEntries(Object.entries(tagCounts.input).sort(([a], [b]) => a.localeCompare(b))),
        output: Object.fromEntries(Object.entries(tagCounts.output).sort(([a], [b]) => a.localeCompare(b))),
      },
      byScope: {
        input: Object.fromEntries(Object.entries(scopeCounts.input).sort(([a], [b]) => a.localeCompare(b))),
        output: Object.fromEntries(Object.entries(scopeCounts.output).sort(([a], [b]) => a.localeCompare(b))),
      },
    },
  },
  capabilities: sortedCapabilities,
  blindSpots,
}

const json = JSON.stringify(doc, null, 2) + '\n'
const md = renderMarkdown(doc)

if (check) {
  const current = existsRead(OUT_JSON)
  if (current !== json) {
    console.error('capabilities.json is stale; run scan-capabilities.mjs without --check.')
    process.exit(1)
  }
  console.log(`deterministic: capabilities.json matches (${doc.stats.total} entries)`)
  process.exit(0)
}

fs.writeFileSync(OUT_JSON, json)
fs.writeFileSync(OUT_MD, md)
console.log(
  `wrote capabilities.json (${doc.stats.total} entries) and capabilities.md from ` +
    `${scan.packages.length} packages, ${toolsRaw.data.tools.length} tools, ${skillsRaw.data.skills.length} skills`,
)

function existsRead(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

function cell(value) {
  if (value === null || value === undefined || value === '') return '—'
  return String(value).replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

function renderMarkdown(document) {
  const lines = []
  lines.push('# DSH capability ledger')
  lines.push('')
  lines.push(`Generated by \`${document.generatedBy}\` from the running Harness **${document.harness.version ?? 'unknown'}**.`)
  lines.push('Do not edit by hand: re-run the scanner instead. Queries: `tools/cap.mjs`.')
  lines.push('')
  lines.push('Counts are published in one place, `docs/COUNTS.md`; this file lists the entries themselves.')
  lines.push('')

  const kindOrder = ['tool', 'mcp', 'plugin', 'skill', 'preset']
  const titles = {
    tool: 'Tools (DSH / DS Bot)',
    mcp: 'MCP servers and their tools',
    plugin: 'Installed plugins and bundles',
    skill: 'Skills',
    preset: 'Presets',
  }

  for (const kind of kindOrder) {
    const rows = document.capabilities.filter((c) => c.kind === kind)
    if (!rows.length) continue
    lines.push(`## ${titles[kind]} (${rows.length})`)
    lines.push('')
    if (kind === 'tool') {
      lines.push('| id | side effect | writes | availability | package | scope | params | out |')
      lines.push('|---|---|---|---|---|---|---|---|')
      for (const c of rows) {
        const params = c.inputSchema?.properties ? Object.keys(c.inputSchema.properties).length : 0
        lines.push(
          `| ${cell(c.id)} | ${cell(c.sideEffects)} | ${cell(c.writes)} | ${cell(c.availability.state)} | ${cell(c.source.package)} | ${cell(c.semantics?.scope)} | ${params} | ${cell(c.typeSignature?.output)} |`,
        )
      }
    } else if (kind === 'mcp') {
      lines.push('| id | side effect | writes | availability | scope | params | out |')
      lines.push('|---|---|---|---|---|---|---|')
      for (const c of rows) {
        const params = c.inputSchema?.properties ? Object.keys(c.inputSchema.properties).length : 0
        lines.push(
          `| ${cell(c.id)} | ${cell(c.sideEffects)} | ${cell(c.writes)} | ${cell(c.availability.state)} | ${cell(c.semantics?.scope)} | ${params} | ${cell(c.typeSignature?.output)} |`,
        )
      }
    } else if (kind === 'plugin') {
      lines.push('| id | version | installed | mounted | provides |')
      lines.push('|---|---|---|---|---|')
      for (const c of rows) {
        lines.push(
          `| ${cell(c.id)} | ${cell(c.source.version)} | ${cell(c.availability.state)} | ${
            c.availability.mounted ? 'yes' : 'no'
          } | ${cell((c.provides ?? []).map((p) => p.id).join(', ') || null)} |`,
        )
      }
    } else if (kind === 'skill') {
      lines.push('| id | package | description |')
      lines.push('|---|---|---|')
      for (const c of rows) {
        lines.push(`| ${cell(c.id)} | ${cell(c.source.package)} | ${cell((c.description ?? '').slice(0, 90))} |`)
      }
    } else {
      lines.push('| id | name | order | plugins | declared by |')
      lines.push('|---|---|---|---|---|')
      for (const c of rows) {
        lines.push(
          `| ${cell(c.id)} | ${cell(c.name)} | ${cell(c.order)} | ${cell(c.pluginCount)} | ${cell(c.source.origin)} |`,
        )
      }
    }
    lines.push('')
  }

  lines.push('## Semantic tags')
  lines.push('')
  lines.push(
    `Controlled vocabulary: ${document.stats.semantics.vocabulary.join(', ')}; \`unlabeled\` means not decidable. ` +
      `${document.stats.semantics.inputFields} input fields and ${document.stats.semantics.outputFields} output fields tagged.`,
  )
  lines.push('')
  const tags = [...new Set([...Object.keys(document.stats.semantics.byTag.input), ...Object.keys(document.stats.semantics.byTag.output)])].sort()
  lines.push('| tag | input fields | output fields |')
  lines.push('|---|---|---|')
  for (const tag of tags) {
    lines.push(
      `| ${cell(tag)} | ${document.stats.semantics.byTag.input[tag] ?? 0} | ${document.stats.semantics.byTag.output[tag] ?? 0} |`,
    )
  }
  lines.push('')
  lines.push(`Scopes: ${document.stats.semantics.scopes.join(', ')}. Refinements: ${document.stats.semantics.refinements.join(', ')}.`)
  lines.push('')
  lines.push('| scope | input fields | output fields |')
  lines.push('|---|---|---|')
  const scopes = [...new Set([...Object.keys(document.stats.semantics.byScope.input), ...Object.keys(document.stats.semantics.byScope.output)])].sort()
  for (const scope of scopes) {
    lines.push(
      `| ${cell(scope)} | ${document.stats.semantics.byScope.input[scope] ?? 0} | ${document.stats.semantics.byScope.output[scope] ?? 0} |`,
    )
  }
  lines.push('')

  lines.push('## Blind spots')
  lines.push('')
  for (const spot of document.blindSpots) lines.push(`- ${spot}`)
  lines.push('')
  return lines.join('\n')
}
