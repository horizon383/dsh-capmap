#!/usr/bin/env node
/**
 * Query the capability ledger and the composition graph. Reads capabilities.json
 * and edges.json only; no host access, no network.
 *
 *   node tools/cap.mjs search <keyword...>   find capabilities by id/name/description/package
 *   node tools/cap.mjs side-effects          everything that is not read-only, riskiest first
 *   node tools/cap.mjs show <id>             one entry with its schemas and evidence
 *   node tools/cap.mjs stats                 counts by kind and side effect
 *   node tools/cap.mjs kinds <kind>          ids of tool|mcp|plugin|skill|preset
 *   node tools/cap.mjs compose <tool-id>     whose inputs this tool's output can feed
 *   node tools/cap.mjs inputs <tool-id>      whose output can feed this tool
 *   node tools/cap.mjs chain <from> <to>     shortest usable route (BFS, at most 4 hops)
 *   node tools/cap.mjs plan "<goal>"         candidate starts/ends from keywords, then 1-3 routes
 *
 * Add --json to any command for machine-readable output, and --all to list every
 * edge instead of the first page.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createGraph } from '../lib/graph.mjs'
import { planGoal } from '../lib/plan.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const LEDGER = path.join(path.dirname(HERE), 'capabilities.json')
const EDGES = path.join(path.dirname(HERE), 'edges.json')

let ledger
try {
  ledger = JSON.parse(fs.readFileSync(LEDGER, 'utf8'))
} catch (err) {
  console.error(`cannot read ${LEDGER}: ${String(err?.message ?? err)}`)
  console.error('Run tools/scan-capabilities.mjs first.')
  process.exit(2)
}

const argv = process.argv.slice(2)
const asJson = argv.includes('--json')
const showAll = argv.includes('--all')
const loose = argv.includes('--loose')
const allowDestructive = argv.includes('--allow-destructive')
const allowIncomplete = argv.includes('--allow-incomplete')
const args = argv.filter(
  (a) => !['--json', '--all', '--loose', '--allow-destructive', '--allow-incomplete'].includes(a),
)
const command = args[0]
const items = ledger.capabilities
const byId = new Map(items.map((entry) => [entry.id, entry]))

const RISK = { destructive: 5, spend: 4, network: 3, 'local-write': 2, unknown: 1, read: 0 }

function out(value) {
  if (asJson) console.log(JSON.stringify(value, null, 2))
  return asJson
}

function loadEdges() {
  try {
    return JSON.parse(fs.readFileSync(EDGES, 'utf8'))
  } catch {
    console.error(`cannot read ${EDGES}; run tools/edges.mjs first.`)
    process.exit(2)
  }
}

let graphCache = null
/** Ledger + graph search, shared with `plan` and the evaluation smoke. */
function graph() {
  if (!graphCache) graphCache = createGraph({ ledger, edges: loadEdges() })
  return graphCache
}

/** Accept `tool:read`, `read`, or `mcp:github.list_issues`. */
function resolveId(input) {
  const text = String(input ?? '')
  if (byId.has(text)) return text
  if (byId.has(`tool:${text}`)) return `tool:${text}`
  if (byId.has(`mcp:${text}`)) return `mcp:${text}`
  return null
}

function requiredCoverage(edge) {
  return graph().requiredCoverage(edge)
}

function display(id) {
  const entry = byId.get(id)
  return entry ? `${id} (${entry.name})` : id
}

function printEdges(rows, direction, title) {
  const exact = rows.filter((r) => r.confidence === 'exact')
  const semantic = rows.filter((r) => r.confidence === 'semantic')
  const loose = rows.filter((r) => r.confidence === 'type-only')
  console.log(title)
  console.log('')

  const show = (list) => {
    for (const edge of list) {
      const target = direction === 'out' ? edge.to : edge.from
      const mapping = edge.mappings[0]
      const left = mapping.fromField ?? 'whole output'
      console.log(
        `  ${edge.confidence.padEnd(9)} ${target.padEnd(42)} ${left} (${mapping.fromTag}@${mapping.fromScope}) -> ` +
          `${mapping.toField} (${mapping.toTag}@${mapping.toScope})`,
      )
    }
  }

  console.log(`exact (${exact.length})`)
  show(exact.slice(0, showAll ? exact.length : 15))
  if (!showAll && exact.length > 15) console.log(`  ... ${exact.length - 15} more (use --all)`)

  if (semantic.length) {
    console.log('')
    const byBasis = {}
    for (const edge of semantic) byBasis[edge.basis] = (byBasis[edge.basis] ?? 0) + 1
    console.log(
      `semantic (${semantic.length}): ${Object.entries(byBasis)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ')} — same tag and scope, different field name`,
    )
    show(semantic.slice(0, showAll ? semantic.length : 10))
    if (!showAll && semantic.length > 10) console.log(`  ... ${semantic.length - 10} more (use --all)`)
  } else {
    console.log('')
    console.log('semantic (0)')
  }

  if (loose.length) {
    console.log('')
    const byBasis = {}
    for (const edge of loose) byBasis[edge.basis] = (byBasis[edge.basis] ?? 0) + 1
    console.log(
      `type-only (${loose.length}): ${Object.entries(byBasis)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ')} — possible false positives`,
    )
    show(loose.slice(0, showAll ? loose.length : 10))
    if (!showAll && loose.length > 10) console.log(`  ... ${loose.length - 10} more (use --all)`)
  }
}

function printTable(rows, columns, title) {
  const lines = []
  if (title) {
    lines.push(title)
    lines.push('')
  }
  const widths = columns.map((c) =>
    Math.max(c.label.length, ...rows.slice(0, 200).map((r) => String(c.value(r) ?? '').length), 3),
  )
  lines.push(columns.map((c, i) => c.label.padEnd(widths[i])).join('  '))
  lines.push(widths.map((w) => '-'.repeat(w)).join('  '))
  for (const row of rows) lines.push(columns.map((c, i) => String(c.value(row) ?? '').padEnd(widths[i])).join('  '))
  console.log(lines.join('\n'))
}

function sourceOf(entry) {
  return entry.source?.package ?? entry.source?.origin ?? '—'
}

function match(entry, words) {
  const hay = [
    entry.id,
    entry.name,
    entry.description ?? '',
    entry.source?.package ?? '',
    entry.source?.origin ?? '',
    ...(entry.provides ?? []).map((p) => p.id),
    ...(entry.provides ?? []).map((p) => p.name ?? ''),
  ]
    .join(' ')
    .toLowerCase()
  return words.every((w) => hay.includes(w))
}

if (!command || command === 'help' || command === '--help') {
  console.log(
    [
      'usage:',
      '  node tools/cap.mjs search <keyword...>',
      '  node tools/cap.mjs side-effects',
      '  node tools/cap.mjs show <id>',
      '  node tools/cap.mjs stats',
      '  node tools/cap.mjs kinds <kind>',
      '  node tools/cap.mjs compose <tool-id>',
      '  node tools/cap.mjs inputs <tool-id>',
      '  node tools/cap.mjs chain <from> <to>',
      '  node tools/cap.mjs why <from> <to>       why a pair connects or where it is blocked (reason codes)',
      '  node tools/cap.mjs doctor                compare the ledger harness version with the install',
      '  node tools/cap.mjs plan "<goal>"',
      '',
      'add --json for machine-readable output, --all to list every edge',
      'chain: safe mode by default (exact + semantic, no destructive/irreversible target, required fields filled);',
      '       --loose adds type-only edges, --allow-destructive allows destructive or irreversible targets,',
      '       --allow-incomplete allows hops that leave required fields unfilled',
    ].join('\n'),
  )
  process.exit(0)
}

if (command === 'search') {
  const words = args.slice(1).map((w) => w.toLowerCase())
  if (!words.length) {
    console.error('usage: node tools/cap.mjs search <keyword...>')
    process.exit(2)
  }
  const hits = items.filter((entry) => match(entry, words)).sort((a, b) => a.id.localeCompare(b.id))
  if (out({ command: 'search', query: words, count: hits.length, hits })) process.exit(0)
  if (!hits.length) {
    console.log(`no capability matches ${words.join(' ')}`)
    process.exit(1)
  }
  printTable(
    hits,
    [
      { label: 'kind', value: (r) => r.kind },
      { label: 'id', value: (r) => r.id },
      { label: 'side effect', value: (r) => r.sideEffects },
      { label: 'available', value: (r) => r.availability?.state ?? '—' },
      { label: 'source', value: sourceOf },
      { label: 'what it does', value: (r) => (r.description ?? '').split('\n')[0].slice(0, 64) },
    ],
    `${hits.length} match(es) for "${words.join(' ')}"`,
  )
  process.exit(0)
}

if (command === 'side-effects') {
  const rows = items
    .filter((entry) => entry.sideEffects !== 'read')
    .sort((a, b) => (RISK[b.sideEffects] ?? 0) - (RISK[a.sideEffects] ?? 0) || a.id.localeCompare(b.id))
  if (out({ command: 'side-effects', count: rows.length, entries: rows })) process.exit(0)
  printTable(
    rows,
    [
      { label: 'side effect', value: (r) => r.sideEffects },
      { label: 'writes', value: (r) => r.writes },
      { label: 'irreversible', value: (r) => (r.irreversible ? 'yes' : 'no') },
      { label: 'id', value: (r) => r.id },
      { label: 'why', value: (r) => (r.sideEffectsNote ?? '').slice(0, 58) },
    ],
    `${rows.length} non-read capabilities (of ${items.length})`,
  )
  process.exit(0)
}

if (command === 'show') {
  const id = args[1]
  const entry = items.find((e) => e.id === id)
  if (!entry) {
    const close = items.filter((e) => e.id.includes(String(id ?? ''))).slice(0, 10)
    console.error(`no capability with id "${id ?? ''}"`)
    if (close.length) console.error(`similar: ${close.map((e) => e.id).join(', ')}`)
    process.exit(1)
  }
  if (out(entry)) process.exit(0)
  console.log(JSON.stringify(entry, null, 2))
  process.exit(0)
}

if (command === 'stats') {
  if (out(ledger.stats)) process.exit(0)
  console.log(`harness ${ledger.harness?.version ?? 'unknown'} · ${items.length} capabilities`)
  console.log('')
  for (const [kind, count] of Object.entries(ledger.stats.byKind)) console.log(`  ${kind.padEnd(8)} ${count}`)
  console.log('')
  for (const [level, count] of Object.entries(ledger.stats.bySideEffect)) console.log(`  ${level.padEnd(12)} ${count}`)
  process.exit(0)
}

if (command === 'kinds') {
  const kind = args[1]
  const rows = items.filter((e) => e.kind === kind).sort((a, b) => a.id.localeCompare(b.id))
  if (out({ kind, count: rows.length, ids: rows.map((e) => e.id) })) process.exit(0)
  if (!rows.length) {
    console.error(`no capabilities of kind "${kind ?? ''}"; kinds: tool, mcp, plugin, skill, preset`)
    process.exit(1)
  }
  for (const row of rows) console.log(row.id)
  process.exit(0)
}

if (command === 'compose' || command === 'inputs') {
  const id = resolveId(args[1])
  if (!id) {
    console.error(`unknown tool id "${args[1] ?? ''}"; try tools/cap.mjs search <name>`)
    process.exit(2)
  }
  const graphDoc = loadEdges()
  const direction = command === 'compose' ? 'out' : 'in'
  const rows = graphDoc.edges
    .filter((e) => (direction === 'out' ? e.from === id : e.to === id))
    .sort((a, b) => (a.confidence === b.confidence ? 0 : a.confidence === 'exact' ? -1 : 1) || a[(direction === 'out' ? 'to' : 'from')].localeCompare(b[(direction === 'out' ? 'to' : 'from')]))
  if (out({ command, id, count: rows.length, edges: rows })) process.exit(0)
  const title =
    direction === 'out'
      ? `compose ${display(id)} -> ${rows.length} consumer(s)`
      : `inputs ${display(id)} <- ${rows.length} producer(s)`
  if (!rows.length) {
    const entry = byId.get(id)
    console.log(`${title}`)
    if (!entry?.outputSchema && direction === 'out') {
      console.log('')
      console.log(`no edge: this tool has no exported output schema (${entry?.outputSchemaReason ?? 'unknown reason'}).`)
    }
    process.exit(0)
  }
  printEdges(rows, direction, title)
  process.exit(0)
}

if (command === 'chain') {
  const from = resolveId(args[1])
  const to = resolveId(args[2])
  if (!from || !to) {
    console.error('usage: node tools/cap.mjs chain <from-tool> <to-tool> [--loose] [--allow-destructive]')
    process.exit(2)
  }
  const search = graph()
  const safePath = search.findPath(from, to, { loose, allowDestructive, allowIncomplete })
  if (out({ command: 'chain', from, to, loose, allowDestructive, allowIncomplete, path: safePath?.map((step) => ({ node: step.node, edge: step.edge, coverage: requiredCoverage(step.edge) })) ?? null })) process.exit(0)

  if (!safePath) {
    const reasons = []
    const base = { loose, allowDestructive, allowIncomplete }
    if (!loose && search.findPath(from, to, { ...base, loose: true })) {
      reasons.push('a path exists only if type-only edges are allowed; rerun with --loose')
    }
    if (!allowDestructive && search.findPath(from, to, { ...base, allowDestructive: true })) {
      reasons.push('a path exists only through a destructive or irreversible tool; rerun with --allow-destructive to see it')
    }
    if (!allowIncomplete && search.findPath(from, to, { ...base, allowIncomplete: true })) {
      reasons.push('a path exists only by leaving required fields unfilled; rerun with --allow-incomplete to see it')
    }
    if (!reasons.length && search.findPath(from, to, { loose: true, allowDestructive: true, allowIncomplete: true })) {
      reasons.push('a path exists only with all three restrictions waived: --loose --allow-destructive --allow-incomplete')
    }
    console.log(`no safe path ${from} -> ${to} within 4 hops.`)
    for (const reason of reasons) console.log(`  ${reason}`)

    // A declared data bridge is not a graph node, so it cannot be planned through;
    // naming it is still the most useful next step for the caller.
    const startLabels = new Set(
      Object.values(byId.get(from)?.semantics?.output ?? {}).map((label) => `${label.tag}@${label.scope}`),
    )
    const bridgeOf = new Map(search.bridges.map((bridge) => [bridge.id, bridge]))
    const closers = search.projections
      .filter((projection) => projection.to === to)
      .filter((projection) => {
        const declaredConsumes = Object.values(bridgeOf.get(projection.from)?.consumes ?? {})
        return declaredConsumes.some((label) => startLabels.has(`${label.tag}@${label.scope}`))
      })
      .map((projection) => projection.from)
    if (closers.length) {
      console.log('')
      console.log(`a declared data bridge could fill this in one hop: ${[...new Set(closers)].join(', ')}`)
      console.log('  see capmap.manifest.json and docs/BRIDGE-GAPS.md; bridges run from a chain spec, not from chain')
    }
    process.exit(1)
  }

  const hops = safePath.length
  // The label must say which gates were waived: printing "safe mode" while
  // --allow-destructive is on is a lie the reader cannot check.
  const waivers = [loose && 'loose', allowIncomplete && 'incomplete', allowDestructive && 'destructive'].filter(Boolean)
  const modeLabel = waivers.length ? `waived(${waivers.join('+')})` : 'safe mode'
  console.log(`chain ${from} -> ${to} (${hops} hop(s), ${modeLabel})`)
  const startEntry = byId.get(from)
  const startRequired = Array.isArray(startEntry?.inputSchema?.required) ? startEntry.inputSchema.required : []
  if (startRequired.length) console.log(`  start: ${from} required=[${startRequired.join(', ')}] (user-provided)`)

  const spend = new Set()
  let incomplete = 0
  safePath.forEach((step, index) => {
    const edge = step.edge
    const target = byId.get(edge.to)
    const effect = target?.sideEffects ?? 'unknown'
    if (effect === 'spend') spend.add(edge.to)
    const mapping = edge.mappings[0]
    const left = mapping.fromField ?? 'whole output'
    const irreversible = target?.irreversible === true ? '  irreversible=yes' : ''
    console.log(
      `  ${index + 1}. ${step.node} -> ${edge.to}  [${edge.confidence}]  sideEffects=${effect}${irreversible}  ` +
        `${left} (${mapping.fromTag}@${mapping.fromScope}) -> ${mapping.toField} (${mapping.toTag}@${mapping.toScope})`,
    )
    const coverage = requiredCoverage(edge)
    if (coverage.status === 'incomplete') incomplete += 1
    const shown =
      coverage.status === 'unknown'
        ? `required: unknown (${coverage.note})`
        : `required: filled=[${coverage.filled.join(', ')}] missing=[${coverage.missing.join(', ')}]` +
          (coverage.defaults.length ? ` defaulted=[${coverage.defaults.join(', ')}]` : '') +
          ` (${coverage.status})`
    console.log(`     ${shown}`)
  })
  if (spend.size) {
    console.log('')
    console.log(`WARNING: this path passes through spend tools: ${[...spend].join(', ')}`)
  }
  if (incomplete) {
    console.log('')
    console.log(`WARNING: ${incomplete} hop(s) leave required fields unfilled (allowed by --allow-incomplete).`)
  }
  const networks = safePath.filter((step) => byId.get(step.edge.to)?.sideEffects === 'network').length
  if (networks) console.log(`note: ${networks} hop(s) are network calls; every hop above is annotated.`)
  process.exit(0)
}

if (command === 'why') {
  const from = resolveId(args[1])
  const to = resolveId(args[2])
  if (!from || !to) {
    console.error('usage: node tools/cap.mjs why <from-tool> <to-tool> [--json]')
    process.exit(2)
  }
  const search = graph()
  const why = search.whyPath(from, to)
  const flagOf = { loose: '--loose', allowDestructive: '--allow-destructive', allowIncomplete: '--allow-incomplete' }
  if (
    out({
      command: 'why',
      contract: 'capmap-why-json/1',
      from,
      to,
      reachable: why.reachable,
      reasonCodes: why.reasonCodes,
      requiredGates: why.requiredGates,
      requiredFlags: why.requiredGates.map((gate) => flagOf[gate]),
      blockers: why.blockers,
      path: why.path.map((step) => ({
        hop: step.hop,
        from: step.from,
        to: step.to,
        edge: step.edge,
        coverage: step.coverage,
        sideEffects: step.sideEffects,
        irreversible: step.irreversible,
      })),
    })
  ) {
    process.exit(why.reachable ? 0 : 1)
  }

  const unknown = why.reasonCodes.some((code) => code === 'unknown-start' || code === 'unknown-end')
  if (unknown) {
    console.log(`why ${from} -> ${to}: unknown endpoint (${why.reasonCodes.join(', ')}).`)
    process.exit(2)
  }
  if (why.reachable) {
    console.log(`why ${from} -> ${to}: reachable in ${why.path.length} hop(s) in safe mode.`)
    for (const step of why.path) {
      const mapping = step.edge.mappings[0]
      const left = mapping.fromField ?? 'whole output'
      console.log(
        `  ${step.hop}. ${step.from} -> ${step.to} [${step.edge.confidence}] ${left} -> ${mapping.toField}; ` +
          `required: ${step.coverage.status}`,
      )
    }
    process.exit(0)
  }
  if (why.reasonCodes.includes('no-path')) {
    console.log(
      `why ${from} -> ${to}: no path within 4 hops, even with every waiver (--loose --allow-destructive --allow-incomplete).`,
    )
    process.exit(1)
  }
  console.log(
    `why ${from} -> ${to}: blocked — ${why.reasonCodes.join(' + ')}; ` +
      `needs ${why.requiredGates.map((gate) => flagOf[gate]).join(' ')}.`,
  )
  for (const blocker of why.blockers) console.log(`  ${blocker.detail}`)
  process.exit(1)
}

if (command === 'doctor') {
  const installAt = argv.indexOf('--install')
  const installDir =
    installAt >= 0 && argv[installAt + 1] ? argv[installAt + 1] : (process.env.DSH_INSTALL_DIR ?? '')
  const ledgerVersion = ledger.harness?.version ?? null
  let installVersion = null
  let installError = null
  if (!installDir) {
    installError = 'no install directory: pass --install <dir> or set DSH_INSTALL_DIR'
  } else {
    const pkgFile = path.join(installDir, 'package.json')
    try {
      installVersion = JSON.parse(fs.readFileSync(pkgFile, 'utf8')).version ?? null
      if (!installVersion) installError = `no version field in ${pkgFile}`
    } catch (err) {
      installError = `cannot read ${pkgFile}: ${String(err?.message ?? err)}`
    }
  }
  const versionOk = !installError && ledgerVersion !== null && ledgerVersion === installVersion
  const snapshotStale = ledger.snapshot?.stale === true
  if (
    out({
      command: 'doctor',
      ok: versionOk,
      ledgerVersion,
      installVersion,
      installError,
      snapshotStale,
      snapshotVersion: ledger.snapshot?.harnessVersion ?? null,
      targetHarnessVersion: ledger.snapshot?.targetHarnessVersion ?? null,
    })
  ) {
    process.exit(installError ? 2 : versionOk ? 0 : 1)
  }
  if (installError) {
    console.error(`doctor: ${installError}`)
    process.exit(2)
  }
  console.log(`harness: ledger ${ledgerVersion} · install ${installVersion}`)
  if (!versionOk) {
    console.error(
      `doctor: harness version mismatch — the ledger was built against DSH ${ledgerVersion}, ` +
        `the install is ${installVersion}; re-run the scan.`,
    )
  }
  if (snapshotStale) {
    console.log(
      `warning: raw tool snapshot is ${ledger.snapshot?.harnessVersion} (target ${ledger.snapshot?.targetHarnessVersion}); ` +
        'the tool list may not match this install.',
    )
  }
  if (versionOk) console.log('doctor: ok')
  process.exit(versionOk ? 0 : 1)
}

if (command === 'plan') {
  const goal = args.slice(1).join(' ').trim()
  if (!goal) {
    console.error('usage: node tools/cap.mjs plan "<goal description>"')
    process.exit(2)
  }
  const search = graph()
  const plan = planGoal(search, goal)
  // A stable enum for "why nothing was offered"; the human sentence stays in
  // `reason`, which callers may show but must not parse.
  const reasonCode = plan.reason
    ? plan.starts.length || plan.ends.length
      ? 'no_safe_path'
      : 'no_candidates'
    : null
  if (
    out({
      command: 'plan',
      // The version tag is what lets a caller in another agent notice a shape
      // change instead of silently reading the wrong field. See docs/INTERFACE.md.
      contract: 'capmap-plan-json/1',
      goal: plan.goal,
      // A boolean is a promise a caller can branch on; the wording of `caveat`
      // is not.
      suggestion: true,
      reasonCode,
      tokens: plan.tokens,
      reason: plan.reason,
      waived: plan.waived ?? [],
      weak: plan.weak === true,
      starts: plan.starts.map((candidate) => ({ id: candidate.entry.id, score: candidate.score })),
      ends: plan.ends.map((candidate) => ({ id: candidate.entry.id, score: candidate.score })),
      paths: plan.paths.map((route) => ({
        from: route.from,
        to: route.to,
        hops: route.hops,
        weakestEdge: route.weakest,
        score: route.score,
        coverage: Number(route.coverage.toFixed(2)),
        quality: route.quality === 0 ? 'ok' : route.quality === 1 ? 'unnamed' : 'reversed',
        problem: route.problem,
        path: route.path.map((step) => ({ node: step.node, edge: step.edge, coverage: requiredCoverage(step.edge) })),
      })),
      caveat: 'a suggestion from keyword matching plus the graph, not a guarantee; nothing was run',
    })
  ) {
    process.exit(plan.paths.length ? 0 : 1)
  }

  console.log(`plan "${goal}"  (rule-based: keyword match + composition graph, no model)`)
  const list = (label, candidates) => {
    if (!candidates.length) return
    console.log('')
    console.log(`${label}:`)
    for (const candidate of candidates) console.log(`  ${String(candidate.score).padStart(2)}  ${candidate.entry.id}`)
  }
  list('start candidates', plan.starts)
  list('end candidates', plan.ends)

  if (plan.reason) {
    console.log('')
    console.log(plan.reason)
    if (plan.waived?.length) {
      console.log('')
      console.log('a route exists only with a waiver:')
      for (const route of plan.waived) {
        console.log(
          `  ${route.from} -> ${route.to}  (${route.hops} hop(s), ${Math.round(route.coverage * 100)}% of the goal); ` +
            'rerun chain with --allow-incomplete / --loose / --allow-destructive to inspect it',
        )
      }
    }
    process.exit(1)
  }

  if (plan.weak) {
    console.log('')
    console.log('warning: no route names both ends exactly; every suggestion below is a loose match.')
  }
  plan.paths.forEach((route, index) => {
    console.log('')
    console.log(
      `${index + 1}. ${route.from} -> ${route.to}  (${route.hops} hop(s); keyword coverage ${Math.round(route.coverage * 100)}%, weakest edge ${route.weakest}${route.problem ? `; ${route.problem}` : ''})`,
    )
    route.path.forEach((step, hop) => {
      const mapping = step.edge.mappings[0]
      const left = mapping.fromField ?? 'whole output'
      const coverage = requiredCoverage(step.edge)
      const required =
        coverage.status === 'unknown'
          ? 'required: unknown'
          : `required: filled=[${coverage.filled.join(', ')}] missing=[${coverage.missing.join(', ')}]`
      console.log(
        `     ${hop + 1}. ${step.node} -> ${step.edge.to} [${step.edge.confidence}] ` +
          `${left} (${mapping.fromTag}@${mapping.fromScope}) -> ${mapping.toField} (${mapping.toTag}@${mapping.toScope}); ${required}`,
      )
    })
  })
  if (plan.waived?.length) {
    console.log('')
    console.log('other pairs connect only with a waiver:')
    for (const route of plan.waived) {
      console.log(
        `  ${route.from} -> ${route.to}  (${route.hops} hop(s); keyword coverage ${Math.round(route.coverage * 100)}%, weakest edge ${route.weakest}${route.problem ? `; ${route.problem}` : ''})`,
      )
    }
  }
  console.log('')
  console.log('note: these are suggestions from keyword matching plus the graph, not guarantees.')
  console.log('      nothing was run; check every hop before acting, and prefer the shortest route.')
  process.exit(0)
}

console.error(`unknown command "${command}"; run without arguments for usage`)
process.exit(2)

