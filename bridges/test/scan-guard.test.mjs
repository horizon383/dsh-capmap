/**
 * Two failure modes that used to be silent:
 *   - a scan that cannot read the installation wrote a smaller ledger and exited 0
 *   - a manifest that names a non-existent id or field was ignored without a word
 *
 * Both are exercised against a throw-away repository skeleton, so the real
 * capabilities.json is never at risk.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

const TOOLS = {
  tools: [
    { name: 'read', description: 'Read a UTF-8 text file.', parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } },
    { name: 'write', description: 'Write a UTF-8 text file.', parameters: { type: 'object', properties: { file_path: { type: 'string' }, content: { type: 'string' } }, required: ['file_path', 'content'] } },
  ],
}

/** A minimal repository the scanner accepts: tools/lib, raw/ snapshots, a profile and an install. */
function makeSkeleton({ harnessVersion = '9.9.9' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capmap-scan-'))
  for (const part of ['lib', path.join('tools', 'scan-capabilities.mjs')]) {
    const from = path.join(ROOT, part)
    const to = path.join(dir, part)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.cpSync(from, to, { recursive: true })
  }
  fs.mkdirSync(path.join(dir, 'raw'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'raw', 'tools.json'), JSON.stringify(TOOLS, null, 2))
  fs.writeFileSync(path.join(dir, 'raw', 'connectors.json'), JSON.stringify({ connected: [] }))
  fs.writeFileSync(path.join(dir, 'raw', 'skills.json'), JSON.stringify({ skills: [] }))

  const profile = path.join(dir, 'profile')
  fs.mkdirSync(profile, { recursive: true })
  fs.writeFileSync(
    path.join(profile, 'package.json'),
    JSON.stringify({ name: 'test-profile', dsh: { profile: { bundles: [] } }, dependencies: {} }, null, 2),
  )

  const install = path.join(dir, 'install')
  fs.mkdirSync(install, { recursive: true })
  if (harnessVersion) {
    fs.writeFileSync(path.join(install, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: harnessVersion }, null, 2))
  }

  // The scan reconciles the tool list against what the install registers, so the
  // skeleton needs a package that defines read and write; otherwise they are
  // correctly dropped as removed tools.
  const toolPkg = path.join(dir, 'dsh-tool-fs')
  fs.mkdirSync(path.join(toolPkg, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(toolPkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-tool-fs', version: '0.0.0' }, null, 2))
  fs.writeFileSync(
    path.join(toolPkg, 'lib', 'index.js'),
    [
      'const defineTool = (d) => d',
      "export const read = defineTool({ name: 'read', output: { schema: { type: 'object' } } })",
      "export const write = defineTool({ name: 'write', output: { schema: { type: 'object' } } })",
      '',
    ].join('\n'),
  )
  return { dir, profile, install }
}

function scan(result, { extraArgs = [] } = {}) {
  return spawnSync(
    process.execPath,
    ['tools/scan-capabilities.mjs', '--profile', result.profile, '--install', result.install, ...extraArgs],
    { cwd: result.dir, encoding: 'utf8' },
  )
}

function withSkeleton(options, fn) {
  const skeleton = makeSkeleton(options)
  try {
    return fn(skeleton)
  } finally {
    fs.rmSync(skeleton.dir, { recursive: true, force: true })
  }
}

test('a readable install still produces a ledger', () => {
  withSkeleton({}, (skeleton) => {
    const result = scan(skeleton)
    assert.equal(result.status, 0, result.stderr)
    const ledger = JSON.parse(fs.readFileSync(path.join(skeleton.dir, 'capabilities.json'), 'utf8'))
    assert.equal(ledger.harness.version, '9.9.9')
    assert.ok(ledger.capabilities.length >= 2)
  })
})

test('an unreadable install exits 2 and writes nothing', () => {
  withSkeleton({ harnessVersion: null }, (skeleton) => {
    const result = scan(skeleton)
    assert.equal(result.status, 2, result.stdout + result.stderr)
    assert.match(result.stderr, /cannot read the DSH installation/)
    assert.match(result.stderr, /Nothing was written/)
    assert.equal(fs.existsSync(path.join(skeleton.dir, 'capabilities.json')), false)
  })
})

test('an existing ledger is not overwritten when the install cannot be read', () => {
  withSkeleton({ harnessVersion: null }, (skeleton) => {
    const ledgerFile = path.join(skeleton.dir, 'capabilities.json')
    fs.writeFileSync(ledgerFile, '{"format":"dsh-capabilities/1","capabilities":[]}\n')
    const before = fs.readFileSync(ledgerFile, 'utf8')
    const result = scan(skeleton)
    assert.equal(result.status, 2)
    assert.equal(fs.readFileSync(ledgerFile, 'utf8'), before)
  })
})

test('the npm scan entry point is the asar-aware wrapper', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.scripts.scan, 'node tools/run-scan.mjs')
  assert.equal(pkg.scripts['scan:plain'], 'node tools/run-scan.mjs --plain')
  assert.match(fs.readFileSync(path.join(ROOT, 'tools', 'run-scan.mjs'), 'utf8'), /DSH_NODE_EXECUTABLE/)
})

test('a manifest naming an id the ledger does not have exits 2', () => {
  withSkeleton({}, (skeleton) => {
    fs.writeFileSync(
      path.join(skeleton.dir, 'capmap.manifest.json'),
      JSON.stringify({ format: 'capmap-manifest/1', capabilities: [{ id: 'tool:reed', consumes: { file_path: { tag: 'path', scope: 'local-file' } } }] }, null, 2),
    )
    const result = scan(skeleton)
    assert.equal(result.status, 2, result.stdout + result.stderr)
    assert.match(result.stderr, /not in the ledger/)
    assert.equal(fs.existsSync(path.join(skeleton.dir, 'capabilities.json')), false)
  })
})

test('a manifest naming a field the tool does not have exits 2', () => {
  withSkeleton({}, (skeleton) => {
    fs.writeFileSync(
      path.join(skeleton.dir, 'capmap.manifest.json'),
      JSON.stringify({ format: 'capmap-manifest/1', capabilities: [{ id: 'tool:read', consumes: { filepath: { tag: 'path', scope: 'local-file' } } }] }, null, 2),
    )
    const result = scan(skeleton)
    assert.equal(result.status, 2, result.stdout + result.stderr)
    assert.match(result.stderr, /has no input field "filepath"/)
    assert.equal(fs.existsSync(path.join(skeleton.dir, 'capabilities.json')), false)
  })
})

test('a valid manifest is applied and reported per declaration', () => {
  withSkeleton({}, (skeleton) => {
    fs.writeFileSync(
      path.join(skeleton.dir, 'capmap.manifest.json'),
      JSON.stringify(
        {
          format: 'capmap-manifest/1',
          capabilities: [{ id: 'tool:write', consumes: { content: { tag: 'content', scope: 'local' } } }],
        },
        null,
        2,
      ),
    )
    const result = scan(skeleton)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /manifest: 1 declaration\(s\) applied, 0 ignored/)
    const ledger = JSON.parse(fs.readFileSync(path.join(skeleton.dir, 'capabilities.json'), 'utf8'))
    assert.deepEqual(ledger.manifest.applied, [{ id: 'tool:write', input: ['content'], output: [], ignored: [] }])
    assert.deepEqual(ledger.manifest.ignored, [])
  })
})
