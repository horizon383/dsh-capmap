#!/usr/bin/env node
/**
 * A small, honest evaluation smoke.
 *
 * It runs the tasks in `docs/eval/tasks.json` through the same graph search
 * `cap.mjs chain` uses, measures the three metrics that `docs/EVAL-PLAN.md`
 * defines, and writes `docs/eval/smoke-report.md`.
 *
 * Nothing here is a benchmark result: all tasks were authored against this
 * ledger, and the correctness verdicts are human judgements recorded in
 * tasks.json. Every task also carries an `expect.mode` that the run checks, so
 * a task whose reachability changes is reported instead of quietly re-scored.
 * The report says so.
 *
 *   node tools/eval-smoke.mjs            # rewrite the report
 *   node tools/eval-smoke.mjs --check    # exit 1 when it is stale
 *   node tools/eval-smoke.mjs --json     # machine-readable summary
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createGraph, MAX_HOPS } from '../lib/graph.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const TASKS = path.join(ROOT, 'docs', 'eval', 'tasks.json')
const REPORT = path.join(ROOT, 'docs', 'eval', 'smoke-report.md')
const argv = process.argv.slice(2)
const check = argv.includes('--check')
const asJson = argv.includes('--json')

const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, 'capabilities.json'), 'utf8'))
const edges = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))
const graph = createGraph({ ledger, edges })
const tasks = JSON.parse(fs.readFileSync(TASKS, 'utf8')).tasks

/** Try the modes in the order a careful operator would widen them. */
const MODES = [
  { name: 'safe', options: {} },
  { name: 'allow-incomplete', options: { allowIncomplete: true } },
  { name: 'allow-destructive', options: { allowDestructive: true } },
  { name: 'loose', options: { loose: true } },
  { name: 'all', options: { loose: true, allowDestructive: true, allowIncomplete: true } },
]

function runTask(task) {
  const from = task.from ? graph.resolveId(task.from) : null
  const to = task.to ? graph.resolveId(task.to) : null
  const record = { id: task.id, level: task.level, goal: task.goal, from, to, mode: null, hops: [], error: null }

  if (task.from && !from) {
    record.error = `unknown start tool "${task.from}"`
    return record
  }
  if (task.to && !to) {
    record.error = `unknown end tool "${task.to}"`
    return record
  }

  // A single-step task needs no edge; it is reachable when the capability exists.
  if (!task.to) {
    record.mode = from ? 'single-step' : null
    record.hops = []
    return record
  }

  for (const mode of MODES) {
    const found = graph.findPath(from, to, mode.options)
    if (found) {
      record.mode = mode.name
      record.hops = found.map((step) => ({
        from: step.node,
        to: step.edge.to,
        confidence: step.edge.confidence,
        coverage: graph.requiredCoverage(step.edge),
        sideEffects: graph.byId.get(step.edge.to)?.sideEffects ?? 'unknown',
        irreversible: graph.byId.get(step.edge.to)?.irreversible === true,
      }))
      break
    }
  }
  return record
}

const records = tasks.map(runTask)

/**
 * Every rate is reported per task shape, because adding two single-step tasks to
 * a seven-task denominator changes a percentage without saying anything about
 * composition: a single-step task is reachable by definition, and it has no hops
 * to fill. Mixing them made 2/5 multi-hop look like 4/7.
 */
function summarize(list) {
  const singleStep = list.filter((record) => record.mode === 'single-step')
  const multiHop = list.filter((record) => record.mode !== 'single-step')
  const reachableSafe = (records) => records.filter((record) => record.mode !== null && record.mode !== 'single-step' && record.mode === 'safe')
  const reachableAny = (records) => records.filter((record) => record.mode !== null && record.mode !== 'single-step')
  const judged = multiHop.filter((r) => r.mode !== null && ['correct', 'wrong', 'unclear'].includes(r.review?.verdict))
  const correct = judged.filter((r) => r.review.verdict === 'correct').length
  const unreachable = list.filter((r) => r.mode === null)
  const unreachableJudged = unreachable.filter((r) => String(r.review?.verdict ?? '').startsWith('unreachable-'))
  const unreachableAgreed = unreachableJudged.filter((r) => r.review.verdict === 'unreachable-agreed').length

  const tally = (records) => {
    let hops = 0
    let complete = 0
    for (const record of records) {
      for (const hop of record.hops) {
        hops += 1
        if (hop.coverage.status === 'complete') complete += 1
      }
    }
    return { hops, complete }
  }

  const safe = tally(reachableSafe(list))
  const waived = tally(reachableAny(list).filter((record) => record.mode !== 'safe'))

  return {
    tasks: list.length,
    singleStep: singleStep.length,
    multiHop: multiHop.length,
    reachabilitySingle: { safe: singleStep.length, any: singleStep.length, n: singleStep.length },
    reachabilityMulti: { safe: reachableSafe(list).length, any: reachableAny(list).length, n: multiHop.length },
    judged: judged.length,
    correct,
    correctness: judged.length ? correct / judged.length : null,
    unreachableJudged: unreachableJudged.length,
    unreachableAgreed,
    requiredSafe: safe,
    requiredWaived: waived,
  }
}

const merged = records.map((record, index) => ({ ...record, review: tasks[index].review ?? null, expect: tasks[index].expect ?? null }))
const summary = summarize(merged)

/** Expected reachability class of a record, for the task's `expect.mode`. */
function reachClass(record) {
  if (record.error) return 'error'
  if (record.mode === 'single-step') return 'single-step'
  if (record.mode === null) return 'none'
  return record.mode === 'safe' ? 'safe' : 'waiver'
}
const expectationMismatches = merged
  .filter((record) => record.expect?.mode && record.expect.mode !== reachClass(record))
  .map((record) => ({ id: record.id, expected: record.expect.mode, actual: reachClass(record) }))
summary.expectations = { checked: merged.filter((record) => record.expect?.mode).length, mismatches: expectationMismatches }

if (asJson) {
  console.log(JSON.stringify({ summary, records: merged }, null, 2))
  process.exit(0)
}

function pct(value) {
  return value === null ? 'n/a' : `${Math.round(value * 100)}%`
}

const lines = []
lines.push('# Evaluation smoke')
lines.push('')
lines.push('Generated by `tools/eval-smoke.mjs` from `docs/eval/tasks.json`, `capabilities.json` and `edges.json`.')
lines.push('Do not edit by hand: change the task list or the review verdicts and re-run it.')
lines.push('')
lines.push(`**This is a smoke, not a benchmark.** n = ${merged.length}, every task was authored against this ledger, and the`)
lines.push('correctness verdicts are one reviewer\'s judgement recorded in `tasks.json`. Treat the numbers as a')
lines.push('sanity check that the graph answers the questions it claims to answer, nothing more.')
lines.push('')
lines.push('Each task also carries `expect.mode` (`safe` / `waiver` / `none` / `single-step`); the run reports')
lines.push('every task whose actual reachability class differs, so a graph change cannot silently re-score a task.')
lines.push('')
lines.push('## Summary')
lines.push('')
lines.push('| metric | value | definition |')
lines.push('|---|---|---|')
lines.push(
  `| reachability, single-step | ${summary.reachabilitySingle.safe}/${summary.reachabilitySingle.n} | the capability exists with an input schema; there is no hop to judge |`,
)
lines.push(
  `| reachability, multi-hop, safe | ${pct(summary.reachabilityMulti.safe / summary.reachabilityMulti.n)} (${summary.reachabilityMulti.safe}/${summary.reachabilityMulti.n}) | a path exists with no waiver: exact/semantic edges, filled required fields, no destructive or irreversible target |`,
)
lines.push(
  `| reachability, multi-hop, any waiver | ${pct(summary.reachabilityMulti.any / summary.reachabilityMulti.n)} (${summary.reachabilityMulti.any}/${summary.reachabilityMulti.n}) | a path exists once --loose / --allow-incomplete / --allow-destructive are allowed |`,
)
lines.push(
  `| path correctness, multi-hop | ${pct(summary.correctness)} (${summary.correct}/${summary.judged} reachable) | the reviewer judged the hops actually usable for the goal; single-step tasks have no hops and are excluded |`,
)
lines.push(
  `| required-field completion, safe routes | ${pct(summary.requiredSafe.hops ? summary.requiredSafe.complete / summary.requiredSafe.hops : null)} (${summary.requiredSafe.complete}/${summary.requiredSafe.hops} hops) | hops whose target required fields are filled or defaulted, on routes that needed no waiver |`,
)
lines.push(
  `| required-field completion, waived routes | ${pct(summary.requiredWaived.hops ? summary.requiredWaived.complete / summary.requiredWaived.hops : null)} (${summary.requiredWaived.complete}/${summary.requiredWaived.hops} hops) | the same, on routes that only exist with a gate open; kept separate so it cannot flatter the safe number |`,
)
lines.push(
  `| unreachable agreement | ${summary.unreachableAgreed}/${summary.unreachableJudged} | "no path" tasks the reviewer agrees are genuinely not composable with today's edges |`,
)
lines.push(
  `| expectation check | ${expectationMismatches.length === 0 ? `all ${summary.expectations.checked} agree` : `${expectationMismatches.length} mismatch(es): ` + expectationMismatches.map((m) => `${m.id} expected ${m.expected} got ${m.actual}`).join('; ')} | each task's declared \`expect.mode\` must match its computed reachability class |`,
)
lines.push('')
lines.push('## Tasks')
lines.push('')
lines.push('| # | level | goal | result | mode | hops | required fields | verdict |')
lines.push('|---|---|---|---|---|---|---|---|')
merged.forEach((record, index) => {
  const result = record.error ? `error: ${record.error}` : record.mode ? 'reachable' : 'no path'
  const complete = record.hops.filter((hop) => hop.coverage.status === 'complete').length
  const required = record.hops.length ? `${complete}/${record.hops.length} complete` : '—'
  const verdict = record.review?.verdict ?? 'not reviewed'
  lines.push(
    `| ${index + 1} | ${record.level} | ${record.goal} | ${result} | ${record.mode ?? '—'} | ${record.hops.length || '—'} | ${required} | ${verdict} |`,
  )
})
lines.push('')
lines.push('## Paths')
lines.push('')
merged.forEach((record, index) => {
  lines.push(`### ${index + 1}. ${record.goal}`)
  lines.push('')
  if (record.error) {
    lines.push(`- ${record.error}`)
  } else if (!record.hops.length) {
    lines.push(record.mode === 'single-step' ? '- a single capability; no edge needed' : '- no path in any mode')
  } else {
    for (const hop of record.hops) {
      const required =
        hop.coverage.status === 'unknown'
          ? 'required: unknown'
          : `required: filled=[${hop.coverage.filled.join(', ')}] missing=[${hop.coverage.missing.join(', ')}]`
      lines.push(
        `- \`${hop.from}\` → \`${hop.to}\` [${hop.confidence}] sideEffects=${hop.sideEffects}${hop.irreversible ? ' irreversible=yes' : ''}; ${required}`,
      )
    }
  }
  if (record.review) {
    lines.push('')
    lines.push(`**Verdict: ${record.review.verdict}** — ${record.review.reason}`)
  }
  lines.push('')
})
lines.push('## What this does not measure')
lines.push('')
lines.push('- Whether a path, once walked, produces the right value. Bridges are offline functions; nothing here runs them.')
lines.push(`- Paths longer than ${MAX_HOPS} hops; the search stops there by design.`)
lines.push('- Parallelism. The graph is pairwise, so a task that needs two values merged into one call is judged by its slowest edge.')
lines.push('- Any model behaviour. Candidate start/end selection is human here and rule-based in `cap.mjs plan`.')
lines.push('')
const md = lines.join('\n')

if (check) {
  const current = (() => {
    try {
      return fs.readFileSync(REPORT, 'utf8')
    } catch {
      return null
    }
  })()
  if (current !== md) {
    console.error('docs/eval/smoke-report.md is stale; run node tools/eval-smoke.mjs.')
    process.exit(1)
  }
  console.log('docs/eval/smoke-report.md matches the current ledger and task list')
  process.exit(0)
}

fs.writeFileSync(REPORT, md)
console.log(
  `wrote docs/eval/smoke-report.md: multi-hop reachability ${summary.reachabilityMulti.safe}/${summary.reachabilityMulti.n} safe, ` +
    `${summary.reachabilityMulti.any}/${summary.reachabilityMulti.n} with waivers; correctness ${pct(summary.correctness)}; ` +
    `required fields ${summary.requiredSafe.complete}/${summary.requiredSafe.hops} on safe routes`,
)
