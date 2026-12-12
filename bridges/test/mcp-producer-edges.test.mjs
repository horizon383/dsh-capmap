/**
 * An MCP tool with a probed outputSchema must be a graph producer, and a valid
 * start for `plan`. The probe was written to feed the graph, so "recorded but
 * never consumed" is a silent feature gap this test exists to prevent.
 *
 * The real ledger has no MCP output schemas (the probe got 401), so the test
 * injects one into a throw-away copy and rebuilds the graph there.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

function copyRepo(dir) {
  fs.cpSync(path.join(ROOT, 'lib'), path.join(dir, 'lib'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'tools'), { recursive: true })
  for (const file of [path.join('tools', 'edges.mjs'), path.join('tools', 'cap.mjs'), 'capabilities.json', 'edges.json']) {
    fs.copyFileSync(path.join(ROOT, file), path.join(dir, file))
  }
}

function withInjectedMcpSchema(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capmap-mcp-producer-'))
  try {
    copyRepo(dir)
    const ledgerFile = path.join(dir, 'capabilities.json')
    const ledger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'))
    const producer = ledger.capabilities.find((entry) => entry.id === 'mcp:github.get_file_contents')
    assert.ok(producer, 'the ledger should contain mcp:github.get_file_contents')
    // What a server would return if it declared an outputSchema.
    producer.outputSchema = {
      type: 'object',
      properties: { path: { type: 'string', description: 'repository path' } },
      required: ['path'],
    }
    producer.outputSchemaReason = null
    producer.outputSchemaSource = 'injected for test'
    producer.typeSignature = { input: producer.typeSignature?.input ?? null, output: 'object' }
    fs.writeFileSync(ledgerFile, JSON.stringify(ledger, null, 2) + '\n')
    return fn({ dir, ledgerFile })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('the current ledger has no MCP-produced edges, because no MCP schema is known', () => {
  const graph = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))
  const fromMcp = graph.edges.filter((edge) => edge.from.startsWith('mcp:'))
  assert.deepEqual(fromMcp, [])
})

test('an MCP tool with an output schema produces edges once the graph is rebuilt', () => {
  withInjectedMcpSchema(({ dir }) => {
    const result = spawnSync(process.execPath, ['tools/edges.mjs'], { cwd: dir, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    const graph = JSON.parse(fs.readFileSync(path.join(dir, 'edges.json'), 'utf8'))
    const fromMcp = graph.edges.filter((edge) => edge.from === 'mcp:github.get_file_contents')
    assert.ok(fromMcp.length > 0, 'no edge was produced from the MCP producer')

    // path (repo-file) -> path (repo-file) on the same server: an exact edge.
    const toUpdate = fromMcp.find((edge) => edge.to === 'mcp:github.create_or_update_file')
    assert.ok(toUpdate, fromMcp.map((edge) => edge.to).join(', '))
    assert.equal(toUpdate.confidence, 'exact')
    assert.equal(toUpdate.mappings[0].fromScope, 'repo-file')
    assert.ok(graph.stats.byConfidence.exact >= 1)
  })
})

test('plan can start from an MCP tool that has an output schema', () => {
  withInjectedMcpSchema(({ dir }) => {
    const edges = spawnSync(process.execPath, ['tools/edges.mjs'], { cwd: dir, encoding: 'utf8' })
    assert.equal(edges.status, 0, edges.stderr)
    const plan = spawnSync(
      process.execPath,
      ['tools/cap.mjs', 'plan', 'get a file from a repository and update it', '--json'],
      { cwd: dir, encoding: 'utf8' },
    )
    // Exit code 1 means "no safe route"; the JSON report is still printed, and it
    // is the candidate lists this test is about.
    const output = JSON.parse(plan.stdout)
    const startIds = output.starts.map((candidate) => candidate.id)
    assert.ok(startIds.includes('mcp:github.get_file_contents'), startIds.join(', '))
  })
})
