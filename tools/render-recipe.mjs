#!/usr/bin/env node
/**
 * Render an agent chain spec into a recipe a human or an agent can follow.
 *
 * It does not execute anything: it lists the tool calls, the parameter
 * placeholders, the success checks, the rollback, and — from the ledger's
 * sideEffects — the operations that need approval.
 *
 * Usage:
 *   node tools/render-recipe.mjs chains/local-to-repo.json [--out recipes/local-to-repo.md]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const LEDGER = path.join(ROOT, 'capabilities.json')

function parseArgs(argv) {
  const args = argv.slice(2)
  const positional = []
  const options = {}
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) options[args[i].slice(2)] = args[++i]
    else positional.push(args[i])
  }
  return { specPath: positional[0], options }
}

const RISK = { destructive: 4, spend: 3, network: 2, 'local-write': 1, read: 0, unknown: 1 }

function sideEffectsOf(entry) {
  return entry?.sideEffects ?? 'unknown'
}

function describeRef(ref) {
  if (typeof ref !== 'string') return `\`${JSON.stringify(ref)}\``
  if (ref.startsWith('param:')) return `常量 \`{{${ref.slice('param:'.length)}}}\``
  if (ref.startsWith('first:node:')) {
    const parts = ref.slice('first:node:'.length).split('.')
    const field = parts.pop()
    return `取 \`${parts.join('.')}\` 的第一个元素的 \`${field}\``
  }
  if (ref.startsWith('node:')) {
    const path = ref.slice('node:'.length)
    const id = path.split('.')[0]
    return `前序步骤 \`${id}\` 的 \`${path}\``
  }
  return `\`${ref}\``
}

function render(spec, ledger) {
  const byId = new Map(ledger.capabilities.map((entry) => [entry.id, entry]))
  const params = spec.params ?? {}
  const missing = Object.entries(params)
    .filter(([, value]) => value.required && !('value' in value) && !('default' in value))
    .map(([name]) => name)

  const toolNodes = (spec.nodes ?? []).filter((node) => node.kind === 'tool' || node.kind === 'mcp')
  const effects = toolNodes.map((node) => ({ node, effect: sideEffectsOf(byId.get(node.tool)) }))
  const unregistered = effects.filter(({ effect }) => !Object.hasOwn(RISK, effect))
  if (unregistered.length) {
    const list = [...new Set(unregistered.map(({ node, effect }) => `${node.tool} (sideEffects=${effect})`))]
    throw new Error(
      `unregistered sideEffects ${list.join(', ')}; register the value in the risk table of tools/render-recipe.mjs, or fix capabilities.json`,
    )
  }
  const worst = effects.reduce((rank, item) => Math.max(rank, RISK[item.effect]), 0)

  const lines = []
  lines.push(`# ${spec.title ?? spec.name}`)
  lines.push('')
  lines.push(`> 由 \`tools/render-recipe.mjs\` 从 \`chains/${spec.name}.json\` 生成（mode: ${spec.mode}，${spec.nodes.length} 步）。执行者：agent 或人。`)
  lines.push('')
  if (spec.description) {
    lines.push(spec.description)
    lines.push('')
  }

  if (worst >= 4) {
    lines.push('> ## 🛑 DESTRUCTIVE：本链包含不可逆操作')
    lines.push('> ')
    lines.push('> 以下工具需要显式批准后才能执行；离线执行器会直接拒绝这类 spec。')
    for (const { node, effect } of effects.filter((item) => item.effect === 'destructive')) {
      lines.push(`> - 第 ${spec.nodes.indexOf(node) + 1} 步 \`${node.tool}\` — sideEffects=destructive`)
    }
    lines.push('')
  } else if (worst === 3) {
    lines.push('> ## ⚠️ SPEND：本链会消耗计量资源（另一 agent / 会话）')
    for (const { node } of effects.filter((item) => item.effect === 'spend')) {
      lines.push(`> - 第 ${spec.nodes.indexOf(node) + 1} 步 \`${node.tool}\``)
    }
    lines.push('')
  }
  if (effects.some((item) => item.effect === 'network')) {
    lines.push(`> 🌐 本链包含 ${effects.filter((item) => item.effect === 'network').length} 次网络调用（sideEffects=network，来自 capabilities.json）。`)
    lines.push('')
  }

  lines.push('## 执行前必须补的常量')
  lines.push('')
  if (missing.length === 0) {
    lines.push('无：所有必填常量都有值。')
  } else {
    for (const name of missing) {
      const value = params[name]
      const example = value.example !== undefined ? `，例如 \`${JSON.stringify(value.example)}\`` : ''
      lines.push(`- \`{{${name}}}\` — ${value.description ?? ''}${example}`)
    }
  }
  lines.push('')

  const rollbacks = spec.rollback ?? []
  spec.nodes.forEach((node, index) => {
    const step = index + 1
    lines.push(`## Step ${step} — ${node.id}`)
    lines.push('')
    if (node.purpose) {
      lines.push(node.purpose)
      lines.push('')
    }

    if (node.kind === 'bridge') {
      lines.push(`- 类型：数据桥 \`${node.bridge}\`（离线可跑）`)
      if (node.options) lines.push(`- 选项：\`${JSON.stringify(node.options)}\``)
    } else if (node.kind === 'input') {
      lines.push(`- 类型：输入，读取 fixture \`${node.fixture}\``)
    } else if (node.kind === 'output') {
      lines.push(`- 类型：输出，写入 \`${node.file}\``)
    } else {
      const entry = byId.get(node.tool)
      const effect = sideEffectsOf(entry)
      const pkg = entry?.source?.package ?? 'unknown package'
      lines.push(`- 调用工具：\`${node.tool}\`（sideEffects=${effect}，${pkg}）`)
      if (!entry) lines.push('- ⚠️ 该工具不在台账里：先复查能力清单。')
      if (node.when) lines.push(`- 执行条件：${node.when}`)
    }
    lines.push('')

    if (node.requires) {
      lines.push('必填字段：')
      for (const field of node.requires) {
        const ref = node.input?.[field]
        if (ref === undefined) {
          lines.push(`- \`${field}\` — ❌ 未提供（spec 缺映射）`)
        } else if (typeof ref === 'string' && ref.startsWith('param:')) {
          const name = ref.slice('param:'.length)
          const resolved = params[name]
          const status = missing.includes(name) ? '待补' : resolved?.value !== undefined ? `= \`${JSON.stringify(resolved.value)}\`` : '已提供'
          lines.push(`- \`${field}\` — ${describeRef(ref)}（${status}）`)
        } else {
          lines.push(`- \`${field}\` — ${describeRef(ref)}`)
        }
      }
      lines.push('')
    }

    if (node.input && Object.keys(node.input).length) {
      lines.push('| 字段 | 来源 |')
      lines.push('|---|---|')
      for (const [field, ref] of Object.entries(node.input)) {
        lines.push(`| \`${field}\` | ${describeRef(ref)} |`)
      }
      lines.push('')
    }

    const checks = (spec.asserts ?? []).filter((assert) => assert.after === node.id)
    if (checks.length) {
      lines.push('成功后检查：')
      for (const assert of checks) {
        const target = assert.target ? describeRef(assert.target) : ''
        if (assert.type === 'lineCount') {
          lines.push(`- \`lineCount(${target})\` ${assert.atLeast !== undefined ? `>= ${assert.atLeast}` : `== ${assert.equals}`}`)
        } else if (assert.type === 'bytesEqual' || assert.type === 'sha256Equal') {
          lines.push(`- \`${assert.type}\`：\`${assert.left}\` 与 \`${assert.right}\` 一致`)
        } else if (assert.type === 'equals') {
          lines.push(`- \`equals\`：${target} 与 ${assert.ref ? describeRef(assert.ref) : JSON.stringify(assert.equals)} 一致`)
        } else {
          lines.push(`- \`${assert.type}\`：${target}`)
        }
      }
      lines.push('')
    }

    const undo = rollbacks.filter((entry) => entry.after === node.id)
    if (undo.length) {
      lines.push('失败时：')
      for (const entry of undo) {
        lines.push(`- \`${entry.action}\` → \`${entry.target}\`（${entry.when}）${entry.note ? `：${entry.note}` : ''}`)
      }
      lines.push('')
    }
  })

  if (spec.verify) {
    lines.push('## 整链验证')
    lines.push('')
    lines.push(spec.verify)
    lines.push('')
  }

  lines.push('## 说明')
  lines.push('')
  lines.push('- sideEffects 取自 `capabilities.json`；destructive 需要人工批准，spend 会消耗计量资源，network 走外网。')
  lines.push('- 数据桥（`join-lines`、`text-to-file-content`、`path-scope-map`）是纯函数，可先用 `tools/run-spec.mjs` 离线验证。')
  lines.push('- 本 recipe 不自动执行；每一步的检查与回滚需要执行者确认。')
  lines.push('')
  return lines.join('\n')
}

const USAGE = 'usage: node tools/render-recipe.mjs <spec.json> [--out file.md]'
const { specPath, options } = parseArgs(process.argv)
if (!specPath) {
  console.error(USAGE)
  process.exit(2)
}
if ('out' in options && !options.out) {
  console.error(USAGE)
  process.exit(2)
}
const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'))
const ledger = JSON.parse(fs.readFileSync(LEDGER, 'utf8'))
let markdown
try {
  markdown = render(spec, ledger)
} catch (error) {
  console.error(`refusing to render: ${error.message}`)
  process.exit(2)
}
if ('out' in options) {
  const target = path.resolve(ROOT, options.out)
  const relative = path.relative(ROOT, target)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    console.error(`refusing to write outside the repository: ${options.out}`)
    process.exit(2)
  }
  fs.writeFileSync(target, Buffer.from(markdown, 'utf8'))
  process.stdout.write(`wrote ${options.out}\n`)
} else {
  process.stdout.write(markdown)
}
