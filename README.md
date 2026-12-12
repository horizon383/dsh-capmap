# dsh-capability-map

**A queryable, regenerable map of what a DeepSeek Harness host can do — what it can chain, and what it still lacks.**

This is not a plugin. It is a data + tooling repository: a capability ledger
(`capabilities.json`), a composition graph (`edges.json`), pure data bridges,
chain specs, an offline runner, and recipe renderers. It was built against DSH
`0.2.2-rc.5` on one machine, and everything here can be re-generated on another.

## Three questions it answers

1. **What exists?** `capabilities.json` lists every model-callable tool, MCP
   server, plugin, skill and preset with its real input schema, side-effect
   level, cost hint, source and evidence. `node tools/cap.mjs search <word>`,
   `node tools/cap.mjs side-effects`, `node tools/cap.mjs stats`.
2. **Can A feed B?** `edges.json` connects producer outputs to consumer inputs
   with `exact` / `semantic` / `type-only` confidence, controlled semantic tags
   and namespaces. `node tools/cap.mjs compose read`, `inputs write`,
   `chain read write`.
3. **What is missing?** `bridges/gaps.json` (from `bridges/gap-analysis.mjs`)
   ranks the transformations that would close almost-connected pairs;
   `docs/BRIDGE-GAPS.md` explains them. `docs/REPORT5.md` and
   `docs/REPORT6.md` carry the measurements.

## 30-second start

```bash
npm test
node tools/cap.mjs stats
```

`npm test` runs the offline bridge unit tests and the `local-roundtrip` chain
(no DSH installation, no network). The second prints the ledger's counts.

Then try:

```bash
node tools/cap.mjs chain read write          # safe mode: refuses unfilled required fields
node tools/run-spec.mjs chains/local-roundtrip.json   # executes pure bridges, asserts byte equality
node tools/render-recipe.mjs chains/local-to-repo.json # renders an agent recipe
```

## What is in here

| path | what it is |
|---|---|
| `capabilities.json` | the ledger: 223 capabilities as captured on one DSH host |
| `edges.json` | composition graph: exact / semantic / type-only edges, tags and scopes |
| `bridges/` | `join-lines`, `text-to-file-content`, `path-scope-map`, gap analysis, tests |
| `chains/` | chain specs (`dsh-chain-spec/1`) and fixtures; see `docs/SPEC.md` |
| `recipes/` | rendered agent recipes for the non-offline chains |
| `tools/` | `run-spec.mjs`, `render-recipe.mjs`, `cap.mjs`, `scan-capabilities.mjs`, `edges.mjs` |
| `lib/` | schema versions, semantic tagging, profile scanning |
| `docs/` | reports, bridge gaps, chain spec format |

## Known boundaries

- **MCP output schemas are all `null`.** The remote server owns them; the local
  ledger cannot see them, so MCP tools can only be consumers in the graph.
- **`type-only` edges are the majority** (1133 of 1214). They are honest but
  weak; `chain` does not use them unless `--loose`.
- **The executor cannot call DSH tools.** DSH tools are agent-only. The offline
  runner executes pure bridges and file I/O; anything with a real tool call is
  rendered as a recipe for an agent or human.
- **Only DSH host capabilities are covered.** No local CLI tools, no external
  SaaS beyond the connectors that reached the agent, no OS software.
- **The ledger is a snapshot.** Tool sets, schemas and MCP servers change with
  the host and profile; re-run the scanner (`npm run scan`) against a live DSH
  installation to refresh. The scanner needs a DSH environment and its own
  `raw/` snapshots, which are intentionally not committed (they describe one
  machine's installed toolset, connected connectors and enabled skills).
- **The scanner evaluates static literals from installed packages.** Output
  schemas are recovered with `new Function` over object/array literals and the
  local or imported constants they reference (never over tool execution). That
  makes installed package source a trust boundary: run `npm run scan` only
  against an installation you trust.
- Side-effect levels are declarative and partly heuristic (MCP tools are
  classified by name); treat `unknown` as riskier than `local-write`.

## 中文说明

**定位**：这是一份 DSH 宿主能力的可查询地图——「有什么能力、两个能力能不能串、缺什么变换」——以及配套的数据桥、链式 spec、离线执行器和 recipe 渲染器。它不是插件，可在另一台 DSH 上重新生成。

**能回答的三个问题**：① 有什么：`capabilities.json` 里的工具/MCP/插件/技能/preset、真实输入 schema、副作用、来源与证据；② 能不能串：`edges.json` 的 exact/semantic/type-only 边、标签与作用域；③ 缺什么：`bridges/gaps.json` 按覆盖度排序的缺口清单。

**30 秒上手**：`npm test`（离线单测 + local-roundtrip 链，不需要 DSH、不联网），然后 `node tools/cap.mjs stats` 看统计、`node tools/cap.mjs chain read write` 看一条链。

**已知边界**：MCP 输出 schema 全空（远端拥有）；type-only 边占多数（1214 条里 1133 条），默认不进链；执行器不能调用 DSH 工具，只跑纯数据桥，真实工具链只能渲染成 recipe；只覆盖 DSH 宿主能力，不含本地 CLI 与外部 SaaS；台账是快照，换宿主或配置需重跑扫描（扫描需要 DSH 环境和本机 `raw/` 快照，仓库不发布后者）。

## License

MIT — see [LICENSE](LICENSE).
