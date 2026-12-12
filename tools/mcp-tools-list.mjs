#!/usr/bin/env node
/**
 * Probe MCP servers with a read-only JSON-RPC `tools/list` and record their
 * declared output schemas.
 *
 * This is the only network call this repository makes, and it changes nothing:
 * one `initialize`, one `notifications/initialized` and one or more `tools/list`
 * requests per server. No tool is called.
 *
 * The scanner never runs this on its own: `raw/` snapshots are machine state and
 * stay untracked. See docs/MCP-OUTPUT.md for the capture procedure.
 *
 *   node tools/mcp-tools-list.mjs                       # every server in raw/mcp-servers.json
 *   node tools/mcp-tools-list.mjs --server github
 *   node tools/mcp-tools-list.mjs --url https://host/mcp --server custom
 *
 * Config format (raw/mcp-servers.json):
 *   { "servers": [ { "id": "github", "url": "https://...", "headers": { "Authorization": "Bearer $TOKEN" } } ] }
 *
 * A header value of the form `$NAME` is read from the environment at run time,
 * so no secret ever lands in a file this repository commits.
 *
 * Status values (also listed in lib/mcp-output.mjs): ok, declared-none,
 * auth-required, http-error, connect-failed, timeout, protocol-error,
 * unsupported.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MCP_SNAPSHOT_FORMAT } from '../lib/mcp-output.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const PROTOCOL_VERSION = '2025-06-18'
const CLIENT_INFO = { name: 'dsh-capmap-mcp-probe', version: '1.0.0' }

const argv = process.argv.slice(2)
function arg(name, fallback) {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}
const configPath = arg('config', path.join(ROOT, 'raw', 'mcp-servers.json'))
const outPath = arg('out', path.join(ROOT, 'raw', 'mcp-output-schemas.json'))
const onlyServer = arg('server', null)
const adhocUrl = arg('url', null)
const timeoutMs = Number(arg('timeout', '20000'))

function readConfig() {
  if (adhocUrl) return { servers: [{ id: onlyServer ?? 'adhoc', url: adhocUrl, headers: {} }] }
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    return Array.isArray(parsed.servers) ? parsed : { servers: [] }
  } catch (err) {
    console.error(`cannot read ${configPath}: ${String(err?.message ?? err)}`)
    process.exit(2)
  }
}

/**
 * Substitute `$NAME` anywhere inside a header value, so the documented
 * `Authorization: Bearer $GITHUB_TOKEN` works as written. Returns the missing
 * names instead of a failing request: a local configuration gap is not an
 * authentication failure, and must not be recorded as one.
 */
function expandHeaders(headers) {
  const out = {}
  const missing = []
  for (const [key, value] of Object.entries(headers ?? {})) {
    const text = String(value)
    const resolved = text.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (whole, name) => {
      const found = process.env[name]
      if (!found) {
        missing.push(name)
        return whole
      }
      return found
    })
    out[key] = resolved
  }
  return missing.length ? { headers: out, missing } : { headers: out }
}

/** One JSON-RPC request over streamable HTTP, returning the parsed result. */
async function rpc(url, headers, payload, sessionId) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
        ...headers,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    const nextSession = response.headers.get('mcp-session-id') ?? sessionId ?? null
    const text = await response.text()
    if (!response.ok) {
      return { ok: false, status: response.status, sessionId: nextSession, text }
    }
    if (payload.id === undefined) return { ok: true, status: response.status, sessionId: nextSession, result: null }
    return { ...parseBody(text, payload.id), status: response.status, sessionId: nextSession }
  } catch (err) {
    const name = String(err?.name ?? '')
    if (name === 'AbortError') return { ok: false, status: 0, reason: 'timeout', text: `timed out after ${timeoutMs}ms` }
    return { ok: false, status: 0, reason: 'connect-failed', text: String(err?.cause?.code ?? err?.message ?? err) }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Parse either a plain JSON body or an SSE stream, finding the message with the
 * matching id.
 */
function parseBody(text, id) {
  const trimmed = text.trim()
  if (!trimmed) return { ok: false, status: 200, reason: 'protocol-error', text: 'empty response body' }
  const candidates = []
  if (trimmed.startsWith('{')) {
    candidates.push(trimmed)
  } else {
    for (const line of trimmed.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data) candidates.push(data)
    }
  }
  for (const candidate of candidates) {
    try {
      const message = JSON.parse(candidate)
      if (message?.id !== id) continue
      if (message.error) {
        return { ok: false, status: 200, reason: 'protocol-error', rpcError: message.error, text: JSON.stringify(message.error) }
      }
      return { ok: true, status: 200, result: message.result ?? null }
    } catch {
      // keep scanning; a malformed frame is reported below
    }
  }
  return { ok: false, status: 200, reason: 'protocol-error', text: `no JSON-RPC response with id ${id}` }
}

function authStatus(status) {
  return status === 401 || status === 403
}

/** Probe one server. Never throws. */
async function probe(server) {
  const record = {
    id: server.id,
    url: server.url,
    status: 'protocol-error',
    httpStatus: null,
    protocolVersion: null,
    toolCount: 0,
    withOutputSchema: 0,
    tools: {},
    reason: null,
  }
  if (!server.url) {
    record.status = 'no-config'
    record.reason = 'server entry has no url'
    return record
  }
  const expanded = expandHeaders(server.headers)
  if (expanded.missing) {
    record.status = 'missing-env'
    record.reason = `environment variable(s) not set: ${[...new Set(expanded.missing)].join(', ')}`
    return record
  }

  const init = await rpc(
    server.url,
    expanded.headers,
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO } },
    null,
  )
  record.httpStatus = init.status || null
  if (!init.ok) {
    if (init.reason) record.status = init.reason
    else if (authStatus(init.status)) record.status = 'auth-required'
    else record.status = 'http-error'
    record.reason = init.text ?? null
    return record
  }
  record.protocolVersion = init.result?.protocolVersion ?? null
  const sessionId = init.sessionId
  // Best effort: a server may not accept this notification; it changes nothing.
  await rpc(server.url, expanded.headers, { jsonrpc: '2.0', method: 'notifications/initialized' }, sessionId)

  let cursor = null
  const tools = []
  for (let page = 0; page < 50; page++) {
    const reply = await rpc(
      server.url,
      expanded.headers,
      { jsonrpc: '2.0', id: 2 + page, method: 'tools/list', params: cursor ? { cursor } : {} },
      sessionId,
    )
    if (!reply.ok) {
      const code = reply.rpcError?.code
      record.status = authStatus(reply.status) ? 'auth-required' : code === -32601 ? 'unsupported' : reply.reason ?? 'protocol-error'
      record.reason = reply.text ?? null
      record.httpStatus = reply.status || record.httpStatus
      return record
    }
    for (const tool of reply.result?.tools ?? []) tools.push(tool)
    cursor = reply.result?.nextCursor ?? null
    if (!cursor) break
  }

  tools.sort((a, b) => String(a.name).localeCompare(String(b.name)))
  for (const tool of tools) {
    record.tools[tool.name] = tool.outputSchema ?? null
    if (tool.outputSchema) record.withOutputSchema += 1
  }
  record.toolCount = tools.length
  record.status = tools.length === 0 ? 'declared-none' : 'ok'
  record.reason = null
  return record
}

const config = readConfig()
let servers = config.servers.filter((server) => server && server.id)
if (onlyServer) servers = servers.filter((server) => server.id === onlyServer)
if (!servers.length) {
  console.error(`no servers to probe (${onlyServer ? `--server ${onlyServer} matched nothing` : configPath})`)
  process.exit(2)
}
servers = [...servers].sort((a, b) => String(a.id).localeCompare(String(b.id)))

const records = []
for (const server of servers) {
  process.stderr.write(`probing ${server.id} ${server.url} ... `)
  const record = await probe(server)
  process.stderr.write(`${record.status} (${record.toolCount} tools, ${record.withOutputSchema} with outputSchema)\n`)
  records.push(record)
}

const summary = {
  servers: records.length,
  reachable: records.filter((r) => r.status === 'ok' || r.status === 'declared-none').length,
  tools: records.reduce((n, r) => n + r.toolCount, 0),
  withOutputSchema: records.reduce((n, r) => n + r.withOutputSchema, 0),
}
const doc = {
  format: MCP_SNAPSHOT_FORMAT,
  generatedBy: 'tools/mcp-tools-list.mjs',
  protocolVersion: PROTOCOL_VERSION,
  request: 'initialize + notifications/initialized + tools/list (read-only, no tool is called)',
  summary,
  servers: records,
}
fs.mkdirSync(path.dirname(outPath), { recursive: true })
fs.writeFileSync(outPath, JSON.stringify(doc, null, 2) + '\n')
console.log(
  `wrote ${path.relative(ROOT, outPath)}: ${summary.servers} server(s), ${summary.reachable} reachable, ` +
    `${summary.tools} tools, ${summary.withOutputSchema} with an outputSchema`,
)
