/**
 * `capmap.manifest.json`: a capability's own declaration of what it consumes and
 * emits, in the same controlled (tag, scope) vocabulary the graph uses.
 *
 * Why it exists: tags and scopes are inferred from field names, descriptions and
 * the owning package. That is right often enough to be useful and wrong exactly
 * where a bridge crosses a namespace, because a bridge's intent is not visible in
 * its parameter names. A declaration is therefore trusted above the inference,
 * and an edge whose two sides are both declared is marked `basis: manifest`.
 *
 * Declarations are validated against the same fixed vocabularies. An unknown tag
 * or scope is an error, never a silent hint: a typo must fail the build, not
 * quietly remove an edge.
 *
 * Shape:
 *   {
 *     "format": "capmap-manifest/1",
 *     "capabilities": [
 *       {
 *         "id": "bridge:join-lines" | "tool:read",
 *         "kind": "bridge" | "tool",
 *         "description": "...",
 *         "consumes": { "<field>": { "tag": "...", "scope": "...", "type": "string" } },
 *         "emits":    { "<field>": { "tag": "...", "scope": "...", "type": "string" } }
 *       }
 *     ]
 *   }
 *
 * `$` names a whole-scalar output, matching how lib/semantics.mjs labels root
 * values. `type` is optional and only used for bridge projections.
 */
import fs from 'node:fs'
import path from 'node:path'
import { SCOPES, SCOPE_REFINEMENTS, SEMANTIC_TAGS, UNLABELED } from './semantics.mjs'
import { deepLeaves } from './schema.mjs'

export const MANIFEST_FORMAT = 'capmap-manifest/1'
export const MANIFEST_FILE = 'capmap.manifest.json'

const VALID_SCOPES = new Set([...SCOPES, ...SCOPE_REFINEMENTS])
const VALID_TAGS = new Set([...SEMANTIC_TAGS, UNLABELED])
const VALID_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array'])

/**
 * Read and validate the manifest. A missing file is not an error: the manifest is
 * optional by design.
 *
 * @param {string} root repository root
 * @param {{capabilities?: any[]}} [ledger] validate ids and field names against it
 * @returns {{manifest: any|null, errors: string[]}}
 */
export function loadManifest(root, ledger = null) {
  const file = path.join(root, MANIFEST_FILE)
  if (!fs.existsSync(file)) return { manifest: null, errors: [] }
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    return { manifest: null, errors: [`${MANIFEST_FILE}: invalid JSON (${String(err?.message ?? err)})`] }
  }
  const errors = validateManifest(parsed, ledger)
  return errors.length ? { manifest: null, errors } : { manifest: parsed, errors: [] }
}

/**
 * What each declaration actually did, so a silently ignored entry cannot hide.
 * @param {any} manifest
 * @param {{capabilities: any[]}} ledger
 */
export function planDeclarations(manifest, ledger) {
  const byId = new Map((ledger?.capabilities ?? []).map((entry) => [entry.id, entry]))
  const applied = []
  const ignored = []
  const bridges = []
  for (const declaration of manifest?.capabilities ?? []) {
    if (declaration.kind === 'bridge') {
      bridges.push(declaration.id)
      continue
    }
    const entry = byId.get(declaration.id)
    if (!entry) {
      ignored.push({ id: declaration.id, reason: 'not in the ledger' })
      continue
    }
    const declared = entry.semantics?.declared ?? { input: [], output: [] }
    const input = Object.keys(declaration.consumes ?? {})
    const output = Object.keys(declaration.emits ?? {})
    const missed = [
      ...input.filter((field) => !declared.input.includes(field)).map((field) => `input.${field}`),
      ...output.filter((field) => !declared.output.includes(field)).map((field) => `output.${field}`),
    ]
    if (missed.length === input.length + output.length) {
      ignored.push({ id: declaration.id, reason: `declared field(s) not applied: ${missed.join(', ')}` })
      continue
    }
    applied.push({ id: declaration.id, input, output, ignored: missed })
  }
  return { applied, ignored, bridges }
}

/**
 * @param {any} manifest
 * @param {{capabilities?: any[]}} [ledger] when given, ids and field names are
 *   checked against the real ledger; without it only the vocabularies are checked
 * @returns {string[]}
 */
export function validateManifest(manifest, ledger = null) {
  const errors = []
  if (manifest?.format !== MANIFEST_FORMAT) errors.push(`format must be "${MANIFEST_FORMAT}"`)
  const capabilities = manifest?.capabilities
  if (!Array.isArray(capabilities)) {
    errors.push('capabilities must be an array')
    return errors
  }
  const byId = ledger ? new Map((ledger.capabilities ?? []).map((entry) => [entry.id, entry])) : null
  const ids = new Set()
  for (const [index, entry] of capabilities.entries()) {
    const where = `capabilities[${index}]`
    if (typeof entry?.id !== 'string' || !entry.id) {
      errors.push(`${where}.id must be a non-empty string`)
      continue
    }
    if (ids.has(entry.id)) errors.push(`${where}.id "${entry.id}" is declared twice`)
    ids.add(entry.id)
    for (const side of ['consumes', 'emits']) {
      const fields = entry[side]
      if (fields === undefined) continue
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
        errors.push(`${where}.${side} must be an object`)
        continue
      }
      for (const [field, label] of Object.entries(fields)) {
        const detail = `${where}.${side}["${field}"]`
        if (!label || typeof label !== 'object') {
          errors.push(`${detail} must be an object`)
          continue
        }
        if (!VALID_TAGS.has(label.tag)) errors.push(`${detail}.tag "${label.tag}" is not in the tag vocabulary`)
        if (!VALID_SCOPES.has(label.scope)) errors.push(`${detail}.scope "${label.scope}" is not in the scope vocabulary`)
        if (label.type !== undefined && !VALID_TYPES.has(label.type)) {
          errors.push(`${detail}.type "${label.type}" is not a JSON type`)
        }
        if (byId && entry.kind !== 'bridge') {
          const known = byId.get(entry.id)
          const schema = side === 'consumes' ? known?.inputSchema : known?.outputSchema
          if (!schema || typeof schema !== 'object') {
            errors.push(`${detail}: "${entry.id}" has no ${side === 'consumes' ? 'input' : 'output'} schema to declare against`)
            continue
          }
          const properties = schema.properties ?? {}
          const acceptsRoot = field === '$' && !schema.properties
          // Output values are consumed by leaf name as well as top-level field
          // name (`sources[].url` is addressed as `url` by the graph), so an emit
          // may name either. Inputs are always top-level parameters.
          const leafNames =
            side === 'emits'
              ? new Set(deepLeaves(schema).map((leaf) => leaf.name))
              : new Set()
          if (!Object.prototype.hasOwnProperty.call(properties, field) && !acceptsRoot && !leafNames.has(field)) {
            errors.push(
              `${detail}: "${entry.id}" has no ${side === 'consumes' ? 'input' : 'output'} field "${field}" ` +
                `(known: ${Object.keys(properties).join(', ') || 'none'})`,
            )
          }
        }
      }
    }
  }
  if (byId) {
    for (const entry of capabilities) {
      if (typeof entry?.id !== 'string' || entry.kind === 'bridge') continue
      if (!byId.has(entry.id)) {
        errors.push(`capabilities: id "${entry.id}" is not in the ledger (typo, or the ledger is older than the manifest)`)
      }
    }
  }
  return errors
}

/**
 * A declaration for one capability id, or null.
 * @param {any} manifest
 * @param {string} id
 */
export function declarationFor(manifest, id) {
  if (!manifest || !Array.isArray(manifest.capabilities)) return null
  return manifest.capabilities.find((entry) => entry.id === id) ?? null
}

/**
 * Override the inferred labels of one ledger entry with its declaration.
 * Declared fields win; every undeclared field keeps the inferred label, so a tool
 * without a declaration is untouched.
 *
 * @param {any} entry
 * @param {any} manifest
 * @returns {{input: string[], output: string[]}} the overridden field names
 */
export function applyDeclaration(entry, manifest) {
  const declaration = declarationFor(manifest, entry.id)
  const applied = { input: [], output: [] }
  if (!declaration) return applied
  for (const side of ['input', 'output']) {
    const declared = declaration[side === 'input' ? 'consumes' : 'emits']
    if (!declared) continue
    entry.semantics[side] = entry.semantics[side] ?? {}
    for (const [field, label] of Object.entries(declared)) {
      entry.semantics[side][field] = { tag: label.tag, scope: label.scope }
      applied[side].push(field)
    }
  }
  if (applied.input.length || applied.output.length) {
    entry.semantics.declared = applied
  }
  return applied
}

/**
 * Bridge declarations, normalized for the projection step in tools/edges.mjs.
 * @param {any} manifest
 */
export function bridgeDeclarations(manifest) {
  if (!manifest || !Array.isArray(manifest.capabilities)) return []
  return manifest.capabilities
    .filter((entry) => entry.kind === 'bridge' && entry.emits && Object.keys(entry.emits).length)
    .map((entry) => ({
      id: entry.id.startsWith('bridge:') ? entry.id : `bridge:${entry.id}`,
      name: entry.id.replace(/^bridge:/, ''),
      description: entry.description ?? null,
      consumes: entry.consumes ?? {},
      emits: entry.emits,
    }))
    .sort((a, b) => a.id.localeCompare(b.id))
}
