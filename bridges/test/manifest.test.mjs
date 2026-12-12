import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  MANIFEST_FORMAT,
  applyDeclaration,
  bridgeDeclarations,
  loadManifest,
  validateManifest,
} from '../../lib/manifest.mjs'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

function entry(id, semantics) {
  return { id, semantics }
}

test('a declaration outranks the inference for the fields it names', () => {
  const manifest = {
    format: MANIFEST_FORMAT,
    capabilities: [{ id: 'tool:x', consumes: { path: { tag: 'path', scope: 'repo-file' } } }],
  }
  const target = entry('tool:x', {
    scope: 'local',
    input: { path: { tag: 'path', scope: 'local-file' }, note: { tag: 'text', scope: 'local' } },
    output: {},
  })
  const applied = applyDeclaration(target, manifest)
  assert.deepEqual(applied.input, ['path'])
  assert.deepEqual(target.semantics.input.path, { tag: 'path', scope: 'repo-file' })
  // Undeclared fields keep their inferred label.
  assert.deepEqual(target.semantics.input.note, { tag: 'text', scope: 'local' })
  assert.deepEqual(target.semantics.declared, { input: ['path'], output: [] })
})

test('a tool without a declaration is untouched', () => {
  const manifest = { format: MANIFEST_FORMAT, capabilities: [{ id: 'tool:x', consumes: { path: { tag: 'path', scope: 'repo-file' } } }] }
  const other = entry('tool:y', { scope: 'local', input: { path: { tag: 'path', scope: 'local-file' } }, output: {} })
  const before = JSON.parse(JSON.stringify(other))
  applyDeclaration(other, manifest)
  assert.deepEqual(other, before)
})

test('an unknown tag or scope is an error, not a silent hint', () => {
  const bad = {
    format: MANIFEST_FORMAT,
    capabilities: [
      { id: 'tool:x', consumes: { path: { tag: 'document', scope: 'repo-file' } } },
      { id: 'tool:y', consumes: { path: { tag: 'path', scope: 'elsewhere' } } },
    ],
  }
  const errors = validateManifest(bad)
  assert.match(errors.join('\n'), /tag "document" is not in the tag vocabulary/)
  assert.match(errors.join('\n'), /scope "elsewhere" is not in the scope vocabulary/)
})

test('a duplicate id is rejected', () => {
  const errors = validateManifest({
    format: MANIFEST_FORMAT,
    capabilities: [{ id: 'tool:x' }, { id: 'tool:x' }],
  })
  assert.match(errors.join('\n'), /declared twice/)
})

test('a missing manifest is not an error', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-'))
  try {
    const loaded = loadManifest(dir)
    assert.equal(loaded.manifest, null)
    assert.deepEqual(loaded.errors, [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the committed manifest validates', () => {
  const loaded = loadManifest(ROOT)
  assert.deepEqual(loaded.errors, [])
  assert.ok(loaded.manifest, 'capmap.manifest.json should be present')
})

test('the three bridges are declared and each projects only exact or semantic edges', () => {
  const { manifest } = loadManifest(ROOT)
  const declarations = bridgeDeclarations(manifest)
  const names = declarations.map((declaration) => declaration.name).sort()
  assert.deepEqual(names, ['join-lines', 'path-scope-map', 'text-to-file-content'])

  const edges = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))
  for (const declaration of declarations) {
    const out = edges.projections.edges.filter((edge) => edge.from === declaration.id)
    assert.ok(out.length > 0, `${declaration.id} has no projected out-edge`)
    for (const edge of out) {
      assert.ok(['exact', 'semantic'].includes(edge.confidence), `${declaration.id} -> ${edge.to} is ${edge.confidence}`)
      assert.equal(edge.basis, 'manifest')
    }
  }
})

test('a declared pair turns a real edge into basis "manifest"', () => {
  const edges = JSON.parse(fs.readFileSync(path.join(ROOT, 'edges.json'), 'utf8'))
  const edge = edges.edges.find((candidate) => candidate.from === 'tool:web_search' && candidate.to === 'tool:web_fetch')
  assert.ok(edge, 'web_search -> web_fetch should still exist')
  assert.equal(edge.confidence, 'exact')
  assert.equal(edge.basis, 'manifest')
  assert.ok(edges.stats.byBasis.manifest >= 1)
})

test('the scanner applied every declaration to the ledger', () => {
  const { manifest } = loadManifest(ROOT)
  const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, 'capabilities.json'), 'utf8'))
  for (const declaration of manifest.capabilities) {
    if (declaration.kind === 'bridge') continue
    const found = ledger.capabilities.find((capability) => capability.id === declaration.id)
    assert.ok(found, `${declaration.id} is declared but not in the ledger`)
    const declared = found.semantics?.declared ?? { input: [], output: [] }
    for (const field of Object.keys(declaration.consumes ?? {})) assert.ok(declared.input.includes(field), `${declaration.id}.${field}`)
    for (const field of Object.keys(declaration.emits ?? {})) assert.ok(declared.output.includes(field), `${declaration.id}.${field}`)
  }
  assert.ok(ledger.manifest, 'the ledger records that a manifest was applied')
})
