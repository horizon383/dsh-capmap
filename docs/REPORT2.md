# 语义标签 + 副作用门禁（组合层 v2）报告

对象：`learn/capabilities`，Harness 0.2.2-rc.5，223 条能力。
对照版本：v1 = 1484 边（exact 164 / type-only 1320）。

## 1. 交付物

| 文件 | 变化 |
|---|---|
| `lib/semantics.mjs` | 新增：受控词表 + 打标规则（字段名/描述 → 工具描述 → JSON 形状 → unlabeled） |
| `capabilities.json` | 223 条 id 不变，每条追加 `semantics{input,output}`；stats 增加语义标签统计 |
| `capabilities.md` | 新增 “Semantic tags” 一节；表头不变 |
| `edges.json` | 格式 `dsh-composition-edges/2`：exact / semantic / type-only 三级 |
| `tools/edges.mjs` | 用标签重写建边规则 |
| `tools/cap.mjs` | `chain` 默认安全模式，新增 `--loose` / `--allow-destructive`；compose/inputs 继续可用（见 §7） |
| `README.md` | 新增语义标签、边定义、假阳性、门禁用法 |

确定性：两次生成 `capabilities.json` sha256 `D34939789A…3C575F`，`edges.json`
`AFAE41EAD0F19505B07B5E07D4FCC5B7926AC508A26C05A803BD9FE71C105BE2`，均一致；
`scan --check` 通过。

## 2. 边统计对比

| 版本 | 总数 | exact | semantic | type-only |
|---|---|---|---|---|
| v1（结构） | 1484 | 164 | — | 1320 |
| v2（语义 + 门禁） | **2170** | **148** | **1237** | **785** |

v2 内部构成（`byBasis`）：

- exact：`field+tag` 148
- semantic：`tag` 1029 + `root-tag` 208
- type-only：`whole-string` 774 + `name-only` 11

解释：

- exact 减少 16 条，都是“同名同类型但标签不一致”被降级（例如 offset/cursor）。
- 原来 1320 条 type-only 里的同义词边被 semantic 取代；whole-string 边仍在，但不再进 `chain`。
- semantic 里有 53 %（657/1237）是 `name` 标签（终端名、技能名、仓库名、Bot 名互串），
  这是下一个瓶颈（见 §6）。

## 3. `read -> plugin_manager` 那条假阳性怎么变了

v1：

```
tool:read -> tool:plugin_manager  [exact]  offset(number) -> offset(number)
```

v2：

```
tool:read -> tool:plugin_manager  [type-only / name-only]
  offset(offset) -> offset(cursor)
```

原因：`plugin_manager` 的 `offset` 描述是 “Zero-based directory offset”（配合 `limit`
翻页），语义是**分页游标**，因此打 `cursor`；`read` 的 `offset` 是“1-based first line”，
打 `offset`。同名同类型但标签不同 → 降级为 type-only；type-only 默认不参与 `chain`。
另外我规定 `offset/cursor/count/json/none` 这类**形状/数量标签不能生成 semantic 边**
（“一个数字是数量”不说明数的是什么），否则 `read.totalLines -> plugin_manager.limit`
会以 `count` 名义复活。

注意：`chain read plugin_manager` 仍能找到 **2 跳**路径（`read -> job_kill -> plugin_manager`，
text→reason、id→target）。这说明“单边降级”不等于“不可达”，语义正确性只能靠更细的标签
（§6），这是有意保留的诚实结果。

## 4. 抽查 10 条 exact 边

| # | 边 | 映射 | 结论 | 理由 |
|---|---|---|---|---|
| 1 | `edit -> glob` | path → path | **说不准** | `edit` 返回**文件**路径；`glob` 的 `path` 是搜索根目录。传文件路径给 glob 通常搜不到东西，机械可调用但无意义。 |
| 2 | `read -> mcp:github.get_file_contents` | path → path | **不能** | 本地绝对路径 vs 仓库相对路径，作用域不同。 |
| 3 | `grep -> mcp:github.create_or_update_file` | matches[].path → path | **不能** | 同上，且是搜索命中的本地路径（按元素迭代）。 |
| 4 | `read_image -> mcp:github.create_repository` | image.name → name | **不能** | 图片文件名当仓库名。 |
| 5 | `terminal_open -> terminal_close` | sessionId → sessionId | **能** | 同一终端会话 id，名称/类型/标签/作用域都一致。 |
| 6 | `job_kill -> request_connector` | job.id → id | **不能** | 后台任务 id ≠ 连接器 id，作用域不同。 |
| 7 | `job_output -> terminal_send` | text → text | **能** | 后台任务输出可以直接作为终端输入发送（值层面成立，只是语义上是回显）。 |
| 8 | `web_search -> web_fetch` | sources[].url → url | **能** | 搜索结果 URL 喂给抓取工具，最可靠的一类。 |
| 9 | `skill -> write` | content → content | **说不准** | 技能正文（instructions）当文件内容写盘，机械成立、意图存疑。 |
| 10 | `read -> bot_remember` | lines[].text → text | **说不准** | 某一行文件内容当记忆文本，值合法但意图不明。 |

结论：10 条里 **能 3 / 不能 4 / 说不准 3**。exact 只保证“同名同类型同标签”，
**作用域（scope）** 才是剩下的主要误报来源（本地路径 vs 仓库路径、job id vs connector id、
终端名 vs 仓库名）。

## 5. 门禁演示

安全模式拒绝 destructive 目标：

```
$ cap.mjs chain edit mcp:github.delete_file
no safe path tool:edit -> mcp:github.delete_file within 4 hops.
  a path exists only through a destructive tool; rerun with --allow-destructive to see it

$ cap.mjs chain edit mcp:github.delete_file --allow-destructive
chain tool:edit -> mcp:github.delete_file (1 hop(s), safe mode)
  1. tool:edit -> mcp:github.delete_file  [exact]  sideEffects=destructive  path (path) -> path (path)
```

spend 途经时放行但警告：

```
$ cap.mjs chain read mcp:notion.notion-spawn-session
chain tool:read -> mcp:notion.notion-spawn-session (1 hop(s), safe mode)
  1. tool:read -> mcp:notion.notion-spawn-session  [semantic]  sideEffects=spend  lines[].text (text) -> initial_message (text)

WARNING: this path passes through spend tools: mcp:notion.notion-spawn-session
```

network 每跳标注（并给出汇总行）：

```
$ cap.mjs chain web_search web_fetch
chain tool:web_search -> tool:web_fetch (1 hop(s), safe mode)
  1. tool:web_search -> tool:web_fetch  [exact]  sideEffects=network  sources[].url (url) -> url (url)
note: 1 hop(s) are network calls; every hop above is annotated.
```

旧假阳性现在被拒：

```
$ cap.mjs chain bot_recall web_fetch
no safe path tool:bot_recall -> tool:web_fetch within 4 hops.
  a path exists only if type-only edges are allowed; rerun with --loose
```

`read write` 的对比：

```
v1: chain tool:read -> tool:write (1 hop, type-only)  lines[].text -> content
v2: chain tool:read -> tool:write (1 hop, safe mode)  [semantic] path -> file_path
```

v2 不再走“文件某一行文本当文件内容”的 type-only 映射；能走通是因为 `read.path` 和
`write.file_path` 同为 `path` 标签、类型相同，属于任务定义的 semantic 边。`--loose`
输出与默认相同（说明这条链完全不依赖 type-only）。若希望更严，可以下一步加
“目标必填字段是否被填满”的检查（§6）。

## 6. 下一个真瓶颈

1. **作用域（scope）缺失。** 同一个 `path`/`id`/`name` 在本地文件系统、Git 仓库、Notion
   工作区、Bot 团队里是不同命名空间。10 条 exact 里 4 条“不能”全部源于此。下一步应把标签
   从单维扩成 `(tag, scope)`：`path:local` / `path:repo` / `id:job` / `id:connector` /
   `name:terminal` / `name:repo`。scope 可由工具来源（本地 fs 工具 vs github MCP vs notion
   MCP）直接推导一半，另一端靠字段描述。
2. **必填字段完整性没有建模。** 一跳只传一个值，`write` 还缺 `content`；当前 `chain` 不检查
   “这一跳之后目标是否可执行”，所以 read→write 仍然“通”。真正的可执行链需要
   “目标必填字段集合 ⊆ 已提供值”的判断。
3. **`name`/`id` 语义边占比过高。** semantic 1237 条里 657 条是 `name`，跨域严重；
   在 scope 落地前，把 `name`/`id` 降级为 exact-only 会更准（但会偏离当前“同标签即 semantic”的定义，
   需要你拍板）。
4. **whole-string 仍是噪声池。** 774 条 type-only 里绝大多数是它；`--loose` 一开就会放出
   大量“任意字符串当任意字符串字段”的边。
5. **MCP 输出 schema 仍全空。** 122 条 MCP 只能当消费端；要补必须问远端 server。
6. **没有执行与验证闭环。** 门禁只看声明式 `sideEffects`，没有按链路实跑、也没有对边做
   自动抽样验证；`sideEffects` 本身还是启发式（MCP 按名字猜）。

## 7. 行为变化（旧命令）

- `compose` / `inputs`：仍然输出该工具的出边/入边，但 `confidence` 现在只会是
  `exact` / `semantic` / `type-only`；`type-only` 不再代表“同义词”，而是“标签缺失或不一致”。
  默认展示仍然先 exact 再按 basis 汇总 type-only。
- `chain`：不再自动回退到 type-only（以前 exact 找不到就退），必须显式 `--loose`；
  同时新增 destructive 拦截。这是本次有意的收紧。
