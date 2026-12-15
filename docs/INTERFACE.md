# Query contract

Other agents are meant to call these commands, so the machine-readable shape is a
commitment. This page says what a caller may rely on; `test/plan-json.test.mjs`
fails when a promised field disappears.

The rule behind the split: **freeze enums, ids, booleans and anything the schemas
determine. Do not freeze scores, floats or prose** — those change whenever a
weight or a sentence changes, and a caller that branches on them is a caller we
have trapped.

## `node tools/cap.mjs plan "<goal>" --json`

Answers "which tools could do this, and how would they chain". Rule-based: keyword
scoring plus a graph search. It never calls a model and never runs anything.

### Promised

| field | type | meaning |
|---|---|---|
| `contract` | `"capmap-plan-json/1"` | bumped when a promised field changes meaning or disappears |
| `command` | `"plan"` | always |
| `goal` | string | the goal as parsed |
| `suggestion` | `true` | always true: a plan is advice, never a guarantee |
| `reasonCode` | `null` \| `"no_candidates"` \| `"no_safe_path"` | why no route was offered; `null` when `paths` is non-empty |
| `paths` | array (0..3, best first) | the routes |
| `paths[].from` / `.to` | capability id | endpoints |
| `paths[].hops` | integer | edge count, equals `paths[].path.length` |
| `paths[].path[].node` | capability id | the node the hop starts from |
| `paths[].path[].edge.from` / `.to` / `.confidence` | id, id, `exact`\|`semantic`\|`type-only` | the hop itself |
| `paths[].path[].coverage.status` | `complete` \| `incomplete` \| `unknown` | do this target's required inputs get filled from the edges so far |
| `paths[].path[].coverage.missing` | string[] | required fields still unfilled (empty when `complete`) |

### Visible but not promised

`paths[].score`, `paths[].coverage` (0..1 keyword coverage), `paths[].quality`,
`paths[].weakestEdge`, `tokens`, `starts`, `ends`, `reason`, `caveat`, `waived`,
and everything else inside `paths[].path[].edge` (`basis`, `mappings`, `provides`,
`why` — that is the `dsh-composition-edges` internal shape, not this contract).

A caller may display these and may branch on their *presence*, not on their
values: a high keyword coverage is not evidence that a route is usable, and the
wording of `reason`/`caveat` may change in any release.

### Exit codes

`0` routes offered · `1` no route found (`reasonCode` says why; stdout is still
valid JSON) · `2` bad usage or an unreadable ledger.

Exit 1 is deliberately *not* "the command failed": an empty plan is a normal
answer. A caller should parse stdout whenever it is JSON, and treat the code as a
classification.

## `node tools/cap.mjs why <from> <to> --json`

Answers where a pair is blocked, not just whether a path exists.

| field | type | meaning |
|---|---|---|
| `contract` | `"capmap-why-json/1"` | bumped when a field below changes meaning |
| `reachable` | boolean | a safe path exists |
| `reasonCodes` | string[] | stable enum: `type-only-edge`, `destructive-target`, `required-fields`, `no-path`, `unknown-start`, `unknown-end` |
| `requiredGates` / `requiredFlags` | string[] | the minimal waiver set that would open a path (`loose` / `allowDestructive` / `allowIncomplete` and their CLI flags) |
| `blockers` | `{code, hop, detail}[]` | one entry per violation on the minimal-waiver route |
| `path` | `{hop, from, to, edge, coverage, sideEffects, irreversible}[]` | the safe route, or the minimal-waiver route |

Exit codes: `0` reachable, `1` blocked or no path, `2` unknown endpoint.

## `node tools/cap.mjs doctor`

Compares `capabilities.json` `harness.version` with the install it is run against
(`--install <dir>` or `DSH_INSTALL_DIR`). Exit `0` equal, `1` mismatch (the two
versions are printed), `2` no readable install. It also warns when the tool
snapshot is stale.

## Ledger and graph versions

`capabilities.json` carries a `format` and a content-addressed `contentHash`
(sha256 over the id-sorted entries, no timestamps). `edges.json` carries
`format`, `from.sha256` (the ledger bytes it was built from) and
`stats.byConfidence`. `npm run rebuild-check` rebuilds the graph in a clean room —
a temp directory holding only `tools/`, `lib/`, `capabilities.json` and
`capmap.manifest.json` — and fails unless the bytes match the committed file. It
proves the graph is not stale and depends on no hidden input; it does not prove
the edge *rules* are right, because both sides run the same rules.
