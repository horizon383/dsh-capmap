#!/usr/bin/env node
/**
 * Build the composition graph from schemas + controlled (tag, scope) labels.
 *
 * An edge means "a value produced by A can be passed to a field of B":
 *   exact      — same field name, JSON type, tag AND scope
 *   semantic   — different field name, same JSON type, tag and scope
 *   type-only  — only the JSON types line up: the name matches with a different
 *                tag/scope, or the tag matches across scopes. Kept for
 *                `--loose`, never used by `chain`.
 *
 * If either side's scope is `unknown`, no exact/semantic edge is created: the
 * pair is downgraded to `type-only` and the edge carries `scopeUnknown: true`.
 *
 * Shape/quantity tags (json, none, offset, cursor, count) never create a
 * semantic edge. Namespace tags (name, id) never create one either, and a
 * namespaced identifier only matches the same full field path (`job.id` is not
 * `id`).
 *
 * Usage:
 *   $env:ELECTRON_RUN_AS_NODE = '1'
 *   & $env:DSH_NODE_EXECUTABLE tools/edges.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import crypto from 'node:crypto'
import { deepLeaves, objectFields, topType } from '../lib/schema.mjs'
import { UNLABELED, labelOf, scopeForField, tagField } from '../lib/semantics.mjs'
import { bridgeDeclarations, loadManifest } from '../lib/manifest.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const LEDGER = path.join(ROOT, 'capabilities.json')
// `--out <path>` exists so tools/rebuild-check.mjs can regenerate the graph
// somewhere else and compare, instead of overwriting the file it checks.
const outArg = process.argv.indexOf('--out')
const OUT = outArg === -1 ? path.join(ROOT, 'edges.json') : path.resolve(process.argv[outArg + 1])
const FORMAT = 'dsh-composition-edges/4'
const MAX_EDGES_PER_PRODUCER = 400

const SHAPE_TAGS = new Set(['json', 'none', UNLABELED, 'offset', 'cursor', 'count'])
const NAMESPACE_TAGS = new Set(['name', 'id'])

const ledger = JSON.parse(fs.readFileSync(LEDGER, 'utf8'))
const entries = ledger.capabilities
// An MCP tool that declared an outputSchema is a producer like any other tool:
// the probe exists so its output can feed consumers, not only be recorded.
const producers = entries.filter((e) => (e.kind === 'tool' || e.kind === 'mcp') && e.outputSchema)
const consumers = entries.filter((e) => e.kind === 'tool' || e.kind === 'mcp')

const { manifest, errors: manifestErrors } = loadManifest(ROOT)
if (manifestErrors.length) {
  console.error(`capmap.manifest.json is invalid:\n  ${manifestErrors.join('\n  ')}`)
  process.exit(2)
}

// Declarations are applied by the scanner, not here. If the manifest is newer than
// the ledger, the graph is being built from the previous declarations.
const manifestFile = path.join(ROOT, 'capmap.manifest.json')
if (manifest && fs.statSync(manifestFile).mtimeMs > fs.statSync(LEDGER).mtimeMs) {
  console.error(
    'warning: capmap.manifest.json is newer than capabilities.json, so the declarations it holds are not\n' +
      '         in this graph yet. Run `npm run scan` (then `npm run counts`) before trusting edge counts.',
  )
}

/** Field names the capability declared for one side, as a Set. */
function declared(entry, side) {
  return new Set(entry?.semantics?.declared?.[side] ?? [])
}

/**
 * True when both mapped fields come from a declaration, which is the highest
 * available confidence and is recorded as `basis: "manifest"`.
 */
function manifestPair(producer, outputName, consumer, targetName) {
  return declared(producer, 'output').has(outputName) && declared(consumer, 'input').has(targetName)
}

function compatible(fromSignature, toSignature) {
  const from = topType(fromSignature)
  const to = topType(toSignature)
  return from !== 'unknown' && from === to
}

function producerValues(producer) {
  const labels = producer.semantics?.output ?? {}
  const baseScope = producer.semantics?.scope ?? 'unknown'
  const fields = objectFields(producer.outputSchema).map((field) => {
    const label = labelOf(labels, field.name)
    return {
      name: field.name,
      path: field.name,
      signature: field.signature,
      tag: label.tag,
      scope: label.scope,
      element: false,
    }
  })
  const leaves = deepLeaves(producer.outputSchema).map((leaf) => {
    const tag = tagField(leaf.name, leaf.schema, producer.description ?? '')
    return {
      name: leaf.name,
      path: leaf.path,
      signature: leaf.signature,
      tag,
      scope: scopeForField(tag, leaf.name, leaf.schema, baseScope),
      element: leaf.path.includes('[]'),
    }
  })
  const root = labelOf(labels, '$')
  return { fields, leaves, root }
}

const edges = []
const stats = { exact: 0, semantic: 0, 'type-only': 0 }
const byBasis = {}
let scopeUnknownEdges = 0

for (const producer of producers) {
  const { fields, leaves, root } = producerValues(producer)
  const produced = []

  for (const consumer of consumers) {
    if (consumer.id === producer.id) continue
    const consumerLabels = consumer.semantics?.input ?? {}
    const inputFields = objectFields(consumer.inputSchema).map((field) => {
      const label = labelOf(consumerLabels, field.name)
      return { ...field, tag: label.tag, scope: label.scope }
    })
    if (!inputFields.length) continue

    const mappings = []
    const usedTargets = new Set()
    const push = (mapping) => {
      mappings.push(mapping)
      usedTargets.add(mapping.toField)
    }

    // 1. exact: same field name + type + tag + scope.
    for (const out of [...fields, ...leaves]) {
      const target = inputFields.find((f) => f.name === out.name)
      if (!target || usedTargets.has(target.name)) continue
      if (!compatible(out.signature, target.signature)) continue
      if (out.tag !== target.tag || out.tag === UNLABELED) continue
      if (out.scope !== target.scope || out.scope === 'unknown') continue
      if (NAMESPACE_TAGS.has(out.tag) && out.path !== target.name) continue
      push({
        fromField: out.path,
        toField: target.name,
        fromType: out.signature,
        toType: target.signature,
        fromTag: out.tag,
        toTag: target.tag,
        fromScope: out.scope,
        toScope: target.scope,
        fromArrayElement: out.element,
        tier: 'exact',
        category: manifestPair(producer, out.name, consumer, target.name) ? 'manifest' : 'field+tag+scope',
      })
    }

    // 2. semantic: same meaningful tag + type + scope, different field name.
    for (const out of [...fields, ...leaves]) {
      if (SHAPE_TAGS.has(out.tag) || NAMESPACE_TAGS.has(out.tag) || out.scope === 'unknown') continue
      for (const target of inputFields) {
        if (usedTargets.has(target.name)) continue
        if (target.tag !== out.tag || target.scope !== out.scope) continue
        if (!compatible(out.signature, target.signature)) continue
        push({
          fromField: out.path,
          toField: target.name,
          fromType: out.signature,
          toType: target.signature,
          fromTag: out.tag,
          toTag: target.tag,
          fromScope: out.scope,
          toScope: target.scope,
          fromArrayElement: out.element,
          tier: 'semantic',
          category: manifestPair(producer, out.name, consumer, target.name) ? 'manifest' : 'tag+scope',
        })
      }
    }

    // 3. semantic: a whole scalar output into the field with the same tag and scope.
    if (root.tag && root.tag !== UNLABELED && !SHAPE_TAGS.has(root.tag) && !NAMESPACE_TAGS.has(root.tag) && root.scope !== 'unknown') {
      for (const target of inputFields) {
        if (usedTargets.has(target.name)) continue
        if (target.tag !== root.tag || target.scope !== root.scope) continue
        if (!compatible(producer.typeSignature?.output, target.signature)) continue
        push({
          fromField: null,
          toField: target.name,
          fromType: producer.typeSignature.output,
          toType: target.signature,
          fromTag: root.tag,
          toTag: target.tag,
          fromScope: root.scope,
          toScope: target.scope,
          fromArrayElement: false,
          tier: 'semantic',
          category: manifestPair(producer, '$', consumer, target.name) ? 'manifest' : 'root-tag',
        })
      }
    }

    // 4. type-only: same field name and type, but a different/missing tag or scope.
    for (const out of [...fields, ...leaves]) {
      const target = inputFields.find((f) => f.name === out.name)
      if (!target || usedTargets.has(target.name)) continue
      if (!compatible(out.signature, target.signature)) continue
      if (NAMESPACE_TAGS.has(out.tag) && NAMESPACE_TAGS.has(target.tag) && out.path !== target.name) continue
      push({
        fromField: out.path,
        toField: target.name,
        fromType: out.signature,
        toType: target.signature,
        fromTag: out.tag,
        toTag: target.tag,
        fromScope: out.scope,
        toScope: target.scope,
        fromArrayElement: out.element,
        tier: 'type-only',
        category: 'name-only',
      })
    }

    // 5. type-only: same tag and type but a different scope (different field names).
    for (const out of [...fields, ...leaves]) {
      if (out.tag === UNLABELED || SHAPE_TAGS.has(out.tag) || NAMESPACE_TAGS.has(out.tag)) continue
      for (const target of inputFields) {
        if (usedTargets.has(target.name)) continue
        if (target.tag !== out.tag) continue
        if (!compatible(out.signature, target.signature)) continue
        push({
          fromField: out.path,
          toField: target.name,
          fromType: out.signature,
          toType: target.signature,
          fromTag: out.tag,
          toTag: target.tag,
          fromScope: out.scope,
          toScope: target.scope,
          fromArrayElement: out.element,
          tier: 'type-only',
          category: 'scope-different',
        })
      }
    }

    // 6. type-only: a whole string into the consumer's only required string input.
    if (!mappings.length && topType(producer.typeSignature?.output) === 'string') {
      const requiredStrings = inputFields.filter((f) => f.required && f.signature === 'string')
      const stringInputs = inputFields.filter((f) => f.signature === 'string')
      if (requiredStrings.length === 1 && stringInputs.length <= 2) {
        const target = requiredStrings[0]
        push({
          fromField: null,
          toField: target.name,
          fromType: 'string',
          toType: target.signature,
          fromTag: root.tag ?? UNLABELED,
          toTag: target.tag,
          fromScope: root.scope ?? 'unknown',
          toScope: target.scope,
          fromArrayElement: false,
          tier: 'type-only',
          category: 'whole-string',
        })
      }
    }

    if (!mappings.length) continue
    const best = mappings.reduce((rank, m) => Math.max(rank, tierRank(m.tier)), 0)
    const chosen = mappings.filter((m) => tierRank(m.tier) === best).slice(0, 3)
    const all = mappings.filter((m) => tierRank(m.tier) === best)
    const scopeUnknown = all.some((m) => m.fromScope === 'unknown' || m.toScope === 'unknown')
    produced.push({
      from: producer.id,
      to: consumer.id,
      confidence: tierName(best),
      basis: chosen[0].category,
      scopeUnknown,
      provides: [...new Set(all.map((m) => m.toField))].sort(),
      mappings: chosen.map(({ tier: _tier, category: _category, ...m }) => m),
      why: describe(producer, consumer, chosen),
    })
  }

  produced.sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0))
  for (const edge of produced.slice(0, MAX_EDGES_PER_PRODUCER)) {
    edges.push(edge)
    stats[edge.confidence] += 1
    byBasis[edge.basis] = (byBasis[edge.basis] ?? 0) + 1
    if (edge.scopeUnknown) scopeUnknownEdges += 1
  }
}

function tierRank(tier) {
  return tier === 'exact' ? 3 : tier === 'semantic' ? 2 : 1
}
function tierName(rank) {
  return rank === 3 ? 'exact' : rank === 2 ? 'semantic' : 'type-only'
}
function describe(producer, consumer, mappings) {
  const first = mappings[0]
  const left = first.fromField ?? 'whole output'
  const label = `${first.fromTag}@${first.fromScope}`
  const reason =
    first.tier === 'exact'
      ? 'same field name, type, tag and scope'
      : first.tier === 'semantic'
        ? `same tag${first.fromScope === 'unknown' ? '' : ' and scope'} (${label})`
        : first.category === 'scope-different'
          ? `same tag (${first.fromTag}) but a different scope`
          : first.category === 'name-only'
            ? 'same field name and type, but the tag or scope differs'
            : 'whole string into the only required string input'
  return `${producer.name}.${left} (${label}) -> ${consumer.name}.${first.toField} by ${reason}`
}

edges.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0))

// ---------------------------------------------------------------------------
// Bridge projections: what a declared data bridge would connect, if it were a
// node. They are kept out of `edges` on purpose - a bridge is not a capability
// the ledger can call, so `chain` must not plan through it - but they are what
// makes the declared intent machine-readable.
// ---------------------------------------------------------------------------
const MAX_PROJECTIONS_PER_BRIDGE = 50
const bridgeDecls = bridgeDeclarations(manifest)
const projections = []
const bridgeSummary = []

for (const bridge of bridgeDecls) {
  const outgoing = []
  const seen = new Set()
  for (const consumer of consumers) {
    const inputFields = objectFields(consumer.inputSchema).map((field) => ({
      ...field,
      label: labelOf(consumer.semantics?.input, field.name),
    }))
    for (const [emitField, emitLabel] of Object.entries(bridge.emits)) {
      for (const target of inputFields) {
        if (target.label.tag !== emitLabel.tag || target.label.scope !== emitLabel.scope) continue
        if (emitLabel.type && topType(target.signature) !== emitLabel.type) continue
        const key = `${consumer.id}|${target.name}`
        if (seen.has(key)) continue
        seen.add(key)
        outgoing.push({
          from: bridge.id,
          to: consumer.id,
          confidence: emitField === target.name ? 'exact' : 'semantic',
          basis: 'manifest',
          mappings: [
            {
              fromField: emitField === '$' ? null : emitField,
              toField: target.name,
              fromType: emitLabel.type ?? 'unknown',
              toType: target.signature,
              fromTag: emitLabel.tag,
              toTag: target.label.tag,
              fromScope: emitLabel.scope,
              toScope: target.label.scope,
              fromArrayElement: false,
            },
          ],
          why: `${bridge.name} declares ${emitLabel.tag}@${emitLabel.scope} -> ${consumer.name}.${target.name} (${target.label.tag}@${target.label.scope})`,
        })
      }
    }
  }
  outgoing.sort((a, b) => (a.confidence === b.confidence ? a.to.localeCompare(b.to) : a.confidence === 'exact' ? -1 : 1))
  const kept = outgoing.slice(0, MAX_PROJECTIONS_PER_BRIDGE)
  projections.push(...kept)
  bridgeSummary.push({
    id: bridge.id,
    name: bridge.name,
    consumes: bridge.consumes,
    emits: bridge.emits,
    outEdges: outgoing.length,
    kept: kept.length,
  })
}

const sha = crypto.createHash('sha256').update(fs.readFileSync(LEDGER, 'utf8')).digest('hex')
// The graph also depends on the manifest: a declaration changes tags/scopes
// without touching the ledger, so the manifest gets its own byte binding.
const manifestBytes = fs.existsSync(manifestFile) ? fs.readFileSync(manifestFile) : null
const manifestSha = manifestBytes ? crypto.createHash('sha256').update(manifestBytes).digest('hex') : null
const projectionTiers = { exact: 0, semantic: 0 }
for (const projection of projections) projectionTiers[projection.confidence] += 1
const doc = {
  format: FORMAT,
  generatedBy: 'tools/edges.mjs',
  from: {
    ledger: 'capabilities.json',
    sha256: sha,
    manifest: { file: 'capmap.manifest.json', sha256: manifestSha },
  },
  stats: {
    edges: edges.length,
    byConfidence: stats,
    byBasis,
    scopeUnknown: scopeUnknownEdges,
    producers: producers.length,
    consumers: consumers.length,
    projections: {
      bridges: bridgeSummary.length,
      edges: projections.length,
      byConfidence: projectionTiers,
    },
  },
  notes: [
    'Edges are built only from schemas and controlled (tag, scope) labels; a missing schema never produces an edge.',
    'exact = same field name + JSON type + tag + scope; name/id also require the same full field path.',
    'semantic = different field name + same JSON type + tag + scope; json/none/offset/cursor/count/name/id never qualify.',
    'type-only = only the types line up; a scope of unknown always downgrades the edge here and sets scopeUnknown:true.',
    'provides lists every target field this edge can fill, used by the required-field check.',
    'basis "manifest" means both mapped fields come from capmap.manifest.json, which outranks the inference.',
  ],
  projections: {
    note: 'A declared data bridge is not a callable capability, so it stays out of `edges` and `chain`. These are the edges it would add: bridge output label -> consumer input field with the same tag and scope.',
    bridges: bridgeSummary,
    edges: projections,
  },
  edges,
}
fs.writeFileSync(OUT, JSON.stringify(doc, null, 2) + '\n')

console.log(
  `edges: ${edges.length} (exact ${stats.exact}, semantic ${stats.semantic}, type-only ${stats['type-only']}, scopeUnknown ${scopeUnknownEdges})`,
)
console.log(`producers ${producers.length} tools with output schema`)
