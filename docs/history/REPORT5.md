# 造桥 MVP 报告（组合层 v5）

对象：`learn/capabilities`，Harness 0.2.2-rc.5，v4 台账（81 clean 边 / 1133 type-only）。
本轮不改能力与边；只做缺口分析、三个数据桥、一个编排配方。

## 1. 缺口统计

`bridges/gap-analysis.mjs` 的筛选口径：

- 只看**必填**输入（选填字段被桥填上也不会让链可执行）；
- 排除已由 clean 边提供的字段（`edges.json.provides`），所以「已经连上 file_path、但
  还缺 content」的配对仍会被算进来；
- 计数单位是 distinct (producer, consumer) 工具对。

产出（`bridges/gaps.json`）：68 个候选桥类。Top 5：

| # | 桥 | 覆盖工具对 | 说明 |
|---|---|---|---|
| 1 | `join-lines`（array<{number,text}> → string） | 2 | 让 `read` 能喂 `write`/`pwsh`；canonical `read→write` 的唯一通路 |
| 2 | `path-scope-map`（local-file/dir → repo-file/dir） | 26 | 同时清掉 36 条现有 type-only 边 |
| 3 | `text-to-file-content`（text/content/code 互转） | 22 | 清掉 3 条 type-only 边；修 EOL/尾换行/BOM |
| 4 | `serialize-json`（object → string） | 9 | 结构化输出 → 文本字段 |
| 5 | `join-string-array`（string[] → string） | 10 | 路径/标签列表 → 单串 |

其余较大的类别是 whole-string 家族（text→id 70、text→name 48、text→path 16、
text→query 15……）与 policy 型 `text-scope-adapter`。完整 12 条见 `BRIDGE-GAPS.md`。

**为什么没按最大数字挑桥**：`whole-string→id/name` 合计 460 对，是所有类别里最大的，
但把任意文本当 id/name 是语义谎言，明确列为 anti-bridge、不实现。优先级 = 覆盖 × 实际用途。

## 2. 三个数据桥

只做纯函数、无 Cordis、可独立运行，放在 `bridges/`：

| 桥 | 导出 | CLI | 说明 |
|---|---|---|---|
| `join-lines.mjs` | `joinLines(lines, {eol, trailingNewline})`, `readLinesFromText(text)` | `--from-file <p> [--eol lf|crlf] [--trailing-newline] [--out <p>]` 或 stdin JSON | read 的 `lines[]` → 整段文本；明确承认拿不回 CRLF/尾换行 |
| `text-to-file-content.mjs` | `toFileContent(text, {eol, finalNewline, stripBom})` | stdin → stdout，`--eol`、`--final-newline`、`--strip-bom`、`--write <p>` | 文本 → write 需要的 content，处理 EOL/尾换行/BOM |
| `path-scope-map.mjs` | `toRepoPath(local, {root, kind})`, `fromRepoPath(repo, {root})`, `PathScopeError` | `--root <dir> [--dir] <paths...>`、`--from-repo <rel>`、`--json` | 本地绝对路径 → 仓库相对路径；越界/相对输入直接拒绝 |

单测：`bridges/test/*.test.mjs`，**32 项全过**（正常、空输入、单行、200k/300k 超长行、
CRLF、BOM、越界、相对路径、NUL、往返）。

## 3. 验收结果

`bridges/verify.mjs`（真文件、真字节）：

```
PASS join-lines reproduces a real file byte for byte — 266 lines, 10252 bytes, identical
PASS text-to-file-content round trips through a utf8 file — 10252 bytes identical after write+read
PASS text-to-file-content converts LF to CRLF and back — 266 CRLF breaks, reversible
PASS path-scope-map maps real ledger paths and rejects an outside one — 4 files + 1 dir mapped, outside rejected
```

- **join-lines**：取 `lib/semantics.mjs`（266 行、10252 字节、LF、以换行结尾）。按 read
  语义切行（去终止符、不产生额外空行）→ 桥拼接（LF + 尾换行）→ **与原文逐字节相等**。
  边界说明：read 本身丢终止符，所以只有「LF + 已知结尾」才能复现；CRLF 文件需显式 `--eol crlf`，
  尾换行需显式开启，否则差一个 `\n`——这是语义上的信息丢失，不是桥的 bug。
- **text-to-file-content**：同一内容归一化后写盘再读回，**逐字节相等**；LF↔CRLF 往返也相等。
- **path-scope-map** 5 个真实样例：

  ```
  ...\capabilities\capabilities.json -> capabilities.json (file)
  ...\capabilities\lib\semantics.mjs -> lib/semantics.mjs (file)
  ...\capabilities\bridges -> bridges (dir)
  ...\capabilities\..\outside.txt -> REJECT outside-root
  ```

  规则：必须绝对路径、必须在 root 内、转 POSIX 分隔符、保留大小写；`..` 越界与相对路径一律拒绝。
  CLI `--from-file ... --out` 的产物与源文件 sha256 一致（`F5885AB9…`）。

## 4. 桥加进图后的测算

口径（`gaps.json`）：

- `cleanedTypeOnlyEdges`：现有 type-only 边中，只差这个桥就能变成 exact/semantic 的条数；
- `completablePairs`：三个桥合起来能把**所有**缺失必填字段补齐的 (producer, consumer) 对；
- 去重后按「连通工具对」计。

结果：

| 项 | 数量 |
|---|---|
| 现有 clean 边（exact+semantic） | 81 |
| `path-scope-map` 清掉的 type-only 边 | 36 |
| `text-to-file-content` 清掉的 type-only 边 | 3 |
| 三个桥合计变成「必填齐全」的新配对 | 12 |
| 去重后 clean connections | **130**（81+36+3+12=132，重叠 2） |

> **更正（评审 P0-1）**：本表初版写作「6 / 124」。原因是 `path-scope-map` 的候选 id 带
> 作用域前缀（`path-scope-map:local-file->repo-file`），而覆盖率判断用裸族名
> `IMPLEMENTED.has(id)`，永远 miss，导致该桥贡献的 6 个必填齐全配对未被计入。
> 现已把聚合边界统一为族名（前缀仅用于展示），实测为 **12 / 130**。

`chain read write` 通过桥的路径是：read.lines →(join-lines)→ content →(补齐)→ write，
即「81 → 130」里的 `tool:read->tool:write` 这一对。注意：桥作为新节点会让图多出两跳
（A→bridge、bridge→B），所以若按原始边条数算会接近翻倍；这里报的是**连通对**，不是边条数。

## 5. 下一个真瓶颈

1. **编排层缺失**：`read→write` 一类要「读→变换→写」，图只能表达两两对接。需要 runs /
   bindings 的概念（谁提供 owner/repo/branch，谁做校验），否则 recipe 永远是文档。
2. **参数注入**：`owner`、`repo`、`branch`、`message` 是部署常量，不在图里；没有「常量节点」
   或「配置绑定」，组合器就算接上 path 和 content 也执行不了。
3. **whole-string 家族仍是最大池**（id/name 460、query 15、path 16）。它们的正确解法不是桥，
   而是**从文本中抽取结构化值**（LLM/正则），属于语义抽取层，不是纯函数。
4. **scope 越界的信任决策**：`text@session → text@repo` 一类不是变换，是策略；需要显式
   approval，不能做成 bridge。
5. **验证闭环**：桥有单测和字节比对，但「按链实跑并核对结果」的执行器还没有；recipe 里
   的 verify/rollback 仍是人工步骤。
6. **MCP 输出 schema 仍空**：122 条 MCP 只能当消费端，桥只能帮它们「收」，不能帮它们「给」。
