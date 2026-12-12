# MCP output schemas

MCP tools are the largest block in the ledger and, until this probe existed, all of
them were consume-only: an MCP tool could be the target of an edge but never the
source, because its output schema was unknown.

The protocol separates the two questions cleanly. Since protocol revision
`2025-06-18`, `tools/list` may return an `outputSchema` for each tool, so the
answer is one read-only request per server — not a guess and not a static export.

## What this repository does

`tools/mcp-tools-list.mjs` performs, per server:

1. `initialize` (protocol version `2025-06-18`, empty client capabilities),
2. `notifications/initialized`,
3. `tools/list`, following `nextCursor` for up to 50 pages.

Nothing else is sent and no tool is called. The result is written to
`raw/mcp-output-schemas.json`, which is machine state and therefore untracked:
`raw/` is gitignored, exactly like the other snapshots the scanner needs.

`tools/scan-capabilities.mjs` never touches the network. It merges the recorded
file through `lib/mcp-output.mjs` and gives every MCP entry one of these verdicts:

| status | meaning | ledger reason |
|---|---|---|
| `ok` | `tools/list` answered; each tool either declares `outputSchema` or does not | schema filled, or "declared no outputSchema" |
| `declared-none` | answered, but no tool declares `outputSchema` | "declared no outputSchema" |
| `auth-required` | HTTP 401/403: the credential is not available to the probe | "credential stays inside DS Bot" |
| `missing-env` | a header references an environment variable that is not set, so no request was sent | "environment variable(s) not set" |
| `http-error` | any other non-2xx answer | HTTP status recorded |
| `connect-failed` | DNS/TCP/TLS failure | "endpoint could not be reached" |
| `timeout` | the deadline passed | "request timed out" |
| `protocol-error` | a 2xx answer that is not a valid JSON-RPC reply | "not a valid tools/list result" |
| `unsupported` | `tools/list` answered `-32601` | "protocol too old" |
| `no-config` | no `raw/mcp-servers.json` entry for the server | "not probed" |

Only `ok` can ever produce a schema. "The server declared nothing" and "we could
not read it" are different verdicts and never collapse into one another; a test
asserts that (`bridges/test/mcp-probe.test.mjs`).

## Result on this machine

Both connected servers answered `tools/list` with **HTTP 401**. The connector
credential lives inside DS Bot and this repository must not borrow it, so the
probe recorded `auth-required` for both, listed no tools, and no MCP entry gained
an output schema. Consequently the composition graph is unchanged: no MCP tool
became a producer.

The counts themselves live in [COUNTS.md](COUNTS.md) — this file deliberately
does not repeat them.

That outcome is a measurement, not a limitation of the probe. Against public
endpoints that accept an unauthenticated `tools/list`, the same code reads real
declarations:

| endpoint | tools listed | with `outputSchema` |
|---|---|---|
| `https://mcp.deepwiki.com/mcp` | 3 | 3 |
| `https://mcp.context7.com/mcp` | 2 | 0 |

The DeepWiki response is recorded in
[`bridges/test/fixtures/mcp-deepwiki.json`](../bridges/test/fixtures/mcp-deepwiki.json)
and replayed by the test suite (`mcp-probe.test.mjs`), so that row can be checked
without the network.

So servers do declare output schemas, and the parser handles both an SSE-framed
and a plain JSON reply. What is missing here is a credential, nothing else.

A probed schema is not decoration: `tools/edges.mjs` and `lib/plan.mjs` accept an
MCP tool as a producer as soon as it has an `outputSchema`, so the next successful
probe will produce edges and start routes. A test injects one to keep that path
honest while the real ledger has none.

## Completing it

Put the endpoint and a header referencing an environment variable in
`raw/mcp-servers.json`. A `$NAME` anywhere inside a header value is replaced from
the environment at run time (the whole value does not have to be the variable), so
no secret is ever written to a file:

```json
{
  "servers": [
    { "id": "github", "url": "https://api.githubcopilot.com/mcp/", "headers": { "Authorization": "Bearer $GITHUB_TOKEN" } }
  ]
}
```

Then:

```
node tools/mcp-tools-list.mjs
node tools/scan-capabilities.mjs
node tools/edges.mjs
node tools/counts.mjs
```

If a server does declare schemas, the new edges appear as `exact` or `semantic`
only where the tags and scopes actually line up; nothing is widened by the fact
that the schema arrived from the protocol instead of from a package.

## Boundary

- The probe proves what the server declared at capture time. It does not prove
  what a tool returns at run time.
- A server that omits `outputSchema` may still return structured content. The
  ledger records that as unknown, not as "unstructured".
- `raw/mcp-output-schemas.json` is a snapshot. Re-run the probe when servers are
  upgraded; the ledger's `stats.mcpProbe` block records the verdict counts.
