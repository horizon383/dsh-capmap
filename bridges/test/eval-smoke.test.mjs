import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createGraph } from '../../lib/graph.mjs'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))
const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, 'capabilities.json'), 'utf8'))
const edges = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))

function run(args) {
  return spawnSync(process.execPath, ['tools/eval-smoke.mjs', ...args], { cwd: ROOT, encoding: 'utf8' })
}

test('the evaluation smoke report is not stale', () => {
  const result = run(['--check'])
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`)
})

test('the smoke covers 20-30 tasks across all four composition levels with checkable expectations', () => {
  const tasks = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'eval', 'tasks.json'), 'utf8')).tasks
  assert.ok(tasks.length >= 20 && tasks.length <= 30, `task count ${tasks.length} outside 20-30`)
  const levels = new Set(tasks.map((task) => task.level))
  for (const level of ['single-step', 'sequential', 'parallel', 'graph']) assert.ok(levels.has(level), level)
  const modes = new Set()
  for (const task of tasks) {
    assert.ok(task.review?.verdict, `${task.id} has no reviewed verdict`)
    assert.ok(task.review?.reason, `${task.id} has no review reason`)
    assert.ok(['single-step', 'safe', 'waiver', 'none'].includes(task.expect?.mode), `${task.id} has no expect.mode`)
    modes.add(task.expect.mode)
  }
  for (const mode of ['single-step', 'safe', 'waiver', 'none']) assert.ok(modes.has(mode), `no task expects ${mode}`)
})

test('reachability and correctness are computed from the graph, not hand-written', () => {
  const tasks = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'eval', 'tasks.json'), 'utf8')).tasks
  const result = run(['--json'])
  assert.equal(result.status, 0, result.stderr)
  const { summary, records } = JSON.parse(result.stdout)
  assert.equal(summary.tasks, tasks.length)
  assert.equal(records.length, tasks.length)
  assert.equal(summary.singleStep + summary.multiHop, summary.tasks)
  // Every declared expectation must match what the graph computed.
  assert.deepEqual(summary.expectations.mismatches, [])
  assert.equal(summary.expectations.checked, tasks.length)
  // Safe reachability can never exceed reachability with waivers.
  assert.ok(summary.reachabilityMulti.safe <= summary.reachabilityMulti.any)
  assert.ok(summary.reachabilityMulti.any <= summary.reachabilityMulti.n)
  // Correctness is judged only on multi-hop tasks that were reached: a
  // single-step task has no hops, so counting it flatters the rate.
  const multiHopJudged = records.filter(
    (r) => r.mode && r.mode !== 'single-step' && ['correct', 'wrong', 'unclear'].includes(r.review?.verdict),
  )
  assert.equal(summary.judged, multiHopJudged.length)
  // Required-field completion is split: only safe-route hops in the safe number.
  assert.ok(summary.requiredSafe.hops + summary.requiredWaived.hops > 0)
  assert.ok(summary.requiredSafe.complete <= summary.requiredSafe.hops)
  // Every reachable multi-hop task has at least one hop, and every hop carries a coverage verdict.
  for (const record of records.filter((r) => r.mode && r.mode !== 'single-step')) {
    assert.ok(record.hops.length > 0, record.id)
    for (const hop of record.hops) assert.ok(['complete', 'incomplete', 'unknown'].includes(hop.coverage.status))
  }
})

test('a known-good sequential task is reachable in safe mode', () => {
  const result = run(['--json'])
  const { records } = JSON.parse(result.stdout)
  const q2 = records.find((record) => record.id === 'Q2')
  assert.equal(q2.mode, 'safe')
  assert.equal(q2.hops[0].confidence, 'exact')
  assert.equal(q2.hops[0].coverage.status, 'complete')
})

test('a destructive gate is tested on a target that really has an in-edge', () => {
  // job_list has no outgoing edge at all, so "G2 has no path" proves nothing
  // about the destructive/irreversible gate. job_output -> job_kill is a real
  // semantic edge into an irreversible tool.
  const graph = createGraph({ ledger, edges })
  assert.equal(graph.findPath('tool:job_output', 'tool:job_kill'), null)
  const allowed = graph.findPath('tool:job_output', 'tool:job_kill', { allowDestructive: true, allowIncomplete: true })
  assert.ok(allowed && allowed.length === 1, 'the edge itself exists')
  assert.equal(graph.byId.get('tool:job_kill').irreversible, true)
})
