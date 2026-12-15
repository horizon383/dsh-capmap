/**
 * The composition graph: ledger + edges, path search, and the required-field
 * check. Shared by `tools/cap.mjs`, `tools/cap.mjs plan` and the evaluation
 * smoke so that "reachable" means exactly one thing.
 */
import fs from 'node:fs'
import path from 'node:path'

export const MAX_HOPS = 4

/**
 * @param {{root: string}} options
 */
export function loadGraph({ root }) {
  const ledger = JSON.parse(fs.readFileSync(path.join(root, 'capabilities.json'), 'utf8'))
  const edges = JSON.parse(fs.readFileSync(path.join(root, 'edges.json'), 'utf8'))
  return createGraph({ ledger, edges })
}

/**
 * @param {{ledger: any, edges: any}} input
 */
export function createGraph({ ledger, edges }) {
  const items = ledger.capabilities
  const byId = new Map(items.map((entry) => [entry.id, entry]))
  const coverageCache = new Map()

  /** Accept `tool:read`, `read`, or `mcp:github.list_issues`. */
  function resolveId(input) {
    const text = String(input ?? '')
    if (byId.has(text)) return text
    if (byId.has(`tool:${text}`)) return `tool:${text}`
    if (byId.has(`mcp:${text}`)) return `mcp:${text}`
    return null
  }

  /**
   * Can the target tool run when this edge fills its fields?
   * A required field counts as filled when the edge provides it, or when the
   * schema declares a default, a const, or a single-value enum.
   */
  function requiredCoverage(edge) {
    if (coverageCache.has(edge)) return coverageCache.get(edge)
    const target = byId.get(edge.to)
    const schema = target?.inputSchema
    let result
    if (!schema || typeof schema !== 'object') {
      result = { status: 'unknown', filled: [], defaults: [], missing: [], note: 'no input schema' }
    } else {
      const properties = schema.properties ?? {}
      const required = Array.isArray(schema.required) ? schema.required : []
      const provided = new Set(edge.provides ?? (edge.mappings ?? []).map((m) => m.toField))
      const filled = []
      const defaults = []
      const missing = []
      for (const name of required) {
        if (provided.has(name)) {
          filled.push(name)
          continue
        }
        const property = properties[name] ?? {}
        if ('default' in property || 'const' in property || (Array.isArray(property.enum) && property.enum.length === 1)) {
          defaults.push(name)
          continue
        }
        missing.push(name)
      }
      result = { status: missing.length ? 'incomplete' : 'complete', filled, defaults, missing }
    }
    coverageCache.set(edge, result)
    return result
  }

  /**
   * Breadth-first search over the directed graph, at most MAX_HOPS, never
   * repeating a node. Safe mode prunes every destructive or irreversible target
   * and refuses type-only edges.
   *
   * @param {string} from
   * @param {string} to
   * @param {{loose?: boolean, allowDestructive?: boolean, allowIncomplete?: boolean}} [options]
   * @returns {Array<{node: string, edge: any}>|null}
   */
  function findPath(from, to, options = {}) {
    const { loose = false, allowDestructive = false, allowIncomplete = false } = options
    if (from === to) return []
    const usable = edges.edges.filter((edge) => loose || edge.confidence !== 'type-only')
    const outgoing = new Map()
    for (const edge of usable) {
      if (!outgoing.has(edge.from)) outgoing.set(edge.from, [])
      outgoing.get(edge.from).push(edge)
    }
    const rank = (edge) => (edge.confidence === 'exact' ? 2 : edge.confidence === 'semantic' ? 1 : 0)
    for (const list of outgoing.values()) {
      list.sort((a, b) => rank(b) - rank(a) || a.to.localeCompare(b.to))
    }

    const visited = new Set([from])
    let frontier = [{ node: from, path: [] }]
    for (let hop = 0; hop < MAX_HOPS && frontier.length; hop++) {
      const next = []
      for (const current of frontier) {
        for (const edge of outgoing.get(current.node) ?? []) {
          if (visited.has(edge.to)) continue
          const target = byId.get(edge.to)
          if (!allowDestructive && (target?.sideEffects === 'destructive' || target?.irreversible === true)) continue
          if (!allowIncomplete && requiredCoverage(edge).status === 'incomplete') continue
          const stepPath = [...current.path, { node: current.node, edge }]
          if (edge.to === to) return stepPath
          visited.add(edge.to)
          next.push({ node: edge.to, path: stepPath })
        }
      }
      frontier = next
    }
    return null
  }

  /**
   * Why does this pair connect, or where exactly is it blocked?
   *
   * Stable reason codes:
   *   reachable        a safe path exists
   *   type-only-edge   a hop is a type-only edge (types match, tags or scopes do not)
   *   destructive-target  a hop enters a destructive or irreversible tool
   *   required-fields  a hop leaves required fields unfilled
   *   no-path          no path within MAX_HOPS even with every waiver
   *   unknown-endpoint an endpoint is not in the ledger
   *
   * When a path exists only with waivers, the smallest waiver set is found
   * first, and each blocker names the hop it occurs on.
   *
   * @param {string} from
   * @param {string} to
   */
  function whyPath(from, to) {
    const gone = (code) => ({
      reachable: false,
      reasonCodes: [code],
      requiredGates: [],
      blockers: [],
      path: [],
    })
    if (!byId.has(from)) return gone('unknown-start')
    if (!byId.has(to)) return gone('unknown-end')

    const describe = (path) =>
      path.map((step, index) => {
        const edge = step.edge
        const target = byId.get(edge.to)
        const coverage = requiredCoverage(edge)
        return {
          hop: index + 1,
          from: step.node,
          to: edge.to,
          edge: {
            from: edge.from,
            to: edge.to,
            confidence: edge.confidence,
            basis: edge.basis,
            mappings: edge.mappings,
            provides: edge.provides,
          },
          coverage,
          sideEffects: target?.sideEffects ?? 'unknown',
          irreversible: target?.irreversible === true,
        }
      })

    const safe = findPath(from, to, {})
    if (safe) {
      return {
        reachable: true,
        reasonCodes: [],
        requiredGates: [],
        blockers: [],
        path: describe(safe),
      }
    }

    const GATES = [
      { key: 'loose', code: 'type-only-edge' },
      { key: 'allowDestructive', code: 'destructive-target' },
      { key: 'allowIncomplete', code: 'required-fields' },
    ]
    const subsets = []
    for (let mask = 1; mask < 8; mask++) {
      subsets.push(GATES.filter((_, index) => mask & (1 << index)))
    }
    subsets.sort((a, b) => a.length - b.length || a.map((g) => g.key).join(',').localeCompare(b.map((g) => g.key).join(',')))

    let chosen = null
    for (const subset of subsets) {
      const options = {}
      for (const gate of subset) options[gate.key] = true
      const path = findPath(from, to, options)
      if (path) {
        chosen = { subset, path }
        break
      }
    }

    if (!chosen) {
      return {
        reachable: false,
        reasonCodes: ['no-path'],
        requiredGates: [],
        blockers: [],
        path: [],
      }
    }

    const blockers = []
    for (const step of describe(chosen.path)) {
      const edge = step.edge
      if (edge.confidence === 'type-only') {
        blockers.push({
          code: 'type-only-edge',
          hop: step.hop,
          detail: `hop ${step.hop}: ${edge.from} -> ${edge.to} is type-only (types line up, tag or scope differs)`,
        })
      }
      if (step.sideEffects === 'destructive' || step.irreversible) {
        blockers.push({
          code: 'destructive-target',
          hop: step.hop,
          detail: `hop ${step.hop}: target ${edge.to} is ${
            step.sideEffects === 'destructive' ? 'destructive' : 'irreversible'
          }`,
        })
      }
      if (step.coverage.status === 'incomplete') {
        blockers.push({
          code: 'required-fields',
          hop: step.hop,
          detail: `hop ${step.hop}: target ${edge.to} is missing required fields [${step.coverage.missing.join(', ')}]`,
        })
      }
    }
    const reasonCodes = []
    for (const blocker of blockers) if (!reasonCodes.includes(blocker.code)) reasonCodes.push(blocker.code)
    if (!reasonCodes.length) reasonCodes.push('blocked')

    return {
      reachable: false,
      reasonCodes,
      requiredGates: chosen.subset.map((gate) => gate.key),
      blockers,
      path: describe(chosen.path),
    }
  }

  return {
    ledger,
    edges,
    items,
    byId,
    resolveId,
    requiredCoverage,
    findPath,
    whyPath,
    projections: edges.projections?.edges ?? [],
    bridges: edges.projections?.bridges ?? [],
  }
}
