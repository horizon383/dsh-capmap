# 执行器 MVP 报告（组合层 v6）

对象：`learn/capabilities`，v5 台账 + 3 个数据桥。
本轮新增：链式 spec、离线执行器、recipe 渲染器、三个真实 spec、三份 recipe。

## 1. 设计取舍：为什么执行器不能直接调工具

DSH 的 tool 只能由 agent 按 `agent/pre-step` 生命周期调用；脚本没有 `ctx.tools`，
也无法安全地伪造一次 tool call（拿不到 agent 上下文、审批、会话日志）。所以执行器
不做「脚本跑整条链」，而是把一份 spec 拆成两个产物：

- **offline**：只有输入 / 纯数据桥 / 文件输出，`tools/run-spec.mjs` 真跑并断言；
- **agent**：含真实工具调用，`tools/render-recipe.mjs` 渲染成人/agent 可执行的 recipe，
  带参数占位、检查点、回滚，并在顶部标出 destructive / spend / network。

拒绝不是保守，而是诚实：脚本假装调用了工具、其实什么都没发生，比拒绝更糟。

## 2. Spec 格式

`chains/SPEC.md` 定义了 `dsh-chain-spec/1`：

- `nodes[]`：`input` / `bridge` / `output` / `tool` / `mcp`，每步带 `purpose`、
  `requires`（必填字段，抄自台账）、`input`（`node:` / `param:` / `first:node:` 引用）；
- `edges[]`：字段映射 + 桥名，供人读和渲染，与节点 `input` 必须一致；
- `params{}`：`required` / `description` / `example`，未解析的必填项会在 recipe 顶部列出；
- `asserts[]`：`exists` / `nonEmpty` / `equals` / `lineCount` / `bytesEqual` / `sha256Equal`
  （离线），`fileExists`（仅 agent）；
- `rollback[]`：`after` / `action` / `target` / `when` / `note`，由人执行，执行器只打印。

## 3. 三个 spec

| spec | mode | 组成 | 状态 |
|---|---|---|---|
| `local-roundtrip` | offline | input → read-lines → join-lines → text-to-file-content → output | **真跑通过** |
| `web-to-file` | agent | web_search → web_fetch → text-to-file-content → write | 仅渲染（要联网） |
| `local-to-repo` | agent | read → join → normalize → path-scope-map → get_file_contents → create_or_update_file | 仅渲染（要 GitHub） |

## 4. 验收结果

### 4.1 离线执行器真跑

```
chain local-roundtrip mode=offline
node source kind=input fixture=input.txt bytes=10252 sha256=f5885ab9…
node split kind=bridge bridge=read-lines out={lines}    split.lines items=266
node join kind=bridge bridge=join-lines out={text}      join.text bytes=10252 sha256=f5885ab9…
node normalize kind=bridge bridge=text-to-file-content out={content}
node write kind=output file=roundtrip.txt bytes=10252 sha256=f5885ab9…
assert after=split lineCount lines=266 PASS
assert after=join type=equals … PASS
assert after=normalize type=equals … PASS
assert after=write type=bytesEqual … PASS
assert after=write type=sha256Equal … PASS
RESULT PASS nodes=5 asserts=7
```

输出文件与 fixture 逐字节相等（sha256 `F5885AB9246411EBC672742D59D03866FFA1BE61B82467EC960C73AA217DDE6E`），
7 条断言全过，日志完整（每步输入摘要 → 输出摘要 → assert 结果）。

### 4.2 三份 recipe

`recipes/local-roundtrip.md`、`recipes/web-to-file.md`、`recipes/local-to-repo.md`。
人工检查：

- **参数**：`local-to-repo` 顶部列出 6 个必填常量（owner / repo / branch / message /
  file_path / root），其中四个发布常量按要求单独可见；`web-to-file` 列出 queries、file_path。
- **检查点可验证**：每步后面是「成功后检查」，例如 `map` 之后 `nonEmpty(map.repoPath)`、
  写入后 `bytesEqual`/`sha256Equal`；整链还有“再次 get_file_contents 对比字节”的验证段。
- **回滚**：`write` 后 delete-file（并注明只删自己创建的文件）；`local-to-repo` 有
  restore-file（用旧 sha 恢复）与 delete-branch-if-created（仅当本链创建了分支）。

### 4.3 门禁拒绝

`chains/examples/invalid-destructive.json`（read + delete_capability，mode=agent）：

```
$ node tools/run-spec.mjs chains/examples/invalid-destructive.json
REFUSED invalid-destructive:
  - mode is "agent"; only "offline" specs can run
  - node "read" is kind "tool" (tool:read); a script cannot call DSH tools
  - node "destroy" is kind "tool" (tool:delete_capability), sideEffects=destructive (approval-only); a script cannot call DSH tools
exit 2
```

渲染器对同一份 spec 会在顶部输出 `🛑 DESTRUCTIVE` 警告并点名第 2 步。

### 4.4 确定性

同一 spec 连跑两次（不同 `--out`），日志与产物哈希一致：

- `run1.log` = `run2.log` = `C9228F8BBCCB8E5F49A71075B67E128A62C25803A947E9FA14D135427E6F6553`
- `roundtrip.txt` 两次都等于 fixture 的 `F5885AB9…`
- 同一 spec 渲染两次，recipe 文件哈希一致。

## 5. 三个 spec 的可执行性评级

| spec | 评级 | 说明 |
|---|---|---|
| `local-roundtrip` | **A（完全可执行）** | 纯桥 + 文件，脚本可跑、可断言；已跑通 |
| `web-to-file` | **C（可编排，需联网）** | 每一步都能在 agent 里做，但网络结果不稳定；正文抽取需要人看质量 |
| `local-to-repo` | **C-（可编排，有阻塞项）** | 详见下节 |

## 6. `local-to-repo` 现在还不能执行的地方

1. **没有执行者**：本链是 agent 产物，没有 orchestrator 把 6 步串起来并注入参数；
   目前只能人/agent 照 recipe 手动走。
2. **常量不在图里**：owner / repo / branch / message / root 都是部署常量，spec 只能列出来，
   没有「绑定」机制，也没有从配置读取的来源。
3. **写内容可能失真**：`read` 返回的行不带终止符，`join-lines` 默认 LF + 尾换行；
   如果原文件是 CRLF、无尾换行或带 BOM，上传内容会与本地**不完全一致**。要字节级保真，
   需要一个读原始字节的工具/桥，现在没有。
4. **更新需要 sha**：`create_or_update_file` 更新已有文件必须带 sha，而 `check` 步骤的
   `get_file_contents` 输出 schema 在台账里是 `null`（MCP 输出不可静态导出），
   所以「有没有 sha、要不要走 create」这个分支只能由执行者读运行时结果决定。
5. **分支必须已存在**：spec 假定 branch 已存在；若不存在需要先 `create_branch`，
   而当前链没有这条分支，回滚里的 delete-branch 也只是人工步骤。
6. **权限与审批**：`mcp:github.*` 是 network 写操作，需要已连接的 GitHub connector 与
   相应仓库权限；审批策略未在 spec 中建模。
7. **回滚依赖人工**：restore 需要旧内容（check 只保留 sha），delete-branch 需要确认
   分支确由本链创建；没有自动 undo。

## 7. 下一个真瓶颈

1. **执行者（orchestrator）**：能读出 agent 工具结果的运行时值（sha、body）、按 spec
   注入参数、执行分支与回滚。这需要 DSH 侧的 run/step API，而不是更多 JSON。
2. **字节级读取**：`read` 会规范化行；要保真上传需要一个返回原始 bytes 的读取能力
   （或接受“内容规范化”并在 recipe 里声明）。
3. **分支与常量绑定**：owner/repo/branch/message 应从配置/仓库上下文解析，而不是手填。
4. **MCP 输出 schema**：台账里 122 条 MCP 输出全是 null，执行器只能靠运行时观察，
   这直接导致「有没有 sha」这类分支无法静态规划。
5. **审批建模**：destructive/spend 在在线执行时需要 approval 钩子，spec 目前只有静态警告。
