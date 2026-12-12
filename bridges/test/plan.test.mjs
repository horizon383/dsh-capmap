import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createGraph } from '../../lib/graph.mjs'
import { isReversedPair, nameMatch, planGoal, rankCandidates, scoreEntry, tokenWeights, tokenize } from '../../lib/plan.mjs'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))
const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, 'capabilities.json'), 'utf8'))
const edges = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))
const graph = createGraph({ ledger, edges })

test('tokenize drops stopwords and one-character tokens', () => {
  assert.deepEqual(tokenize('Search the web, then fetch a page!'), ['search', 'web', 'fetch', 'page'])
  assert.deepEqual(tokenize('   '), [])
  assert.deepEqual(tokenize('a an i'), [])
})

test('rare keywords weigh more than ubiquitous ones', () => {
  const weights = tokenWeights(graph.items, ['read', 'web'])
  assert.ok(weights.get('web') > weights.get('read'), 'web should be rarer than read in this catalog')
})

test('a name match outranks a description-only match', () => {
  const tokens = ['grep']
  const weights = tokenWeights(graph.items, tokens)
  const byName = scoreEntry({ id: 'tool:grep', name: 'grep', description: 'x' }, tokens, weights)
  const byDescription = scoreEntry({ id: 'tool:x', name: 'x', description: 'grep something' }, tokens, weights)
  assert.ok(byName > byDescription)
})

test('ranking is deterministic and keeps only candidates above the floor', () => {
  const tokens = tokenize('web search')
  const weights = tokenWeights(graph.items, tokens)
  const once = rankCandidates(graph.items, tokens, { weights, filter: (entry) => entry.kind === 'tool' })
  const twice = rankCandidates(graph.items, tokens, { weights, filter: (entry) => entry.kind === 'tool' })
  assert.deepEqual(once.map((c) => c.entry.id), twice.map((c) => c.entry.id))
  assert.ok(once.every((candidate) => candidate.score >= 2))
})

test('plan finds the web search -> fetch route', () => {
  const plan = planGoal(graph, 'search the web and then fetch the page a result points at')
  assert.ok(plan.paths.length > 0, plan.reason)
  const first = plan.paths[0]
  assert.equal(first.from, 'tool:web_search')
  assert.equal(first.to, 'tool:web_fetch')
  assert.equal(first.hops, 1)
  // Every hop must be the edge the graph actually has.
  const real = graph.findPath(first.from, first.to)
  assert.deepEqual(real.map((step) => step.node), first.path.map((step) => step.node))
})

test('plan finds a terminal route', () => {
  const plan = planGoal(graph, 'open a terminal and read its output')
  assert.ok(plan.paths.length > 0, plan.reason)
  const endpoints = plan.paths.map((route) => `${route.from}->${route.to}`)
  assert.ok(endpoints.includes('tool:terminal_open->tool:terminal_read'), endpoints.join(', '))
})

test('a goal with no matching capability says so', () => {
  const plan = planGoal(graph, 'fax the moon')
  assert.equal(plan.paths.length, 0)
  assert.match(plan.reason, /no capability matches the goal keywords/)
})

test('a goal whose matching pair covers too little of the sentence is refused, not answered', () => {
  const plan = planGoal(graph, 'list background jobs and read one job output')
  if (plan.paths.length) {
    // If a route is returned it must cover at least half of the goal's weight.
    for (const route of plan.paths) assert.ok(route.coverage >= 0.5, `${route.from}->${route.to} ${route.coverage}`)
  } else {
    assert.match(plan.reason, /coverage/)
  }
})

test('plan never returns a type-only or destructive route in safe mode', () => {
  for (const goal of ['search the web and fetch a page', 'open a terminal and read its output', 'read a file and write it']) {
    for (const route of planGoal(graph, goal).paths) {
      for (const step of route.path) {
        assert.notEqual(step.edge.confidence, 'type-only')
        const target = graph.byId.get(step.edge.to)
        assert.notEqual(target?.sideEffects, 'destructive')
        assert.notEqual(target?.irreversible, true)
      }
    }
  }
})

// ---------------------------------------------------------------------------
// False paths: a plausible-looking route that answers the wrong question
// ---------------------------------------------------------------------------

test('a verb-only name match is demoted, not treated as a real endpoint', () => {
  const readOwnChat = graph.byId.get('tool:read_own_chat')
  const readImage = graph.byId.get('tool:read_image')
  const read = graph.byId.get('tool:read')
  assert.equal(nameMatch(read, ['read']), 3, 'the whole name equals the token')
  assert.equal(nameMatch(readImage, ['image']), 2, 'image is the word the tool works on')
  // "read" is only the verb of these names, not the thing they work on.
  assert.equal(nameMatch(readImage, ['read']), 0)
  assert.equal(nameMatch(readOwnChat, ['read']), 0)
  assert.equal(nameMatch(graph.byId.get('tool:terminal_read'), ['read']), 2)
})

test('a pair whose sentence order is inverted is flagged as reversed', () => {
  const write = graph.byId.get('tool:write')
  const read = graph.byId.get('tool:read')
  // "read it, then write it": the sentence names the reader first.
  assert.equal(isReversedPair(write, read, ['read', 'write']), true)
  // "write it, then read it back": the producer comes first, so it is not reversed.
  assert.equal(isReversedPair(write, read, ['write', 'read']), false)
  // Not a producing start.
  assert.equal(isReversedPair(read, write, ['read', 'write']), false)
})

test('a chat-history reader is no longer the top answer for a terminal-output goal', () => {
  const plan = planGoal(graph, 'read the terminal output and save it')
  assert.ok(plan.paths.length > 0, plan.reason)
  assert.notEqual(plan.paths[0].to, 'tool:read_own_chat')
  for (const route of plan.paths.filter((candidate) => candidate.to === 'tool:read_own_chat')) {
    assert.ok(route.quality > 1, `read_own_chat route has quality ${route.quality}`)
    assert.ok(route.problem, 'a demoted route must say why')
  }
})

test('a plan of nothing but loose matches is marked weak', () => {
  const plan = planGoal(graph, 'write a file and read it back')
  if (plan.paths.length) {
    assert.equal(plan.weak, plan.paths.every((route) => route.quality > 1))
  }
})

test('bestCoverage reflects the waived routes, not zero', () => {
  const plan = planGoal(graph, 'grep the repository and write matching lines to a file')
  assert.equal(plan.paths.length, 0)
  assert.ok(plan.waived.length > 0, 'expected a waived route for this goal')
  // The bug was a hard-coded 0 here while waived routes reported 83% and 69%.
  assert.ok(plan.bestCoverage >= 0.5, `bestCoverage was ${plan.bestCoverage}`)
  assert.ok(plan.waived.some((route) => route.coverage >= 0.5))
})

test('waived routes are reported even when a safe route was found', () => {
  const plan = planGoal(graph, 'open a terminal and read its output')
  assert.ok(plan.paths.length > 0)
  assert.ok(plan.waived.length > 0, 'the terminal goal also has waiver-only pairs')
  for (const route of plan.waived) assert.ok(route.coverage >= 0.5)
})
