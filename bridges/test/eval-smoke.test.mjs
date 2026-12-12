import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

function run(args) {
  return spawnSync(process.execPath, ['tools/eval-smoke.mjs', ...args], { cwd: ROOT, encoding: 'utf8' })
}

test('the evaluation smoke report is not stale', () => {
  const result = run(['--check'])
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`)
})

test('the smoke covers 10 tasks across all four composition levels', () => {
  const tasks = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'eval', 'tasks.json'), 'utf8')).tasks
  assert.equal(tasks.length, 10)
  const levels = new Set(tasks.map((task) => task.level))
  for (const level of ['single-step', 'sequential', 'parallel', 'graph']) assert.ok(levels.has(level), level)
  for (const task of tasks) {
    assert.ok(task.review?.verdict, `${task.id} has no reviewed verdict`)
    assert.ok(task.review?.reason, `${task.id} has no review reason`)
  }
})

test('reachability and correctness are computed from the graph, not hand-written', () => {
  const result = run(['--json'])
  assert.equal(result.status, 0, result.stderr)
  const { summary, records } = JSON.parse(result.stdout)
  assert.equal(summary.tasks, 10)
  assert.equal(records.length, 10)
  // Safe reachability can never exceed reachability with waivers.
  assert.ok(summary.reachableSafe <= summary.reachableAny)
  // Correctness is judged only on reachable tasks.
  assert.equal(summary.judged, records.filter((r) => r.mode !== null && ['correct', 'wrong', 'unclear'].includes(r.review?.verdict)).length)
  // Every reachable task has at least one hop, and every hop carries a coverage verdict.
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

test('a destructive target is never reachable in safe mode', () => {
  const result = run(['--json'])
  const { records } = JSON.parse(result.stdout)
  const g2 = records.find((record) => record.id === 'G2')
  assert.equal(g2.mode, null)
})
