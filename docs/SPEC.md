# Chain spec

A chain spec is a JSON file that describes one composition of tools and data
bridges. One spec produces two different artifacts:

- **offline** (`"mode": "offline"`): the chain contains only pure data bridges
  and file fixtures, so `tools/run-spec.mjs` can execute it and assert on real
  bytes.
- **agent** (`"mode": "agent"`): the chain calls real DSH tools, which a script
  cannot invoke. `tools/render-recipe.mjs` turns it into a recipe a human or an
  agent can follow step by step.

The spec never contains the result of a tool call; it only describes the plan.

## Top level

| field | type | meaning |
|---|---|---|
| `format` | string | `dsh-chain-spec/1` |
| `name` | string | stable id, matches the file name |
| `title` | string | human title |
| `description` | string | one paragraph: what it does and what it proves |
| `mode` | `"offline"` \| `"agent"` | who can execute it |
| `nodes` | array | the steps, in order |
| `edges` | array | data flow between nodes |
| `params` | object | deployment constants, with `required` |
| `asserts` | array | checks after a step |
| `rollback` | array | how to undo a completed step |

## Nodes

Every node has `id`, `kind`, `purpose` (one line) and optional `requires`
(the tool's required input fields, copied from the ledger for review).

| kind | fields | executable by |
|---|---|---|
| `input` | `fixture` (relative to `--fixtures`), `as` (`"text"`) | runner |
| `bridge` | `bridge` (registry name), `input` (refs), `options` | runner |
| `output` | `file` (relative to `--out`), `from` (ref) | runner |
| `tool` | `tool` (ledger id, e.g. `tool:read`), `input` (refs), `when?` | agent only |
| `mcp` | `tool` (ledger id, e.g. `mcp:github.create_or_update_file`), `input`, `when?` | agent only |

A ref uses a prefix: `node:<id>.<field>` reads a previous step's output,
`param:<name>` reads a deployment constant, and
`first:node:<id>.<arrayField>.<field>` takes the first element's field. The
runner resolves refs against the step outputs.
`when: "if-exists"` marks a conditional step the agent performs only when a
previous lookup found the object (for example the file already exists).

## Edges

```json
{ "from": "split", "to": "join", "fromField": "lines", "toField": "lines", "bridge": null }
```

`bridge` names the data bridge installed between the two steps, or `null` when
the values already match (tag, scope, type). Edges are the human-readable data
flow; the runner executes the same wiring through each node's `input` refs, so
the two must agree.

## Params

```json
"owner": { "required": true, "description": "GitHub owner", "example": "acme" }
```

`required: true` with no `value` and no `default` is a constant the operator must
supply before anything runs. `value` pins a deployment constant; `default` is a
fallback. The renderer lists every unresolved required param at the top.

## Asserts

```json
{ "after": "write", "type": "sha256Equal", "left": "file:roundtrip.txt",
  "right": "fixture:input.txt" }
```

| type | fields | meaning |
|---|---|---|
| `exists` | `target` | the ref resolves to a value |
| `nonEmpty` | `target` | a non-empty string/array |
| `equals` | `target`, `equals` or `ref` | value equality |
| `lineCount` | `target`, `equals` or `atLeast` | number of lines |
| `bytesEqual` | `left`, `right` | byte-for-byte equality |
| `sha256Equal` | `left`, `right` | sha256 equality |
| `fileExists` | `target` | file-based check, agent recipes only |

Value refs inside asserts: `node:<id>.<field>`, `file:<relative to --out>`,
`fixture:<relative to --fixtures>`, or a literal `equals` value.

Line handling is LF-based: `read-lines` splits on `\n` and strips a trailing
`\r`, so a file that uses CR-only line endings is not supported (it would be read
as one long line).

Offline mode supports `exists`, `nonEmpty`, `equals`, `lineCount`,
`bytesEqual`, `sha256Equal`. Other types make the runner refuse the spec rather
than silently skip a check.

## Rollback

```json
{ "after": "create", "action": "delete-file", "target": "file:out.md",
  "when": "any assert after this step failed" }
```

Rollback entries are executed by a human/agent, never by the offline runner.
The runner prints every applicable entry on failure and tells the operator that
the undo is manual.

## Gates

The offline runner refuses a spec when:

- `mode` is not `offline`;
- any node is `kind: "tool"` or `kind: "mcp"` (a script cannot call DSH tools);
- the tool's ledger `sideEffects` is `destructive` or `spend` (approval-only
  operations never run unattended);
- a `bridge` is not in the registry;
- an assert type is not supported offline.

Refusals list every offending node and the reason.
