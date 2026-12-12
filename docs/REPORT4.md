# 作用域（scope）报告（组合层 v4）

对象：`learn/capabilities`，Harness 0.2.2-rc.5，223 条能力。
对照版本：v3 = 1388 边（exact 111 / semantic 489 / type-only 788）。

## 1. scope 词表与推导规则

受控词表（`lib/semantics.mjs`）：

`local · repo · notion · memory · team · session · job · connector · external · unknown`

path/dir 的局部限定：`local-file · local-dir · repo-file · repo-dir`；
id 只在能确定域时才细分（`job / connector / session`），否则 `unknown`。

字段标签现在是 `{tag, scope}`，例如 `{"path","scope":"local-file"}`
（`capabilities.json` 的 `semantics.input.<field>` / `semantics.output.<field>`），
另外每条能力有一个 `semantics.scope`（工具自身命名空间）。

推导顺序：

1. **工具级 scope**（先定命名空间）：
   - MCP server：`github → repo`、`notion → notion`、其他 connector → `external`；
   - 包：`dsh-tool-fs(-search)/pwsh/working-directory/plugin-manager → local`、
     `dsh-terminal-panel/tool-schedule/tool-cordis/plan-mode/tool-present/tool-skill/tool-todo/context-aging → session`、
     `dsh-tool-web/mcp-resources → external`、`dsh-tool-jobs → job`；
   - `ds-bot`：memory 类（`bot_*`）→ memory，团队类（`delegate_work/list_bots/...`）→ team，
     邮件/浏览器/连接器 → external，提问/视图/会话类 → session，密钥 → local；
   - 其余 → `unknown`。
2. **字段级细化**（标签已由上一层的 tag 规则得出）：
   - `path`/`dir`：工具 scope 为 local/session → `local-*`；repo → `repo-*`；
     名字或描述里出现 directory/folder/root/cwd/workdir/search in → `*-dir`，否则 `*-file`；
   - `id`：工具 scope 是 job/connector/session 才取该值，否则 `unknown`；
   - 其他标签沿用工具 scope。
3. 推不出就 `unknown`，不猜。

## 2. scope 覆盖率

| 对象 | 已定 scope | 总数 | 覆盖率 |
|---|---|---|---|
| 工具 + MCP | 192 | 192 | **100 %** |
| 全部能力（含插件/技能/preset） | 193 | 223 | 86.5 %（其余是无字段的插件/技能/preset） |
| 输入字段 | 797 | 856 | **93.1 %** |
| 输出字段 | 103 | 103 | **100 %** |

scope 分布（字段计数）：repo 232、notion 341、session 109、external 59、team 50、
local 53、memory 17、job 11、local-file 10、local-dir 9、repo-file 7、repo-dir 2、
unknown 59。

## 3. 边统计对比

| 版本 | 总数 | exact | semantic | type-only | scopeUnknown |
|---|---|---|---|---|---|
| v3 | 1388 | 111 | 489 | 788 | — |
| **v4** | **1214** | **13** | **68** | **1133** | **83** |

exact 从 111 掉到 13、semantic 从 489 掉到 68：跨域的同名/同标签边被降级为 type-only。
这不是“误杀”统计错误，而是 scope 收紧后的必然结果——之前那些 exact 大多正是
`path`/`name`/`text` 跨域边。代价是 type-only 涨到 1133（93 %），需要 `--loose` 才能用。

## 4. 三条目标假阳性

| 边 | v3 | v4 | 说明 |
|---|---|---|---|
| `read → github.get_file_contents`（path→path） | exact | **type-only** | `path@local-file → path@repo-dir`，作用域不同 |
| `grep → github.create_or_update_file`（matches[].path→path） | exact | **type-only** | `path@local-file → path@repo-file` |
| `edit → glob`（path→path） | exact | **type-only** | `path@local-file → path@local-dir`，file vs dir |

合法边没被误杀：`web_search → web_fetch` 仍是 **exact**
（`sources[].url url@external → url url@external`），`chain web_search web_fetch` 仍通过。
`read → write` 仍是 **semantic**（`path@local-file → file_path path@local-file`）。

## 5. 8 条 exact 抽查

v4 只剩 13 条 exact（7 组不同映射），抽 8 条：

| # | 边 | 映射 | 结论 | 理由 |
|---|---|---|---|---|
| 1 | `terminal_open → terminal_close` | sessionId id@session | **能** | 同一终端会话 id |
| 2 | `terminal_close → terminal_send` | sessionId id@session | **能** | 值层面是同一会话；顺序上先关后发不合理，但值正确 |
| 3 | `terminal_open → terminal_read` | sessionId id@session | **能** | 同上 |
| 4 | `terminal_read → terminal_send` | text text@session | **能** | 终端输出可直接作为终端输入 |
| 5 | `user_terminal_read → terminal_send` | text text@session | **能** | 用户终端屏幕文本 → 终端输入 |
| 6 | `web_search → web_fetch` | sources[].url url@external | **能** | 搜索结果 URL → 抓取 URL |
| 7 | `working_directory → terminal_open` | cwd dir@local-dir | **能** | 同一个本地工作目录 |
| 8 | `skill → terminal_open` | name name@session | **不能** | 技能名 ≠ 终端名；两者碰巧都在 session 域 |

结论：8 条里 **能 7 / 不能 1**（v3 是 3 能 / 4 不能 / 3 说不准）。残留的 1 条是
scope 粒度不够：session 域里还混着“技能名”和“终端名”。

## 6. 门禁与必填回归

必填完整性仍生效（`chain read write` 被拦）：

```
$ cap.mjs chain read write
no safe path tool:read -> tool:write within 4 hops.
  a path exists only by leaving required fields unfilled; rerun with --allow-incomplete to see it

$ cap.mjs chain read write --allow-incomplete
  1. tool:read -> tool:write  [semantic]  sideEffects=local-write  path (path@local-file) -> file_path (path@local-file)
     required: filled=[file_path] missing=[content] (incomplete)
```

`chain web_search web_fetch`：`required: filled=[url] missing=[] (complete)`。

destructive 门禁仍生效。当前所有 destructive 目标也都不完整且是跨域边，所以需要逐个开闸，
这反而能证明两道门禁是独立的：

```
$ cap.mjs chain edit mcp:github.delete_file
no safe path ... a path exists only with all three restrictions waived: --loose --allow-destructive --allow-incomplete

$ cap.mjs chain edit mcp:github.delete_file --loose --allow-incomplete
no safe path ... a path exists only through a destructive tool; rerun with --allow-destructive to see it

$ cap.mjs chain edit mcp:github.delete_file --loose --allow-incomplete --allow-destructive
chain tool:edit -> mcp:github.delete_file (1 hop(s), --loose)
  1. tool:edit -> mcp:github.delete_file  [type-only]  sideEffects=destructive  path (path@local-file) -> path (path@repo-file)
     required: filled=[path] missing=[owner, repo, message, branch] (incomplete)
```

## 7. 确定性

两次生成 sha256 一致：

- `capabilities.json` `A7B5A8B0891370745282AB316653100113DDFF4BB2B6A08E8FA8494E5CC66500`
- `edges.json` `E715628949FA2470455218D2445F2397A4A82C15335C146BC4D55DF05B69AA6B`

223 条 id 未变；只给 `semantics` 的值从 tag 字符串改成 `{tag, scope}`，并追加了
`semantics.scope`、`stats.semantics.scopes/byScope`。

## 8. 还剩什么

1. **scope 粒度到域为止，域内还会撞名**：`skill → terminal_open`（都是 session 的 `name`）。
   下一步需要二级命名空间（skill-name / terminal-name / session-id），或者给 `name` 再细分
   `name:terminal`、`name:skill`。
2. **id 字段 59 个 unknown**：只有 job/connector/session 能确定域，其他 id（capability id、
   goal id 等）全 unknown，导致相关边只能 type-only。这是保守的代价。
3. **跨域合法流被一并挡掉**：本地文件 → 仓库文件本来需要一次“路径映射/上传”，现在没有
   这种 bridge 节点，只能 `--loose`。真正的编排层需要 bridge（例如 `read → github.create_or_update_file`
   中间其实缺一个“读取内容并上传”的动作）。
4. **type-only 占 93 %**：`--loose` 基本不可用；whole-string 仍是噪声池。若要让 `--loose`
   有意义，需要给 type-only 再分层（scope-different vs whole-string vs name-only）。
5. **必填检查是语法层的**：运行时注入的默认值仍会被算 missing；bridge 概念也缺失。
6. **MCP 输出 schema 仍全空**，122 条只能当消费端；MCP 的 sideEffects 仍是名字启发式。
