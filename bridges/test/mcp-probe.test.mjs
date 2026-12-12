/**
 * The MCP output-schema probe, against local stub servers (no network).
 *
 * Covers the three outcomes that must never be confused:
 *   - a server that declares outputSchema        -> ledger gets a schema
 *   - a server that answers but declares none    -> "declared-none"
 *   - a server that rejects the call with 401    -> "auth-required"
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { MCP_REASONS, mcpOutputFor, probeSummary, splitMcpId } from '../../lib/mcp-output.mjs'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))
const PROBE = path.join(ROOT, 'tools', 'mcp-tools-list.mjs')

/** Start a stub streamable-HTTP MCP server; resolves to its URL and a closer. */
function stubServer(handler) {
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const message = body ? JSON.parse(body) : {}
      handler(message, res, req)
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({ url: `http://127.0.0.1:${port}/mcp`, close: () => server.close() })
    })
  })
}

function sendJson(res, payload, status = 200) {
  const text = JSON.stringify(payload)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

const TOOLS_WITH_SCHEMA = [
  {
    name: 'answer',
    description: 'answers a question',
    inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
    outputSchema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] },
  },
  { name: 'ping', description: 'pings', inputSchema: { type: 'object', properties: {} } },
]

function mcpHandler(tools, { protocolError = false } = {}) {
  return (message, res) => {
    if (message.id === undefined) {
      res.writeHead(202).end()
      return
    }
    if (message.method === 'initialize') {
      sendJson(res, { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'stub', version: '0' } } })
      return
    }
    if (message.method === 'tools/list') {
      if (protocolError) {
        sendJson(res, { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } })
        return
      }
      sendJson(res, { jsonrpc: '2.0', id: message.id, result: { tools } })
      return
    }
    sendJson(res, { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } }, 200)
  }
}

/**
 * Run the probe CLI asynchronously: the stub server lives in this process, so a
 * blocking spawn would deadlock before the child could be answered.
 */
function runProbe(url, serverId = 'stub', { headers = {}, env = {}, keepDir = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-probe-'))
  const config = path.join(dir, 'mcp-servers.json')
  const out = path.join(dir, 'out.json')
  fs.writeFileSync(config, JSON.stringify({ servers: [{ id: serverId, url, headers }] }))
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [PROBE, '--config', config, '--out', out, '--server', serverId, '--timeout', '5000'],
      { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env } },
    )
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('close', (status) => {
      const snapshot = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null
      if (!keepDir) fs.rmSync(dir, { recursive: true, force: true })
      resolve({ status, stdout, stderr, snapshot, dir })
    })
  })
}

// ---------------------------------------------------------------------------
// Pure merge logic
// ---------------------------------------------------------------------------

test('splitMcpId separates the server from the tool', () => {
  assert.deepEqual(splitMcpId('mcp:github.list_issues'), { server: 'github', tool: 'list_issues' })
  assert.deepEqual(splitMcpId('mcp:github'), { server: 'github', tool: null })
})

test('an MCP tool gets its schema from the recorded tools/list response', () => {
  const snapshot = {
    servers: [
      {
        id: 'github',
        url: 'https://example.test/mcp',
        status: 'ok',
        toolCount: 2,
        withOutputSchema: 1,
        tools: { list_issues: { type: 'object', properties: { issues: { type: 'array' } } }, ping: null },
      },
    ],
  }
  const filled = mcpOutputFor(snapshot, { id: 'mcp:github.list_issues' })
  assert.equal(filled.schema.type, 'object')
  assert.match(filled.source, /mcp tools\/list/)
  assert.equal(filled.reason, null)

  const empty = mcpOutputFor(snapshot, { id: 'mcp:github.ping' })
  assert.equal(empty.schema, null)
  assert.equal(empty.reason, MCP_REASONS['declared-none'])
})

test('a server that rejects the probe is never reported as "declared none"', () => {
  const snapshot = { servers: [{ id: 'github', url: 'https://example.test/mcp', status: 'auth-required', httpStatus: 401, tools: {} }] }
  const found = mcpOutputFor(snapshot, { id: 'mcp:github.list_issues' })
  assert.equal(found.schema, null)
  assert.notEqual(found.reason, MCP_REASONS['declared-none'])
  assert.match(found.reason, /HTTP 401/)
  assert.match(found.reason, /credential/)
})

test('without a probe snapshot every MCP schema says why it is unknown', () => {
  const found = mcpOutputFor(null, { id: 'mcp:notion.search' })
  assert.equal(found.reason, MCP_REASONS['no-config'])
})

test('the server container entry reports the probe outcome', () => {
  const snapshot = { servers: [{ id: 'github', status: 'ok', toolCount: 7, withOutputSchema: 0, tools: {} }] }
  const found = mcpOutputFor(snapshot, { id: 'mcp:github' })
  assert.equal(found.schema, null)
  assert.match(found.reason, /container/)
  assert.match(found.reason, /7 tools, 0 with an outputSchema/)
})

test('probeSummary counts per status', () => {
  const summary = probeSummary({
    servers: [
      { status: 'ok', toolCount: 4, withOutputSchema: 2 },
      { status: 'auth-required', toolCount: 0, withOutputSchema: 0 },
    ],
  })
  assert.deepEqual(summary, { probed: 2, byStatus: { 'auth-required': 1, ok: 1 }, tools: 4, withOutputSchema: 2, reachable: 1 })
})

// ---------------------------------------------------------------------------
// End-to-end against stub servers
// ---------------------------------------------------------------------------

test('the probe records per-tool outputSchema presence', async () => {
  const stub = await stubServer(mcpHandler(TOOLS_WITH_SCHEMA))
  try {
    const run = await runProbe(stub.url)
    assert.equal(run.status, 0, run.stderr)
    const [server] = run.snapshot.servers
    assert.equal(server.status, 'ok')
    assert.equal(server.protocolVersion, '2025-06-18')
    assert.equal(server.toolCount, 2)
    assert.equal(server.withOutputSchema, 1)
    assert.equal(server.tools.answer.type, 'object')
    assert.equal(server.tools.ping, null)
    assert.equal(run.snapshot.summary.withOutputSchema, 1)
  } finally {
    stub.close()
  }
})

test('a server with no tools is declared-none, not a failure', async () => {
  const stub = await stubServer(mcpHandler([]))
  try {
    const run = await runProbe(stub.url)
    assert.equal(run.status, 0, run.stderr)
    assert.equal(run.snapshot.servers[0].status, 'declared-none')
  } finally {
    stub.close()
  }
})

test('HTTP 401 is recorded as auth-required', async () => {
  const stub = await stubServer((_message, res) => sendJson(res, { error: 'unauthorized' }, 401))
  try {
    const run = await runProbe(stub.url)
    assert.equal(run.status, 0, run.stderr)
    const [server] = run.snapshot.servers
    assert.equal(server.status, 'auth-required')
    assert.equal(server.httpStatus, 401)
    assert.equal(server.toolCount, 0)
  } finally {
    stub.close()
  }
})

test('an unimplemented tools/list is unsupported, not auth', async () => {
  const stub = await stubServer(mcpHandler([], { protocolError: true }))
  try {
    const run = await runProbe(stub.url)
    const [server] = run.snapshot.servers
    assert.equal(server.status, 'unsupported')
  } finally {
    stub.close()
  }
})

test('an SSE-framed tools/list reply is parsed too', async () => {
  const stub = await stubServer((message, res) => {
    if (message.id === undefined) {
      res.writeHead(202).end()
      return
    }
    const payload =
      message.method === 'initialize'
        ? { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: {} } }
        : { jsonrpc: '2.0', id: message.id, result: { tools: TOOLS_WITH_SCHEMA } }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`)
  })
  try {
    const run = await runProbe(stub.url)
    assert.equal(run.status, 0, run.stderr)
    assert.equal(run.snapshot.servers[0].status, 'ok')
    assert.equal(run.snapshot.servers[0].withOutputSchema, 1)
  } finally {
    stub.close()
  }
})

test('an unreachable endpoint is connect-failed, never a schema claim', async () => {
  const run = await runProbe('http://127.0.0.1:1/mcp')
  assert.equal(run.status, 0, run.stderr)
  const [server] = run.snapshot.servers
  assert.ok(['connect-failed', 'timeout'].includes(server.status), server.status)
  assert.equal(server.withOutputSchema, 0)
})

// ---------------------------------------------------------------------------
// Header interpolation and local configuration gaps
// ---------------------------------------------------------------------------

test('a token inside a header value is substituted, as the docs show it', async () => {
  const seen = []
  const stub = await stubServer((message, res, req) => {
    seen.push(req.headers.authorization ?? null)
    mcpHandler(TOOLS_WITH_SCHEMA)(message, res)
  })
  try {
    const run = await runProbe(stub.url, 'stub', {
      headers: { Authorization: 'Bearer $CAPMAP_PROBE_TOKEN' },
      env: { CAPMAP_PROBE_TOKEN: 'secret-value' },
    })
    assert.equal(run.status, 0, run.stderr)
    assert.equal(run.snapshot.servers[0].status, 'ok')
    assert.ok(seen.length > 0)
    assert.equal(seen[0], 'Bearer secret-value')
  } finally {
    stub.close()
  }
})

test('a header naming an unset variable is missing-env, not auth-required', async () => {
  const stub = await stubServer(mcpHandler(TOOLS_WITH_SCHEMA))
  try {
    const run = await runProbe(stub.url, 'stub', {
      headers: { Authorization: 'Bearer $CAPMAP_DEFINITELY_UNSET_VAR' },
      env: { CAPMAP_DEFINITELY_UNSET_VAR: '' },
    })
    assert.equal(run.status, 0, run.stderr)
    const [server] = run.snapshot.servers
    assert.equal(server.status, 'missing-env', `got ${server.status}`)
    assert.equal(server.httpStatus, null)
    assert.match(server.reason, /CAPMAP_DEFINITELY_UNSET_VAR/)
    // A local gap must not be filed under the HTTP-401 bucket.
    assert.notEqual(server.status, 'auth-required')
  } finally {
    stub.close()
  }
})

// ---------------------------------------------------------------------------
// A recorded real response, so the public-endpoint claim in the docs can be checked
// ---------------------------------------------------------------------------

test('the recorded DeepWiki response still parses as 3 tools with 3 output schemas', () => {
  const file = path.join(ROOT, 'bridges', 'test', 'fixtures', 'mcp-deepwiki.json')
  const raw = fs.readFileSync(file, 'utf8')
  const fixture = JSON.parse(raw)
  assert.equal(fixture.format, 'dsh-mcp-output-schemas/1')
  assert.deepEqual(fixture.summary, { servers: 1, reachable: 1, tools: 3, withOutputSchema: 3 })
  const [server] = fixture.servers
  assert.equal(server.status, 'ok')
  assert.equal(server.toolCount, 3)
  assert.equal(server.withOutputSchema, 3)

  // The merge sees it as a real producer candidate.
  const filled = mcpOutputFor(fixture, { id: 'mcp:deepwiki.read_wiki_structure' })
  assert.ok(filled.schema, 'no schema for read_wiki_structure')
  assert.equal(filled.reason, null)
  // No credential is captured in a fixture.
  assert.doesNotMatch(raw, /authorization|bearer/i)
})
