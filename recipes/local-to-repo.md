# Local file → GitHub repository file

> 由 `tools/render-recipe.mjs` 从 `chains/local-to-repo.json` 生成（mode: agent，6 步）。执行者：agent 或人。

Read a local file, join and normalize its content, map its path into the repository namespace, check whether the target exists, then create or update it. Agent-only: GitHub calls need the network and repository coordinates.

> 🌐 本链包含 2 次网络调用（sideEffects=network，来自 capabilities.json）。

## 执行前必须补的常量

- `{{owner}}` — GitHub repository owner (user or organization)，例如 `"acme"`
- `{{repo}}` — GitHub repository name，例如 `"docs"`
- `{{branch}}` — Target branch; it must already exist，例如 `"main"`
- `{{message}}` — Commit message，例如 `"Update docs/guide.md from local copy"`
- `{{file_path}}` — Absolute path of the local file to publish，例如 `"C:/work/docs/guide.md"`
- `{{root}}` — Absolute path of the local checkout; file_path must be inside it，例如 `"C:/work/docs"`

## Step 1 — read

Read the local file; the tool returns lines and the canonical path

- 调用工具：`tool:read`（sideEffects=read，@deepseek-ai/dsh-tool-fs）

必填字段：
- `file_path` — 常量 `{{file_path}}`（待补）

| 字段 | 来源 |
|---|---|
| `file_path` | 常量 `{{file_path}}` |

成功后检查：
- `nonEmpty`：前序步骤 `read` 的 `read.lines`

## Step 2 — join

Join the read lines back into one string

- 类型：数据桥 `join-lines`（离线可跑）
- 选项：`{"eol":"lf","trailingNewline":true}`

| 字段 | 来源 |
|---|---|
| `lines` | 前序步骤 `read` 的 `read.lines` |

成功后检查：
- `nonEmpty`：前序步骤 `join` 的 `join.text`

## Step 3 — normalize

Normalize the text as repository file content

- 类型：数据桥 `text-to-file-content`（离线可跑）
- 选项：`{"eol":"lf","finalNewline":"ensure"}`

| 字段 | 来源 |
|---|---|
| `text` | 前序步骤 `join` 的 `join.text` |

成功后检查：
- `nonEmpty`：前序步骤 `normalize` 的 `normalize.content`

## Step 4 — map

Map the local absolute path into a repository-relative path; fails closed outside the checkout root

- 类型：数据桥 `path-scope-map`（离线可跑）
- 选项：`{"root":"param:root","kind":"file"}`

| 字段 | 来源 |
|---|---|
| `path` | 前序步骤 `read` 的 `read.path` |

成功后检查：
- `nonEmpty`：前序步骤 `map` 的 `map.repoPath`

## Step 5 — check

Look up the target file; the returned sha is required to update an existing file

- 调用工具：`mcp:github.get_file_contents`（sideEffects=network，connector:github）
- 执行条件：always; the file may or may not exist

必填字段：
- `owner` — 常量 `{{owner}}`（待补）
- `repo` — 常量 `{{repo}}`（待补）
- `path` — 前序步骤 `map` 的 `map.repoPath`

| 字段 | 来源 |
|---|---|
| `owner` | 常量 `{{owner}}` |
| `repo` | 常量 `{{repo}}` |
| `path` | 前序步骤 `map` 的 `map.repoPath` |

## Step 6 — create

Create the file, or update it when the lookup returned a sha

- 调用工具：`mcp:github.create_or_update_file`（sideEffects=network，connector:github）
- 执行条件：always; pass sha only when check returned one

必填字段：
- `owner` — 常量 `{{owner}}`（待补）
- `repo` — 常量 `{{repo}}`（待补）
- `path` — 前序步骤 `map` 的 `map.repoPath`
- `content` — 前序步骤 `normalize` 的 `normalize.content`
- `message` — 常量 `{{message}}`（待补）
- `branch` — 常量 `{{branch}}`（待补）

| 字段 | 来源 |
|---|---|
| `owner` | 常量 `{{owner}}` |
| `repo` | 常量 `{{repo}}` |
| `path` | 前序步骤 `map` 的 `map.repoPath` |
| `content` | 前序步骤 `normalize` 的 `normalize.content` |
| `message` | 常量 `{{message}}` |
| `branch` | 常量 `{{branch}}` |
| `sha` | 前序步骤 `check` 的 `check.sha` |

失败时：
- `restore-file` → `repo file at node:map.repoPath`（the verification fetch does not match normalize.content）：If check returned a sha, re-create the file with the previous content and that sha. If the file was newly created, delete_file with the same owner/repo/path/message/branch.
- `delete-branch-if-created` → `param:branch`（this chain created the branch (it must not have existed before)）：Only if you created the branch yourself; never delete a branch this chain did not create.

## 整链验证

Call get_file_contents again and compare the returned content bytes with normalize.content; on mismatch, restore the previous blob captured by check.

## 说明

- sideEffects 取自 `capabilities.json`；destructive 需要人工批准，spend 会消耗计量资源，network 走外网。
- 数据桥（`join-lines`、`text-to-file-content`、`path-scope-map`）是纯函数，可先用 `tools/run-spec.mjs` 离线验证。
- 本 recipe 不自动执行；每一步的检查与回滚需要执行者确认。
