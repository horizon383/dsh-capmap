#!/usr/bin/env node
/**
 * Find the gaps a data bridge could close.
 *
 * Candidate pairs are producer output values vs **required** consumer inputs.
 * Pairs already connected by an exact/semantic edge are skipped. Every other
 * pair is classified by the mismatch a bridge would have to fix:
 *
 *   join-lines        array<object> -> string        (read.lines -> content)
 *   join-string-array string[]      -> string
 *   serialize-json    object        -> string
 *   parse-json        string        -> object
 *   text-normalize    text <-> content <-> code     (same scope)
 *   path-scope-map    local-file -> repo-file, local-dir -> repo-dir
 *   path-shape        path <-> dir
 *   whole-string      an existing whole-string type-only edge
 *
 * Counts are distinct (producer, consumer) tool pairs, not field pairs, so a
 * bridge that unlocks 30 pairs is worth more than one that unlocks 3.
 *
 * Usage: node bridges/gap-analysis.mjs [--json]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deepLeaves, objectFields, topType } from '../lib/schema.mjs'
import { labelOf, scopeForField, tagField } from '../lib/semantics.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, 'capabilities.json'), 'utf8'))
const graph = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))

const produced = ledger.capabilities.filter((e) => e.kind === 'tool' && e.outputSchema)
const consumed = ledger.capabilities.filter((e) => (e.kind === 'tool' || e.kind === 'mcp') && e.inputSchema)
const cleanPairs = new Set(graph.edges.filter((e) => e.confidence !== 'type-only').map((e) => `${e.from}->${e.to}`))

const TEXTY = new Set(['text', 'content', 'code'])
const PATHY = new Set(['path', 'dir'])
const bridges = new Map()

function record(id, kind, signature, pair, example) {
  let bridge = bridges.get(id)
  if (!bridge) {
    bridge = { bridge: id, kind, signature, pairs: new Set(), fieldPairs: 0, examples: [] }
    bridges.set(id, bridge)
  }
  bridge.pairs.add(pair)
  bridge.fieldPairs += 1
  if (bridge.examples.length < 3) bridge.examples.push(example)
}

function compatible(a, b) {
  const from = topType(a)
  const to = topType(b)
  return from !== 'unknown' && from === to
}

/**
 * Bridge ids are displayed with their scope pair (`path-scope-map:local-file->repo-file`),
 * but coverage is aggregated per bridge family. The prefix is display-only;
 * grouping uses this canonical id.
 * @param {string} bridgeId
 */
export function bridgeFamily(bridgeId) {
  const separator = bridgeId.indexOf(':')
  return separator === -1 ? bridgeId : bridgeId.slice(0, separator)
}

function requiredFields(consumer) {
  const required = new Set(consumer.inputSchema?.required ?? [])
  const labels = consumer.semantics?.input ?? {}
  return objectFields(consumer.inputSchema)
    .filter((field) => required.has(field.name))
    .map((field) => ({ ...field, ...labelOf(labels, field.name) }))
}

const IMPLEMENTED = new Set(['join-lines', 'path-scope-map', 'text-to-file-content'])
const completablePairs = new Set()

/** Fields already supplied by a clean (exact/semantic) edge, per tool pair. */
const providedByClean = new Map()
for (const edge of graph.edges) {
  if (edge.confidence === 'type-only') continue
  const key = `${edge.from}->${edge.to}`
  if (!providedByClean.has(key)) providedByClean.set(key, new Set())
  for (const field of edge.provides ?? []) providedByClean.get(key).add(field)
}

const BRIDGE_META = {
  'join-lines': ['data', 'array<{number,text}> -> string'],
  'join-string-array': ['data', 'string[] -> string'],
  'serialize-json': ['data', 'object -> string'],
  'parse-json': ['data', 'string -> object'],
  'text-to-file-content': ['data', 'text|content|code -> content|text|code'],
}
function bridgeMeta(id) {
  if (BRIDGE_META[id]) return BRIDGE_META[id]
  if (id.startsWith('path-scope-map')) return ['data', `path: ${id.slice('path-scope-map:'.length)}`]
  if (id.startsWith('path-shape')) return ['data', `path shape: ${id.slice('path-shape:'.length)}`]
  if (id.startsWith('scope-adapter')) return ['policy', `text scope adapter: ${id.slice('scope-adapter:'.length)}`]
  return ['data', id]
}

/**
 * Which bridge (if any) turns this producer value into the consumer field.
 * Only shape/tag/scope mismatches are considered; identical labels would
 * already be an edge.
 */
function classifyValue(value, input) {
  const sig = value.signature ?? ''
  const base = (scope) => String(scope ?? 'unknown').split('-')[0]
  const sameBase = base(value.scope) === base(input.scope) && base(value.scope) !== 'unknown'
  const sameScope = value.scope === input.scope && value.scope !== 'unknown'

  if (topType(sig) === 'array' && topType(input.signature) === 'string') {
    if (!sameBase || !TEXTY.has(input.tag)) return null
    const looksLikeLines = sig.includes('object{') && sig.includes('text:string') && sig.includes('number:number')
    return looksLikeLines ? 'join-lines' : 'join-string-array'
  }
  if (topType(sig) === 'object' && topType(input.signature) === 'string' && sameBase && TEXTY.has(input.tag)) {
    return 'serialize-json'
  }
  if (topType(sig) === 'string' && topType(input.signature) === 'object' && sameBase) return 'parse-json'
  if (topType(sig) !== 'string' || topType(input.signature) !== 'string') return null

  if (!sameBase) {
    if (value.tag === input.tag && PATHY.has(value.tag) && value.scope !== input.scope) {
      return `path-scope-map:${value.scope}->${input.scope}`
    }
    if (value.tag === input.tag && TEXTY.has(value.tag)) return `scope-adapter:${value.tag}:${value.scope}->${input.scope}`
    return null
  }
  if (TEXTY.has(value.tag) && TEXTY.has(input.tag) && value.tag !== input.tag) return 'text-to-file-content'
  if (sameScope && PATHY.has(value.tag) && PATHY.has(input.tag) && value.tag !== input.tag) {
    return `path-shape:${value.tag}->${input.tag}`
  }
  return null
}

for (const producer of produced) {
  const baseScope = producer.semantics?.scope ?? 'unknown'
  const labels = producer.semantics?.output ?? {}
  const values = []
  for (const field of objectFields(producer.outputSchema)) {
    values.push({ path: field.name, signature: field.signature, ...labelOf(labels, field.name) })
  }
  for (const leaf of deepLeaves(producer.outputSchema)) {
    const tag = tagField(leaf.name, leaf.schema, producer.description ?? '')
    values.push({
      path: leaf.path,
      signature: leaf.signature,
      tag,
      scope: scopeForField(tag, leaf.name, leaf.schema, baseScope),
    })
  }
  const root = labelOf(labels, '$')
  if (root.tag !== 'unlabeled') values.push({ path: '$', signature: producer.typeSignature?.output, ...root, root: true })

  for (const consumer of consumed) {
    if (consumer.id === producer.id) continue
    const pairKey = `${producer.id}->${consumer.id}`
    const required = requiredFields(consumer)
    if (!required.length) continue
    const provided = providedByClean.get(pairKey) ?? new Set()
    const missing = required.filter((field) => !provided.has(field.name))
    if (!missing.length) continue

    const coveredByImplemented = new Set()
    for (const input of missing) {
      const example = { from: producer.id, to: consumer.id, fromField: null, toField: input.name, fromTag: null, toTag: input.tag, fromScope: null, toScope: input.scope }
      const seen = new Set()
      for (const value of values) {
        if (value.root) continue
        const bridgeId = classifyValue(value, input)
        if (!bridgeId || seen.has(bridgeId)) continue
        seen.add(bridgeId)
        const [kind, signature] = bridgeMeta(bridgeId)
        record(bridgeId, kind, signature, pairKey, { ...example, fromField: value.path, fromTag: value.tag, fromScope: value.scope })
        if (IMPLEMENTED.has(bridgeFamily(bridgeId))) coveredByImplemented.add(input.name)
      }
    }
    if (missing.every((field) => coveredByImplemented.has(field.name))) completablePairs.add(pairKey)
  }
}

// Whole-string type-only edges, grouped by what the target wants.
for (const edge of graph.edges) {
  if (edge.confidence !== 'type-only' || edge.basis !== 'whole-string') continue
  const mapping = edge.mappings[0]
  const textual = (mapping.toTag === 'content' || mapping.toTag === 'code') && (mapping.fromTag === 'text' || mapping.fromTag === 'content')
  const id = textual ? 'text-to-file-content' : `whole-string:${mapping.fromTag}->${mapping.toTag}`
  record(id, 'data', textual ? `${mapping.fromTag} -> ${mapping.toTag}` : `whole string -> ${mapping.toTag}`, `${edge.from}->${edge.to}`, {
    from: edge.from,
    to: edge.to,
    fromField: null,
    toField: mapping.toField,
    fromTag: mapping.fromTag,
    toTag: mapping.toTag,
    fromScope: mapping.fromScope,
    toScope: mapping.toScope,
  })
}

// How many *existing* type-only edges would each bridge make clean?
const list = [...bridges.values()]
  .map((b) => ({ ...b, edges: b.pairs.size, pairs: undefined }))
  .sort((a, b) => b.edges - a.edges || b.fieldPairs - a.fieldPairs)
const out = {
  source: { ledger: 'capabilities.json', edges: 'edges.json' },
  cleanEdges: graph.stats.byConfidence.exact + graph.stats.byConfidence.semantic,
  typeOnlyEdges: graph.stats.byConfidence['type-only'],
  candidateBridges: list.length,
  bridges: list,
}
const edgeCoverage = new Map()
const coveredEdgeKeys = new Set()
const implementedEdgeKeys = new Set()
for (const edge of graph.edges) {
  if (edge.confidence !== 'type-only') continue
  const m = edge.mappings[0]
  let bridgeId = null
  const sameKnownScope = m.fromScope === m.toScope && m.fromScope !== 'unknown'
  if (edge.basis === 'whole-string') {
    const textualTarget = m.toTag === 'content' || m.toTag === 'code'
    const textualSource = m.fromTag === 'text' || m.fromTag === 'content'
    bridgeId = textualSource && textualTarget && sameKnownScope
      ? 'text-to-file-content'
      : `whole-string:${m.fromTag}->${m.toTag}`
  } else if (m.fromTag === m.toTag && PATHY.has(m.fromTag) && m.fromScope !== m.toScope) {
    const crosses = (s) => s === 'local-file' || s === 'local-dir'
    const repo = (s) => s === 'repo-file' || s === 'repo-dir'
    bridgeId = (crosses(m.fromScope) && repo(m.toScope)) || (repo(m.fromScope) && crosses(m.toScope))
      ? 'path-scope-map'
      : `path-scope:${m.fromScope}->${m.toScope}`
  } else if (TEXTY.has(m.fromTag) && TEXTY.has(m.toTag) && m.fromTag !== m.toTag && sameKnownScope) {
    bridgeId = 'text-to-file-content'
  }
  if (!bridgeId) continue
  const family = bridgeFamily(bridgeId)
  edgeCoverage.set(family, (edgeCoverage.get(family) ?? 0) + 1)
  coveredEdgeKeys.add(`${edge.from}->${edge.to}`)
  if (IMPLEMENTED.has(family)) implementedEdgeKeys.add(`${edge.from}->${edge.to}`)
}

const newPairsByBridge = new Map()
for (const candidate of list) {
  const family = bridgeFamily(candidate.bridge)
  newPairsByBridge.set(family, (newPairsByBridge.get(family) ?? 0) + candidate.edges)
}
const projections = [...new Set([...IMPLEMENTED, ...edgeCoverage.keys()])]
  .map((id) => ({
    bridge: id,
    implemented: IMPLEMENTED.has(id),
    existingTypeOnlyCleaned: edgeCoverage.get(id) ?? 0,
    newPairsUnlocked: newPairsByBridge.get(id) ?? 0,
  }))
  .sort((a, b) => b.existingTypeOnlyCleaned + b.newPairsUnlocked - (a.existingTypeOnlyCleaned + a.newPairsUnlocked))

const implemented = projections.filter((p) => p.implemented)
const cleanPairSet = new Set(graph.edges.filter((e) => e.confidence !== 'type-only').map((e) => `${e.from}->${e.to}`))
const cleanedPairSet = implementedEdgeKeys
const projectedSet = new Set([...cleanPairSet, ...cleanedPairSet, ...completablePairs])
const projected = projectedSet.size

const out2 = {
  ...out,
  candidates: list,
  edgeCoverage: Object.fromEntries([...edgeCoverage].sort()),
  projections,
  completablePairs: completablePairs.size,
  completable: [...completablePairs].sort(),
  cleanedTypeOnlyEdges: cleanedPairSet.size,
  projectedClean: projected,
}

// Which bridge is worth writing next: rank families by how many edges it would
// rescue (existing type-only edges made clean + new required-field pairs).
const familyInfo = new Map()
for (const candidate of list) {
  const family = bridgeFamily(candidate.bridge)
  if (!familyInfo.has(family)) {
    familyInfo.set(family, {
      kind: candidate.kind,
      signature: candidate.signature,
      examples: candidate.examples.slice(0, 2),
      fieldPairs: 0,
    })
  }
  familyInfo.get(family).fieldPairs += candidate.fieldPairs
}
const suggestionFamilies = [...new Set([...familyInfo.keys(), ...edgeCoverage.keys()])]
const suggestions = suggestionFamilies
  .map((family) => {
    const info = familyInfo.get(family)
    const existing = edgeCoverage.get(family) ?? 0
    const fresh = newPairsByBridge.get(family) ?? 0
    return {
      bridge: family,
      implemented: IMPLEMENTED.has(family),
      kind: info?.kind ?? (family.startsWith('scope-adapter') ? 'policy' : 'data'),
      signature: info?.signature ?? family,
      wouldCleanExistingTypeOnlyEdges: existing,
      wouldUnlockNewPairs: fresh,
      edgesRescued: existing + fresh,
      ...(info?.examples?.length ? { examples: info.examples } : {}),
    }
  })
  .sort(
    (a, b) =>
      b.edgesRescued - a.edgesRescued ||
      b.wouldCleanExistingTypeOnlyEdges - a.wouldCleanExistingTypeOnlyEdges ||
      a.bridge.localeCompare(b.bridge),
  )
out2.suggestions = suggestions

if (process.argv.includes('--json')) console.log(JSON.stringify(out2, null, 2))
else {
  console.log(`clean edges ${out.cleanEdges} (exact+semantic), type-only ${out.typeOnlyEdges}`)
  console.log('candidate bridges (distinct tool pairs each would connect):')
  for (const bridge of list.slice(0, 20)) {
    console.log(`  ${String(bridge.edges).padStart(4)}  ${bridge.kind.padEnd(6)} ${bridge.bridge.padEnd(46)} ${bridge.signature}`)
  }
  console.log('')
  console.log('implemented bridges:')
  for (const p of implemented) {
    console.log(`  ${p.bridge}: cleans ${p.existingTypeOnlyCleaned} existing type-only edge(s), involved in ${p.newPairsUnlocked} required-field gap pair(s)`)
  }
  console.log(`  ${cleanedPairSet.size} type-only edges become clean; ${completablePairs.size} pairs become fully composable`)
  console.log(`  clean connections ${out.cleanEdges} -> ${projected}`)
  if (process.argv.includes('--suggest')) {
    console.log('')
    console.log('suggestions (ranked by edges rescued: existing type-only cleaned + new pairs unlocked):')
    for (const [index, s] of suggestions.slice(0, 20).entries()) {
      console.log(
        `  ${String(index + 1).padStart(2)}. ${String(s.edgesRescued).padStart(3)} edges  ` +
          `${s.bridge.padEnd(42)} ${s.implemented ? 'implemented' : 'missing    '}  ` +
          `(cleans ${s.wouldCleanExistingTypeOnlyEdges}, unlocks ${s.wouldUnlockNewPairs})`,
      )
    }
  }
}
if (!process.argv.includes('--stdout')) fs.writeFileSync(path.join(ROOT, 'bridges', 'gaps.json'), JSON.stringify(out2, null, 2) + '\n')
