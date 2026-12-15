/**
 * Availability is a property of the capture, not a hand-kept list: the runtime
 * tool table (newest session request/header) plus the profile composition
 * (`@deepseek-ai/dsh-app-boot`) decide what enters the ledger. Tools that are
 * defined but not usable stay in `snapshot.notAvailable` with a reason; tools
 * that are usable remain normal capabilities.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, 'capabilities.json'), 'utf8'))
const byId = new Map(ledger.capabilities.map((caps) => [caps.id, caps]))
const notAvailable = ledger.snapshot.notAvailable
const byName = new Map(notAvailable.map((entry) => [entry.name, entry]))

test('availability counts reconcile with the recorded tools', () => {
  assert.ok(Array.isArray(notAvailable) && notAvailable.length > 0)
  const { declared, available, unavailable, unknown } = ledger.snapshot.availability
  assert.equal(available + unavailable + unknown, declared)
  assert.equal(available, declared - notAvailable.length)
  assert.equal(unavailable + unknown, notAvailable.length)
  for (const entry of notAvailable) {
    assert.ok(entry.reason && entry.reason.length > 0, `${entry.name} needs a reason`)
    assert.ok(['unavailable', 'unknown'].includes(entry.state), `${entry.name} has an unexpected state`)
    assert.equal(byId.has(`tool:${entry.name}`), false, `${entry.name} must not be a capability`)
  }
})

test('runtime-visible tools and the plan-mode capability stay in the ledger', () => {
  for (const name of ['todo_write', 'attach_capability', 'detach_capability', 'prepare_ds_bot_issue']) {
    assert.ok(byId.has(`tool:${name}`), `${name} must stay available`)
    assert.equal(byName.has(name), false)
  }
  const exit = byId.get('tool:exit_plan_mode')
  assert.ok(exit, 'exit_plan_mode is mounted in the active preset and must stay in the ledger')
  assert.match(exit.source?.package ?? '', /dsh-plan-mode/)
})

test('removed ghosts stay gone', () => {
  for (const name of ['working_directory', 'cordis_inspect_list', 'cordis_inspect_query']) {
    assert.equal(byId.has(`tool:${name}`), false)
    assert.equal(byName.has(name), false)
  }
})

test('unavailable and unknown tools carry the derivation reason', () => {
  const cases = [
    ['bash', 'unavailable', /platform-disabled/],
    ['ralph', 'unavailable', /not referenced by any enabled plugin/],
    ['motion_assets', 'unavailable', /bundle-skipped/],
    ['ask_user_question', 'unavailable', /masked by DS Bot/],
    ['create_goal', 'unavailable', /masked by DS Bot/],
    ['plugin_market', 'unknown', /absent from the current runtime tool table/],
    ['run_code', 'unknown', /DS Bot registers or restricts/],
  ]
  for (const [name, state, pattern] of cases) {
    const entry = byName.get(name)
    assert.ok(entry, `${name} should be recorded as not available`)
    assert.equal(entry.state, state, `${name} state`)
    assert.match(entry.reason, pattern, `${name} reason`)
    assert.equal(byId.has(`tool:${name}`), false)
  }
})
