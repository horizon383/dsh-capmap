/**
 * Merge a recorded MCP `tools/list` response into the capability ledger.
 *
 * The scanner never talks to the network. `tools/mcp-tools-list.mjs` performs
 * one read-only JSON-RPC `tools/list` per configured server and records the
 * result in `raw/mcp-output-schemas.json`; this module turns that record into
 * the ledger's `outputSchema` / `outputSchemaSource` / `outputSchemaReason`
 * fields.
 *
 * Every outcome is one of a fixed set of statuses, so "the server declared no
 * output schema" can never be confused with "we could not reach the server":
 *
 *   ok            tools/list answered; per-tool outputSchema is present or null
 *   declared-none tools/list answered but no tool declares outputSchema
 *   no-config     no probe configuration for this server (raw/mcp-servers.json)
 *   auth-required HTTP 401/403: the connector's credential is not available here
  missing-env   a header references an environment variable that is not set
                (a local configuration gap, not an authentication failure)
 *   http-error    the endpoint answered with another status code
 *   connect-failed DNS/TCP/TLS failure
 *   timeout       the request did not finish in the probe's deadline
 *   protocol-error the endpoint answered but not with valid JSON-RPC
 *   unsupported   the server rejects tools/list (protocol floor)
 */

export const MCP_SNAPSHOT_FORMAT = 'dsh-mcp-output-schemas/1'

/** Reasons used when no snapshot entry exists at all. */
export const MCP_REASONS = {
  'no-config': 'MCP output schema unknown: no tools/list probe configuration for this server (see docs/MCP-OUTPUT.md)',
  'auth-required':
    'MCP output schema unknown: the server rejected an unauthenticated tools/list with an auth error; the connector credential stays inside DS Bot',
  'missing-env':
    'MCP output schema unknown: a header references an environment variable that is not set, so the probe never sent a request',
  'connect-failed': 'MCP output schema unknown: the endpoint could not be reached from the scan machine',
  timeout: 'MCP output schema unknown: the tools/list request timed out',
  'http-error': 'MCP output schema unknown: the endpoint answered with an HTTP error',
  'protocol-error': 'MCP output schema unknown: the endpoint did not answer with a valid JSON-RPC tools/list result',
  unsupported: 'MCP output schema unknown: the server rejects tools/list (protocol too old)',
  'declared-none': 'MCP output schema absent: the server answered tools/list but no tool declares an outputSchema',
  ok: 'MCP output schema absent: the tool is not in the recorded tools/list response (stale snapshot)',
}

/**
 * Split a ledger id into its MCP server and tool name.
 * @param {string} id e.g. `mcp:github.list_issues`
 * @returns {{server: string, tool: string|null}}
 */
export function splitMcpId(id) {
  const rest = id.startsWith('mcp:') ? id.slice(4) : id
  const dot = rest.indexOf('.')
  return dot < 0 ? { server: rest, tool: null } : { server: rest.slice(0, dot), tool: rest.slice(dot + 1) }
}

/**
 * Look up one server record in a snapshot document.
 * @param {any} snapshot
 * @param {string} server
 */
export function serverRecord(snapshot, server) {
  if (!snapshot || !Array.isArray(snapshot.servers)) return null
  return snapshot.servers.find((entry) => entry.id === server) ?? null
}

/**
 * Resolve one ledger entry's MCP output schema.
 *
 * @param {any} snapshot the parsed `raw/mcp-output-schemas.json`, or null
 * @param {{id: string}} entry
 * @returns {{schema: any, source: string|null, reason: string|null}}
 */
export function mcpOutputFor(snapshot, entry) {
  const { server, tool } = splitMcpId(entry.id)
  const record = serverRecord(snapshot, server)

  if (!record) {
    return { schema: null, source: null, reason: MCP_REASONS['no-config'] }
  }

  // Server container entry: `mcp:<server>` itself.
  if (tool === null) {
    const reachable = record.status === 'ok' || record.status === 'declared-none'
    const detail = reachable
      ? `${record.toolCount ?? 0} tools, ${record.withOutputSchema ?? 0} with an outputSchema`
      : `probe status ${record.status}${record.httpStatus ? ` (HTTP ${record.httpStatus})` : ''}`
    return {
      schema: null,
      source: null,
      reason: `an MCP server is a container; its tools carry their own schemas (tools/list: ${detail})`,
    }
  }

  if (record.status !== 'ok' && record.status !== 'declared-none') {
    const base = MCP_REASONS[record.status] ?? MCP_REASONS['protocol-error']
    const detail = record.httpStatus ? `${base} [HTTP ${record.httpStatus}]` : base
    return { schema: null, source: null, reason: detail }
  }

  const schema = record.tools?.[tool] ?? null
  if (schema) {
    return { schema, source: `mcp tools/list (${record.url ?? server})`, reason: null }
  }
  return {
    schema: null,
    source: null,
    reason: String(record.tools?.[tool] === null ? MCP_REASONS['declared-none'] : MCP_REASONS.ok),
  }
}

/**
 * Summarize a snapshot for the ledger's `stats.mcpProbe` block.
 * @param {any} snapshot
 */
export function probeSummary(snapshot) {
  const servers = Array.isArray(snapshot?.servers) ? snapshot.servers : []
  const byStatus = {}
  let tools = 0
  let withOutputSchema = 0
  for (const record of servers) {
    byStatus[record.status] = (byStatus[record.status] ?? 0) + 1
    tools += record.toolCount ?? 0
    withOutputSchema += record.withOutputSchema ?? 0
  }
  const sortedByStatus = Object.fromEntries(Object.entries(byStatus).sort(([a], [b]) => a.localeCompare(b)))
  return {
    probed: servers.length,
    byStatus: sortedByStatus,
    tools,
    withOutputSchema,
    reachable: servers.filter((r) => r.status === 'ok' || r.status === 'declared-none').length,
  }
}
