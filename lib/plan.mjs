/**
 * Task-level retrieval without a model.
 *
 * `cap.mjs plan "<goal>"` turns a sentence into candidate start and end
 * capabilities by keyword overlap with ids, names, descriptions and package
 * names, then asks the composition graph for the shortest safe route between
 * them. It is deliberately dumb and deterministic: no model, no embeddings, and
 * every answer says it is a suggestion rather than a guarantee.
 *
 * Matching rules:
 *   - the goal is split on anything that is not a letter or a digit, and tokens
 *     shorter than two characters are dropped;
 *   - a token that appears in the id or name weighs more than one that only
 *     appears in the description, which weighs more than a package match;
 *   - a capability needs a minimum score to be a candidate at all, so a common
 *     word does not nominate everything;
 *   - starts must be able to produce a value (a tool with an exported output
 *     schema), ends must accept one (any capability with an input schema).
 */

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'then', 'to', 'into', 'from', 'with', 'of', 'for', 'on', 'in', 'by',
  'my', 'me', 'it', 'its', 'is', 'are', 'be', 'that', 'this', 'one', 'some', 'all', 'any', 'can', 'i',
  'please', 'using', 'use', 'get', 'make', 'do', 'so', 'as', 'at', 'if', 'we',
])

/** Split a goal into lowercase tokens of at least two characters. */
export function tokenize(goal) {
  return [...new Set(
    String(goal ?? '')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((token) => token.length >= 2 && !STOPWORDS.has(token)),
  )]
}

/**
 * Token rarity weights over the catalog: a token that appears in most
 * capabilities ("page" when the Notion server is mounted) says almost nothing,
 * while a rare one ("fetch", "grep") is close to a name match. This is what stops
 * a long description from outranking the obvious tool.
 *
 * @param {any[]} items
 * @param {string[]} tokens
 * @returns {Map<string, number>}
 */
export function tokenWeights(items, tokens) {
  const total = items.length || 1
  const weights = new Map()
  for (const token of tokens) {
    let documentFrequency = 0
    for (const entry of items) {
      const hay = `${entry.id ?? ''} ${entry.name ?? ''} ${entry.description ?? ''} ${entry.source?.package ?? ''}`.toLowerCase()
      if (hay.includes(token)) documentFrequency += 1
    }
    weights.set(token, documentFrequency === 0 ? 0 : 1 + Math.log(1 + total / documentFrequency))
  }
  return weights
}

/**
 * Weighted keyword score for one capability: a match in the id or name counts
 * three times a match in the description.
 * @param {any} entry
 * @param {string[]} tokens
 * @param {Map<string, number>} [weights]
 */
export function scoreEntry(entry, tokens, weights = null) {
  const id = `${entry.id ?? ''} ${entry.name ?? ''}`.toLowerCase()
  const description = String(entry.description ?? '').toLowerCase()
  const source = `${entry.source?.package ?? ''} ${entry.source?.origin ?? ''}`.toLowerCase()
  let score = 0
  for (const token of tokens) {
    const weight = weights?.get(token) ?? 1
    if (id.includes(token)) score += 3 * weight
    else if (description.includes(token)) score += 1 * weight
    else if (source.includes(token)) score += 0.5 * weight
  }
  return score
}

/**
 * @param {any[]} items
 * @param {string[]} tokens
 * @param {{minScore?: number, limit?: number, filter?: (entry: any) => boolean, weights?: Map<string, number>}} [options]
 */
export function rankCandidates(items, tokens, options = {}) {
  const { minScore = 2, limit = 6, filter = () => true, weights = null } = options
  return items
    .filter(filter)
    .map((entry) => ({ entry, score: Number(scoreEntry(entry, tokens, weights).toFixed(2)) }))
    .filter((candidate) => candidate.score >= minScore)
    // Equal score: the shorter name wins. `read` is a better first guess than
    // `read_own_chat`, and `terminal_read` better than `user_terminal_read`.
    .sort(
      (a, b) =>
        b.score - a.score ||
        String(a.entry.name ?? '').length - String(b.entry.name ?? '').length ||
        a.entry.id.localeCompare(b.entry.id),
    )
    .slice(0, limit)
}

/** A stable signature for a route, so the same path is never listed twice. */
function routeKey(path) {
  return path.map((step) => `${step.node}->${step.edge.to}/${step.edge.confidence}`).join('|')
}

/** Which goal tokens one capability matches, in the same order of preference as scoreEntry. */
function matchedTokens(entry, tokens) {
  const id = `${entry.id ?? ''} ${entry.name ?? ''}`.toLowerCase()
  const description = String(entry.description ?? '').toLowerCase()
  const source = `${entry.source?.package ?? ''} ${entry.source?.origin ?? ''}`.toLowerCase()
  const matched = new Set()
  for (const token of tokens) {
    if (id.includes(token) || description.includes(token) || source.includes(token)) matched.add(token)
  }
  return matched
}

/**
 * Share of the goal's weight that a whole route covers. A route is judged on all
 * of its tools, not just the endpoints: a 2-hop route through the tool the
 * sentence names is a better answer than a 1-hop route that ignores it.
 */
function routeCoverage(start, path, end, tokens, weights, byId) {
  const matched = new Set()
  for (const token of matchedTokens(start, tokens)) matched.add(token)
  for (const step of path) {
    const node = byId.get(step.edge.to)
    if (node) for (const token of matchedTokens(node, tokens)) matched.add(token)
  }
  for (const token of matchedTokens(end, tokens)) matched.add(token)
  let total = 0
  let covered = 0
  for (const token of tokens) {
    const weight = weights.get(token) ?? 1
    total += weight
    if (matched.has(token)) covered += weight
  }
  return total ? covered / total : 0
}

function tierRank(edge) {
  return edge.confidence === 'exact' ? 2 : edge.confidence === 'semantic' ? 1 : 0
}

/**
 * Plan a goal.
 *
 * @param {{items: any[], byId: Map<string, any>, findPath: Function}} graph
 * @param {string} goal
 * @param {{limit?: number, candidates?: number, minCoverage?: number}} [options]
 */
export function planGoal(graph, goal, options = {}) {
  const { limit = 3, candidates = 6, minCoverage = 0.5 } = options
  const tokens = tokenize(goal)
  const result = { goal: String(goal ?? ''), tokens, starts: [], ends: [], paths: [], reason: null }
  if (!tokens.length) {
    result.reason = 'the goal has no usable keywords'
    return result
  }

  const weights = tokenWeights(graph.items, tokens)
  result.starts = rankCandidates(graph.items, tokens, {
    limit: candidates,
    weights,
    filter: (entry) => entry.kind === 'tool' && Boolean(entry.outputSchema),
  })
  result.ends = rankCandidates(graph.items, tokens, {
    limit: candidates,
    weights,
    filter: (entry) => (entry.kind === 'tool' || entry.kind === 'mcp') && Boolean(entry.inputSchema),
  })

  if (!result.starts.length && !result.ends.length) {
    result.reason = 'no capability matches the goal keywords'
    return result
  }

  const found = []
  const seen = new Set()
  const waived = []
  let bestCoverage = 0
  for (const start of result.starts) {
    for (const end of result.ends) {
      if (start.entry.id === end.entry.id) continue
      const path = graph.findPath(start.entry.id, end.entry.id)
      if (!path || !path.length) {
        // Keep track of pairs that would connect if a gate were widened, so the
        // caller learns why there is no safe answer instead of only "no".
        const widen = graph.findPath(start.entry.id, end.entry.id, { allowIncomplete: true, allowDestructive: true, loose: true })
        if (widen && widen.length) {
          const coverage = routeCoverage(start.entry, widen, end.entry, tokens, weights, graph.byId)
          if (coverage >= minCoverage) waived.push({ from: start.entry.id, to: end.entry.id, coverage, hops: widen.length })
        }
        continue
      }
      const coverage = routeCoverage(start.entry, path, end.entry, tokens, weights, graph.byId)
      bestCoverage = Math.max(bestCoverage, coverage)
      if (coverage < minCoverage) continue
      const key = routeKey(path)
      if (seen.has(key)) continue
      seen.add(key)
      const hops = path.length
      const worstTier = Math.min(...path.map((step) => tierRank(step.edge)))
      found.push({
        from: start.entry.id,
        to: end.entry.id,
        hops,
        worstTier: worstTier === 2 ? 'exact' : worstTier === 1 ? 'semantic' : 'type-only',
        score: start.score + end.score,
        coverage,
        path,
      })
    }
  }
  waived.sort((a, b) => b.coverage - a.coverage || a.hops - b.hops)
  result.waived = waived.slice(0, 3)
  found.sort(
    (a, b) =>
      b.coverage - a.coverage ||
      b.score - a.score ||
      a.hops - b.hops ||
      (a.worstTier === b.worstTier ? 0 : a.worstTier === 'exact' ? -1 : 1) ||
      a.to.localeCompare(b.to),
  )
  result.paths = found.slice(0, limit)
  if (!found.length) {
    result.bestCoverage = Number(bestCoverage.toFixed(2))
    result.reason = result.starts.length
      ? `candidate capabilities matched, but no safe path connects a pair that covers enough of the goal (best keyword coverage ${result.bestCoverage.toFixed(2)}); rephrase the goal or run chain with explicit tools`
      : 'no capability can start a path for these keywords (no matching tool with an output schema)'
  }
  return result
}
