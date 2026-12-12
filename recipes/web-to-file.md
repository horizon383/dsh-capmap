# Web search → fetch → file

> 由 `tools/render-recipe.mjs` 从 `chains/web-to-file.json` 生成（mode: agent，4 步）。执行者：agent 或人。

Search the web, fetch the first result, normalize the page body as file content and write it to disk. Agent-only: web_search and web_fetch need the network.

> 🌐 本链包含 2 次网络调用（sideEffects=network，来自 capabilities.json）。

## 执行前必须补的常量

- `{{queries}}` — One or more search queries, passed straight to web_search，例如 `["deepseek harness plugin events"]`
- `{{file_path}}` — Destination path for the fetched page body，例如 `"<HOME>/pages/result.md"`

## Step 1 — search

Search for the topic and return sources with URLs

- 调用工具：`tool:web_search`（sideEffects=network，@deepseek-ai/dsh-tool-web）

必填字段：
- `queries` — 常量 `{{queries}}`（待补）

| 字段 | 来源 |
|---|---|
| `queries` | 常量 `{{queries}}` |

成功后检查：
- `nonEmpty`：前序步骤 `search` 的 `search.sources`

## Step 2 — fetch

Fetch the first source's URL and return the page body

- 调用工具：`tool:web_fetch`（sideEffects=network，@deepseek-ai/dsh-tool-web）

必填字段：
- `url` — 取 `search.sources` 的第一个元素的 `url`

| 字段 | 来源 |
|---|---|
| `url` | 取 `search.sources` 的第一个元素的 `url` |

成功后检查：
- `nonEmpty`：前序步骤 `fetch` 的 `fetch.url`

## Step 3 — normalize

Normalize the fetched body as file content (LF, one final newline)

- 类型：数据桥 `text-to-file-content`（离线可跑）
- 选项：`{"eol":"lf","finalNewline":"ensure"}`

| 字段 | 来源 |
|---|---|
| `text` | 前序步骤 `fetch` 的 `fetch.body.content` |

成功后检查：
- `nonEmpty`：前序步骤 `normalize` 的 `normalize.content`

## Step 4 — write

Write the page body to the chosen path

- 调用工具：`tool:write`（sideEffects=local-write，@deepseek-ai/dsh-tool-fs）

必填字段：
- `file_path` — 常量 `{{file_path}}`（待补）
- `content` — 前序步骤 `normalize` 的 `normalize.content`

| 字段 | 来源 |
|---|---|
| `file_path` | 常量 `{{file_path}}` |
| `content` | 前序步骤 `normalize` 的 `normalize.content` |

成功后检查：
- `fileExists`：常量 `{{file_path}}`

失败时：
- `delete-file` → `param:file_path`（the written file does not match the fetched body）：Only delete a file this chain created; if it overwrote an existing file, restore it from your own backup.

## 整链验证

Re-read the written file and confirm its first line matches the fetched page title or content start.

## 说明

- sideEffects 取自 `capabilities.json`；destructive 需要人工批准，spend 会消耗计量资源，network 走外网。
- 数据桥（`join-lines`、`text-to-file-content`、`path-scope-map`）是纯函数，可先用 `tools/run-spec.mjs` 离线验证。
- 本 recipe 不自动执行；每一步的检查与回滚需要执行者确认。
