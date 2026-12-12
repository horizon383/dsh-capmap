# 组合层 MVP 报告

对象：`learn/capabilities`（台账 223 条，Harness 0.2.2-rc.5）
日期：2026-12-06

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `capabilities.json` | 223 条不变，每条追加 `outputSchema`、`outputSchemaSource`、`outputSchemaReason`、`typeSignature{input,output}` |
| `capabilities.md` | 表格新增 `out` 列（输出类型签名） |
| `edges.json` | 1484 条组合边 + 统计，由 `capabilities.json` 的 sha256 锁定来源 |
| `tools/edges.mjs` | 生成组合边（静态，不跑任何工具） |
| `tools/cap.mjs` | 原 5 个子命令不变，新增 `compose` / `inputs` / `chain` |
| `lib/schema.mjs` | JSON Schema 归一（内联 `required:true` → `required[]`）与类型签名 |
| `lib/output-schemas.mjs` | 从发行包静态导出 `output.schema`（支持本地/导入 `const`、一行内联对象、`[...SPREAD]`） |
| `tools/verify-schemas.mjs` | 5 条输入 schema 对照发行包源码（老的验收脚本，仍通过） |
| `REPORT.md` | 本文件 |

确定性：删掉输出连跑两次，`capabilities.json` 与 `edges.json` 的 sha256 均一致；`scan --check` 通过。

## 2. 输出 schema 覆盖率

| 分组 | 有 schema | 总数 | 覆盖率 |
|---|---|---|---|
| DSH / DS Bot 工具 | 61 | 70 | **87.1 %** |
| MCP 工具 | 0 | 122 | 0 %（远端 schema，本地无源可查） |

导出方式：在定义该工具的包里找 `defineTool({...})`，取 `output.schema` 字面量；支持
`output` 简写指向本地/导入常量、`schema` 指向常量、`[...STATUSES]` 这类本地展开。
任何依赖运行时配置的表达式都不猜，直接记 null + 原因。

导不出的 9 条（原样来自 `outputSchemaReason`）：

| 工具 | 原因 |
|---|---|
| `attach_capability` | definition not found in installed packages that register tools |
| `detach_capability` | 同上 |
| `prepare_ds_bot_issue` | 同上 |
| `exit_plan_mode` | 同上 |
| `schedule_create` | unevaluable (`SESSION_CREATE_SCHEMA` is not a static local or imported value) |
| `schedule_edit` | 同上 |
| `schedule_view` | 同上 |
| `schedule_list` | unevaluable (`TARGET_SCHEMA` is not a static local or imported value) |
| `terminal_send` | unevaluable (`SESSION_STATUS_SCHEMA` is not defined) |

前 4 条是 DS Bot 用模板/循环注册的工具（名字不是字面量），静态拿不到；后 5 条的 schema
由运行时值或再导出一层构造。这 9 条全部标 `null`，没有推断。

## 3. 人工核对的 5 条边

1. **`tool:web_search` → `tool:web_fetch`** — `exact` / `nested-field`
   `sources[].url -> url`（string → string）。搜索返回来源 URL，`web_fetch` 的唯一必填
   输入就是 URL；同名、同类型、同语义，是这套图里最可靠的一类边。
2. **`tool:write` → `tool:edit`** — `type-only` / `synonym`
   `path -> file_path`。write 返回刚写入文件的规范化路径，edit 需要目标文件路径；名字
   只是 `path` ⊂ `file_path` 的包含关系，所以降级为 type-only，但语义成立。
3. **`tool:grep` → `tool:read`** — `type-only` / `synonym`
   `matches[].path -> file_path`。grep 匹配结果带文件路径，read 按路径读文件；需要调用方
   逐个取元素（`fromArrayElement=true`）。
4. **`tool:glob` → `tool:grep`** — `type-only` / `synonym`
   `paths[] -> path`。glob 找到的路径作为 grep 的搜索根（或逐个搜文件）。同样按元素迭代。
5. **`tool:read` → `tool:terminal_read`** — `exact` / `same-field`
   `offset -> offset`（number → number）。两者都是行偏移量；数值单位一致，但 read 的
   1-based 首行与 terminal 的 newest-relative 方向不同，是「同名同类型、语义相近」的弱边。

## 4. 假阳性

**type-only（按要求给出 2 条）：**

1. **`tool:bot_recall` → `tool:web_fetch`**（`whole-string`）。bot_recall 输出一整段
   记忆文本，web_fetch 的唯一必填 string 输入是 `url`，于是整段文字被当作 URL 接上。
   这正是 whole-string 规则的天然缺陷；已把该规则收紧为「目标只有一个必填 string 输入」，
   但无法根治。
2. **`tool:read` → `mcp:notion.notion-search`**（`synonym`）。`lines[].text` 与
   `query` 被同义词表判为同类（text ≈ query），于是一行文件内容被当作 Notion 语义搜索
   的查询词。名字相近 ≠ 语义相同。

**额外一条 exact 级假阳性（更值得警惕）：**

3. **`tool:read` → `tool:plugin_manager`**（`exact` / `same-field`，`offset -> offset`）。
   read 的 offset 是「从第几行开始读」，plugin_manager 的 offset 是「配置目录分页偏移」。
   同名、同类型、完全无关。`tool:read.path -> mcp:github.get_file_contents.path` 也是同类
   （本地绝对路径 vs 仓库相对路径）。**`exact` 只证明结构吻合，不证明语义。**

## 5. `chain` 输出示例

```
$ node tools/cap.mjs chain read write
chain tool:read -> tool:write (1 hop(s), uses type-only)
  1. tool:read -> tool:write  [type-only]  lines[].text -> content (string)

$ node tools/cap.mjs chain edit glob
chain tool:edit -> tool:glob (1 hop(s), exact)
  1. tool:edit -> tool:glob  [exact]  path -> path (string)

$ node tools/cap.mjs chain web_search read
chain tool:web_search -> tool:read (2 hop(s), uses type-only)
  1. tool:web_search -> tool:save_capability  [exact]  content -> content (string)
  2. tool:save_capability -> tool:read  [type-only]  whole output -> file_path (string)
```

第三条是刻意留下的：BFS 只保证 schema 接得上，`web_search → save_capability → read`
在语义上毫无意义。`chain` 先只走 exact 边，找不到才退回 type-only 并明确标注；返回的是
**假设**，不是计划。

## 6. 还差什么（离「真能自动编排」）

1. **MCP 侧全黑。** 122 条 MCP 工具没有输出 schema，只能当消费端。要补，只能调用
   server 的 `tools/list`（有副作用、需要网络）或读连接器元数据——本任务约束下不能做。
2. **读完文件不等于有「内容」字段。** `read` 的输出是 `object{path,offset,totalLines,lines[]}`，
   没有整文件字符串；所以 `read → write` 只能靠 `lines[].text` 逐元素拼。更常见的是工具
   输出结构与下一工具的输入结构根本不同构（列表 vs 单个对象、包裹层不同）。
3. **只做类型，不做语义。** 没有用 `description` 过滤（例如「read 读取文件」→「write 写入
   文件」），也没有参数含义校验。要减少假阳性，下一步应该给工具打「输入/输出语义标签」
   （path / text / url / query / id…），并让边要求标签一致，而不只是名字相同。
4. **边没有方向性以外的约束。** 没有 required/optional 的链式推理、没有「一次调用产出
   多个值分别喂给多个下游」的 fan-out、没有循环、没有迭代次数，也没有成本/副作用门禁
   （`chain` 可能给你一条途经 destructive 工具的路）。
5. **9 个内置工具静态导不出**（DS Bot 模板注册、schedule 的运行时 schema）。要补就得在
   宿主里抓一次真实 `ToolDefinition`（只读 inspect 目前不暴露 output），或在 CI 里跑一次
   反射采集。
6. **图不区分版本/配置。** 输出 schema 随插件配置变化（例如 sandbox 字段、`background`
   开关），当前是「此刻安装状态」的快照；升级 Harness 后必须重跑两个生成器。
7. **没有验证闭环。** 没有「按这条链实际跑一次并检查结果」的执行器，也没有对边的自动
   抽样验证；人工核对仍是唯一精度来源。
