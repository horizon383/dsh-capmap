# Local file round trip (read semantics → join → normalize → write)

> 由 `tools/render-recipe.mjs` 从 `chains/local-roundtrip.json` 生成（mode: offline，5 步）。执行者：agent 或人。

Read a real file the way the read tool presents it (lines without terminators), join it back, normalize it as file content, write it out, and prove the bytes are identical. This is the canonical read→write gap closed by join-lines.

## 执行前必须补的常量

无：所有必填常量都有值。

## Step 1 — source

Load the fixture file as text

- 类型：输入，读取 fixture `input.txt`

成功后检查：
- `nonEmpty`：前序步骤 `source` 的 `source.text`

## Step 2 — split

Split into read-style lines (terminators stripped, no extra empty line)

- 类型：数据桥 `read-lines`（离线可跑）

| 字段 | 来源 |
|---|---|
| `text` | 前序步骤 `source` 的 `source.text` |

成功后检查：
- `lineCount(前序步骤 `source` 的 `source.text`)` >= 200
- `nonEmpty`：前序步骤 `split` 的 `split.lines`

## Step 3 — join

Join the lines back into one string with LF and a trailing newline

- 类型：数据桥 `join-lines`（离线可跑）
- 选项：`{"eol":"lf","trailingNewline":true}`

| 字段 | 来源 |
|---|---|
| `lines` | 前序步骤 `split` 的 `split.lines` |

成功后检查：
- `equals`：前序步骤 `join` 的 `join.text` 与 前序步骤 `source` 的 `source.text` 一致

## Step 4 — normalize

Normalize as file content (LF, exactly one final newline)

- 类型：数据桥 `text-to-file-content`（离线可跑）
- 选项：`{"eol":"lf","finalNewline":"ensure"}`

| 字段 | 来源 |
|---|---|
| `text` | 前序步骤 `join` 的 `join.text` |

成功后检查：
- `equals`：前序步骤 `normalize` 的 `normalize.content` 与 前序步骤 `join` 的 `join.text` 一致

## Step 5 — write

Write the result into the run directory

- 类型：输出，写入 `roundtrip.txt`

成功后检查：
- `bytesEqual`：`file:roundtrip.txt` 与 `fixture:input.txt` 一致
- `sha256Equal`：`file:roundtrip.txt` 与 `fixture:input.txt` 一致

失败时：
- `delete-file` → `file:roundtrip.txt`（any assert after the write failed）：The file lives in the run directory; deleting it restores the previous state.

## 说明

- sideEffects 取自 `capabilities.json`；destructive 需要人工批准，spend 会消耗计量资源，network 走外网。
- 数据桥（`join-lines`、`text-to-file-content`、`path-scope-map`）是纯函数，可先用 `tools/run-spec.mjs` 离线验证。
- 本 recipe 不自动执行；每一步的检查与回滚需要执行者确认。
