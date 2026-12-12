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

/** Side effects that mean a tool changes something rather than gathering input. */
const WRITING_EFFECTS = new Set(['local-write', 'destructive', 'spend'])

/** Names whose first word is a producing action; opening or reading is not one. */
const PRODUCING_NAME = /^(write|save|create|update|delete|edit|send|post|append|merge|publish|upload|put|kill|cancel)\b/

/**
 * A pair is probably reversed when the sentence names the consumer first and the
 * producer second: "read the terminal output and save it" should not start at a
 * saving tool. The side-effect test keeps plain read -> read pairs out of it, and
 * the sentence order keeps "write a file and read it back" in the right direction.
 *
 * @param {any} start
 * @param {any} end
 * @param {string[]} tokens in first-appearance order
 */
export function isReversedPair(start, end, tokens) {
  const from = start?.sideEffects ?? 'unknown'
  const to = end?.sideEffects ?? 'unknown'
  const produces = WRITING_EFFECTS.has(from) || start?.irreversible === true
  if (!produces || to !== 'read') return false
  if (!PRODUCING_NAME.test(String(start?.name ?? '').toLowerCase())) return false
  const startIndex = tokenIndex(start, tokens)
  const endIndex = tokenIndex(end, tokens)
  if (startIndex < 0 || endIndex < 0) return false
  return startIndex > endIndex
}

/** Position of the goal word that names this capability, or -1. */
function tokenIndex(entry, tokens) {
  const name = String(entry?.name ?? '').toLowerCase()
  const parts = new Set(nameParts(entry))
  const hay = `${entry?.id ?? ''} ${entry?.name ?? ''}`.toLowerCase()
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (name === token || parts.has(token) || hay.includes(token)) return index
  }
  return -1
}

/** Words of a capability name: `read_own_chat` -> [read, own, chat]. */
function nameParts(entry) {
  return String(entry?.name ?? entry?.id ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

/**
 * How well a goal token names the endpoint:
 *   3 鈥?the tool's whole name equals the token (`read` for the tool `read`)
 *   2 鈥?one word of a compound name equals the token (`read` in `terminal_read`)
 *   1 鈥?the token only appears inside the id or name (`read` in `read_own_chat`)
 *   0 鈥?it appears only in the description or the source
 */
/** Verbs that steer a tool name; matching only one of them says little. */
const VERB_WORDS = new Set([
  'read', 'write', 'get', 'set', 'list', 'search', 'fetch', 'find', 'open', 'close', 'create',
  'update', 'delete', 'send', 'save', 'run', 'check', 'show', 'view', 'edit', 'kill', 'cancel',
  'move', 'copy', 'add', 'remove', 'start', 'stop', 'apply', 'submit', 'query', 'recall', 'forget',
  'present', 'render', 'attach', 'detach', 'approve', 'reply', 'draft', 'mail', 'walk', 'scan',
])

/**
 * How well a goal token names the endpoint:
 *   3 — the tool's whole name equals the token (`read` for the tool `read`)
 *   2 — the last word of a compound name equals the token (`read` in `terminal_read`)
 *   1 — the token appears elsewhere in the name or id
 *   0 — the token only matches a leading verb (`read_own_chat` for "read") or a
 *       description: a verb says what the tool does, not what it works on, which
 *       is how a chat reader ends up answering a question about terminal output
 */
export function nameMatch(entry, tokens) {
  const name = String(entry?.name ?? '').toLowerCase()
  const parts = nameParts(entry)
  const last = parts[parts.length - 1] ?? ''
  if (tokens.some((token) => name === token)) return 3
  if (tokens.some((token) => last === token)) return 2
  const matchedParts = parts.filter((part) => tokens.includes(part))
  const nonVerb = matchedParts.filter((part) => !VERB_WORDS.has(part))
  if (matchedParts.length && !nonVerb.length) return 0
  if (matchedParts.length) return 1
  return 0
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
    // An MCP tool with a probed outputSchema can start a route, exactly like a
    // local tool; one without it cannot, because nothing is known to flow out.
    filter: (entry) => (entry.kind === 'tool' || entry.kind === 'mcp') && Boolean(entry.outputSchema),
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
  let bestAnyCoverage = 0

  /** A route's quality, worst problem first, so the sort can put good ones first. */
  const classify = (start, end) => {
    if (isReversedPair(start, end, tokens)) return { quality: 3, problem: 'direction may be reversed (producing tool to read-only tool)' }
    const weakest = Math.min(nameMatch(start, tokens), nameMatch(end, tokens))
    if (weakest === 3) return { quality: 0, problem: null }
    if (weakest === 2) return { quality: 1, problem: null }
    if (weakest === 1) {
      return { quality: 2, problem: 'an endpoint matches a goal word only inside a longer name or a name verb' }
    }
    return { quality: 3, problem: 'an endpoint is not named by the goal at all' }
  }

  for (const start of result.starts) {
    for (const end of result.ends) {
      if (start.entry.id === end.entry.id) continue
      const { quality, problem } = classify(start.entry, end.entry)
      const path = graph.findPath(start.entry.id, end.entry.id)
      if (!path || !path.length) {
        // Keep track of pairs that would connect if a gate were widened, so the
        // caller learns why there is no safe answer instead of only "no".
        const widen = graph.findPath(start.entry.id, end.entry.id, { allowIncomplete: true, allowDestructive: true, loose: true })
        if (widen && widen.length) {
          const coverage = routeCoverage(start.entry, widen, end.entry, tokens, weights, graph.byId)
          bestAnyCoverage = Math.max(bestAnyCoverage, coverage)
          if (coverage >= minCoverage) {
            waived.push({
              from: start.entry.id,
              to: end.entry.id,
              coverage,
              hops: widen.length,
              quality,
              problem,
              weakest: weakestTier(widen),
            })
          }
        }
        continue
      }
      const coverage = routeCoverage(start.entry, path, end.entry, tokens, weights, graph.byId)
      bestAnyCoverage = Math.max(bestAnyCoverage, coverage)
      if (coverage < minCoverage) continue
      bestCoverage = Math.max(bestCoverage, coverage)
      const key = routeKey(path)
      if (seen.has(key)) continue
      seen.add(key)
      found.push({
        from: start.entry.id,
        to: end.entry.id,
        hops: path.length,
        weakest: weakestTier(path),
        score: start.score + end.score,
        coverage,
        quality,
        problem,
        path,
      })
    }
  }
  waived.sort((a, b) => a.quality - b.quality || b.coverage - a.coverage || a.hops - b.hops)
  result.waived = waived.slice(0, 3)
  result.bestCoverage = Number(bestAnyCoverage.toFixed(2))
  // Coverage (how much of the sentence the route explains) and edge confidence
  // (how well the hop is typed) are different questions and are sorted separately:
  // quality of the pair, then coverage, then the weakest edge, then score, then
  // the shortest route.
  found.sort(
    (a, b) =>
      a.quality - b.quality ||
      b.coverage - a.coverage ||
      tierRankOf(a.weakest) - tierRankOf(b.weakest) ||
      b.score - a.score ||
      a.hops - b.hops ||
      a.to.localeCompare(b.to),
  )
  result.paths = found.slice(0, limit)
  // Every route matched only loosely: say so once, rather than making the caller
  // read three identical warnings.
  result.weak = result.paths.length > 0 && result.paths.every((route) => route.quality > 1)
  if (!found.length) {
    result.reason = result.starts.length
      ? `candidate capabilities matched, but no safe path connects a pair that covers enough of the goal (best keyword coverage ${result.bestCoverage.toFixed(2)}); rephrase the goal or run chain with explicit tools`
      : 'no capability can start a path for these keywords (no matching tool with an output schema)'
  }
  return result
}

/** Weakest tier on a route, as the tier name the graph uses. */
function weakestTier(path) {
  const rank = Math.min(...path.map((step) => tierRank(step.edge)))
  return rank === 2 ? 'exact' : rank === 1 ? 'semantic' : 'type-only'
}

/** Sort helper: exact before semantic before type-only. */
function tierRankOf(tier) {
  return tier === 'exact' ? 0 : tier === 'semantic' ? 1 : 2
}
