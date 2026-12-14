# Query contract

Other agents are meant to call these commands, so the machine-readable shape is a
commitment. This page says what a caller may rely on; the tests in
`test/plan-json.test.mjs` fail when a promised field disappears.

## `node tools/cap.mjs plan "<goal>" --json`

Answers "which tools could do this, and how would they chain". Rule-based: keyword
scoring plus a graph search. It never calls a model and never runs anything.

Stable (relied on by tests):

| field | type | meaning |
|---|---|---|
| `contract` | string | `"capmap-plan-json/1"`; bump the version when a documented field changes meaning or disappears |
| `command` | string | always `"plan"` |
| `goal` | string | the goal as parsed |
| `tokens` | string[] | the words the scorer used |
| `reason` | string \| null | why no route was offered, when `paths` is empty |
| `waived` | array | routes that exist only with a waiver (`--allow-incomplete` / `--loose` / `--allow-destructive`) |
| `weak` | boolean | true when no candidate pair names both ends exactly |
| `starts` / `ends` | array of `{ id, score }` | scored candidate endpoints |
| `paths` | array | at most three routes, best first |
| `paths[].from` / `.to` | capability id | endpoint ids |
| `paths[].hops` | number | edge count |
| `paths[].path[].node` | capability id | the node the hop starts from |
| `paths[].path[].edge` | object | the edge, with `from`, `to`, `confidence`, `basis`, `provides`, `mappings`, `why` |
| `paths[].path[].coverage` | object | `status`, `filled`, `missing`, `defaults` for the target's required inputs |
| `caveat` | string | always states that a plan is a suggestion, not a guarantee |

Versioned but not promised to stay still: `score`, `coverage` (0..1 keyword
coverage of the goal), `quality`, `weakestEdge`, `problem`. They are heuristics:
a caller may display them, should not branch on exact values, and should never
treat a high `coverage` as proof that a route is usable. `paths` being empty is a
normal answer, not an error.

Exit codes: `0` route(s) offered, `1` nothing found (`reason` explains),
`2` bad usage or an unreadable ledger.

## Ledger and graph versions

`capabilities.json` carries a `format` and a content-addressed `contentHash`
(sha256 over the id-sorted entries, no timestamps). `edges.json` carries
`format`, `from.sha256` (the ledger bytes it was built from) and
`stats.byConfidence`. `npm run rebuild-check` verifies that the committed graph is
exactly what the current ledger produces; it proves the graph is not stale, not
that the edge rules are right.
