# 降噪 + 必填完整性（组合层 v3）报告

对象：`learn/capabilities`，Harness 0.2.2-rc.5，223 条能力。
对照版本：v2 = 2170 边（exact 148 / semantic 1237 / type-only 785）。

## 1. 边统计对比

| 版本 | 总数 | exact | semantic | type-only |
|---|---|---|---|---|
| v2 | 2170 | 148 | 1237 | 785 |
| **v3** | **1388** | **111** | **489** | **788** |
| 变化 | −782 | −37 | −748 | +3 |

v3 的 basis 构成：`field+tag` 111、`tag` 281、`root-tag` 208、`whole-string` 774、
`name-only` 14。semantic 从 1237 掉到 489（−748），主要就是 name/id 不再生成
semantic；exact 也少了 37 条，因为嵌套标识符（`image.name`、`job.id`）不再和顶层同名字段
匹配。

## 2. name/id 降级：选了“消失”，不是“降 type-only”

规则：

- `name`、`id` 两个标签**只允许 exact**，语义边一律不生成。
- 而且 exact 还要求**完整字段路径一致**：`job.id` ≠ `id`，`image.name` ≠ `name`。
  只有像 `terminal_open.sessionId → terminal_close.sessionId` 这样同路径、同类型、
  同标签的才保留。

为什么选“消失”而不是降 type-only：type-only 的定义是“类型对得上、但标签缺失或不一致”。
这里标签是**相等**的，只是域不同；把它塞进 type-only 等于把“已知不可迁移”写成“仅类型相符”，
`--loose` 一开就会重新放出这些噪声，违背降噪目的。既然规则已经判定它不可用，就不建边。

结果：v2 里依赖 `name` 的 657 条 semantic 边和依赖 `id` 的 113 条 semantic 边不再出现
（部分 pair 因为还有别的标签映射而保留，所以 semantic 净减 748 而不是 770）。

## 3. `job_kill → request_connector` 前后

v2：

```
tool:job_kill -> tool:request_connector  [exact]  job.id (id) -> id (id)
```

v3：**该边不存在**（`job.id` 与顶层 `id` 路径不同；name/id 不再产生 semantic，也不降 type-only）。

同类修复：`read_image → mcp:github.create_repository`（`image.name → name`）也消失了。

## 4. 必填完整性设计

对 chain 的每一跳 `A -> B`，取 B 的 `inputSchema.required`：

- **filled**：这一跳的边提供了该字段。edge 记录里新增 `provides`（该边能填的全部字段，
  不只是最强的 3 条 mapping），避免因为展示截断误判。
- **defaulted**：schema 里该字段有 `default`、`const`，或单值 `enum`（固定值）。
- **missing**：以上都不是。
- 目标没有 input schema（例如 MCP server 容器）时记 `unknown`，不阻塞、但不谎称为 complete。
- **起点工具**的必填输入视为用户提供：chain 开头打一行
  `start: tool:read required=[file_path] (user-provided)`，不计 missing。

一跳有 missing 即 `incomplete`：默认不进入安全 chain；`--allow-incomplete` 放行，并逐跳列出
`required: filled=[...] missing=[...]`，末尾再给一条 WARNING。

## 5. 验收结果

**(1) 统计** 见 §1。

**(2) `job_kill → request_connector`** 见 §3：`[exact] job.id -> id` → 消失。

**(3) `chain read write`** 不再一句话通过：

```
$ cap.mjs chain read write
no safe path tool:read -> tool:write within 4 hops.
  a path exists only by leaving required fields unfilled; rerun with --allow-incomplete to see it

$ cap.mjs chain read write --allow-incomplete
chain tool:read -> tool:write (1 hop(s), safe mode)
  start: tool:read required=[file_path] (user-provided)
  1. tool:read -> tool:write  [semantic]  sideEffects=local-write  path (path) -> file_path (path)
     required: filled=[file_path] missing=[content] (incomplete)

WARNING: 1 hop(s) leave required fields unfilled (allowed by --allow-incomplete).
```

`write` 缺 `content`；这条链只补上了 `file_path`，所以在安全模式下被拒。

**(4) `chain web_search web_fetch`** 仍合法，required 全满足：

```
chain tool:web_search -> tool:web_fetch (1 hop(s), safe mode)
  start: tool:web_search required=[queries] (user-provided)
  1. tool:web_search -> tool:web_fetch  [exact]  sideEffects=network  sources[].url (url) -> url (url)
     required: filled=[url] missing=[] (complete)
note: 1 hop(s) are network calls; every hop above is annotated.
```

**(5) 门禁回归**：destructive 拦截仍然生效；但注意它和必填检查是**两道独立门禁**。

```
$ cap.mjs chain terminal_open tool:delete_capability
no safe path ... a path exists only through a destructive tool; rerun with --allow-destructive ...

$ cap.mjs chain terminal_open tool:delete_capability --allow-destructive
chain tool:terminal_open -> tool:delete_capability (1 hop(s), safe mode)
  1. tool:terminal_open -> tool:delete_capability  [exact]  sideEffects=destructive  name (name) -> name (name)
     required: filled=[name] missing=[] (complete)
```

`--allow-destructive` 能放行（这条链必填字段是满的）。而上一版用来演示的
`chain edit mcp:github.delete_file`，现在即使加了 `--allow-destructive` 仍会被拒——因为
delete_file 还缺 `owner/repo/message/branch`，属于必填不完整：

```
$ cap.mjs chain edit mcp:github.delete_file --allow-destructive
no safe path ... a path exists only by leaving required fields unfilled; rerun with --allow-incomplete ...

$ cap.mjs chain edit mcp:github.delete_file --allow-destructive --allow-incomplete
chain tool:edit -> mcp:github.delete_file (1 hop(s), safe mode)
  1. tool:edit -> mcp:github.delete_file  [exact]  sideEffects=destructive  path (path) -> path (path)
     required: filled=[path] missing=[owner, repo, message, branch] (incomplete)
```

这是任务二第 3 条带来的刻意收紧：destructive 门禁没有变化，是“必填完整性”这第二道门禁
叠加了。要用旧演示路径，两个标志都需要显式给出。

**(6) 确定性**：两次生成 `capabilities.json` sha256 `D3493978…3C575F`（未变，本轮没有新增能力字段）、
`edges.json` sha256 `5326200557FE3C17435DD5B46CBCCD3C52A35AF4C22E2195A9C160EC1A263EC8`，均一致。

**(7) 曾被判“不能”的 5 条边，降噪后**：

| 边 | v2 结论 | v3 状态 |
|---|---|---|
| `read_image → github.create_repository`（image.name→name） | 不能 | **消失**（嵌套 name 不与顶层 name 匹配） |
| `job_kill → request_connector`（job.id→id） | 不能 | **消失**（同上） |
| `edit → glob`（path→path） | 说不准 | 仍 exact（作用域问题，见 §6） |
| `read → github.get_file_contents`（path→path） | 不能 | 仍 exact（本地绝对路径 vs 仓库相对路径） |
| `grep → github.create_or_update_file`（matches[].path→path） | 不能 | 仍 exact（同上，且按元素） |

也就是：2 条消失，3 条**没有被正确标注**，仍是 exact 假阳性。原因不是标签类型，而是作用域。

## 6. 还剩哪些系统性噪声

1. **作用域（scope）仍未建模**：`path`/`id`/`name` 在本地文件系统、Git 仓库、Notion 工作区、
   Bot 团队里是不同命名空间。3 条残留的 exact 假阳性全部是 `path` 跨域。下一步标签应是
   `(tag, scope)`，例如 `path:local` / `path:repo`、`id:job` / `id:connector`。工具来源
   （本地 fs 工具 / github MCP / notion MCP）能直接推出一半 scope。
2. **同名的顶层 `name`/`id` 仍会 exact**：例如 `terminal_open.name → notion-create-view.name`，
   按“字段名+类型+标签三者相同”的定义它是 exact，但跨域。要么加 scope，要么把 name/id
   降成“仅同工具家族内可迁移”。
3. **whole-string 774 条 type-only** 是 `--loose` 的噪声池：任意字符串 → 唯一必填 string 输入。
4. **root-tag 208 条 semantic** 把“整个输出是一个 text/path/url”直接接到一个字段，没有
   检查目标还缺什么；必填门禁只是在 chain 阶段拦，图里仍然存在。
5. **default 判定是语法层的**：只看 `default`/`const`/单值 enum；框架注入的默认值（例如
   运行时补的 `limit`）在 schema 里没有写出来，会被算作 missing。这是保守方向，可以接受但会
   误伤。
6. **MCP 输出 schema 仍全空**，122 条只能当消费端；`sideEffects` 对 MCP 仍是名字启发式。

## 7. 其它行为说明

- `compose` / `inputs` 不做必填检查，仍列出全部边；必填门禁只作用于 `chain`。
- `chain` 的搜索顺序不变：先 exact 再 semantic（不混），找不到再按标志提示原因。
- 223 条能力 id、字段均未变；本轮没有新增能力字段，`capabilities.json` 内容未变
  （sha256 与 v2 相同），变化的只有 `edges.json`（新增 `provides`、新格式版本 3）和 `cap.mjs`。
