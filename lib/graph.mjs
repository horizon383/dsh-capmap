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

  return {
    ledger,
    edges,
    items,
    byId,
    resolveId,
    requiredCoverage,
    findPath,
    projections: edges.projections?.edges ?? [],
    bridges: edges.projections?.bridges ?? [],
  }
}
