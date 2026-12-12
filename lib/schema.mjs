/**
 * Schema normalization and coarse type signatures.
 *
 * DSH tool definitions declare `required: true` inline on each property; the
 * registry compiles that into a JSON Schema `required` array. `normalizeSchema`
 * performs the same conversion so an input schema captured from the runtime and
 * an output schema read from a package source can be compared.
 *
 * `typeSignature` deliberately stays shallow: it is only used to decide whether
 * one value can be handed to another tool, not to understand meaning.
 */

const SCALARS = new Set(['string', 'number', 'boolean', 'null'])

/** @param {any} node @returns {any} */
export function normalizeSchema(node) {
  if (!node || typeof node !== 'object') return node
  const out = { ...node }

  if (out.properties && typeof out.properties === 'object') {
    const required = new Set(Array.isArray(out.required) ? out.required : [])
    const properties = {}
    for (const key of Object.keys(out.properties).sort()) {
      let value = normalizeSchema(out.properties[key])
      if (value && typeof value === 'object' && 'required' in value) {
        if (value.required === true) required.add(key)
        const { required: _ignored, ...rest } = value
        value = rest
      }
      properties[key] = value
    }
    out.properties = properties
    if (required.size) out.required = [...required].sort()
    else delete out.required
  }

  if (out.items) out.items = normalizeSchema(out.items)
  for (const key of ['oneOf', 'anyOf', 'allOf']) {
    if (Array.isArray(out[key])) out[key] = out[key].map(normalizeSchema)
  }
  if (out.additionalProperties && typeof out.additionalProperties === 'object') {
    out.additionalProperties = normalizeSchema(out.additionalProperties)
  }
  return out
}

/**
 * Coarse, comparable signature such as `string`, `string[]`, or
 * `object{path:string,size:number}`.
 *
 * @param {any} schema
 * @param {number} [depth]
 * @returns {string}
 */
export function typeSignature(schema, depth = 0) {
  if (!schema || typeof schema !== 'object') return 'unknown'

  for (const key of ['oneOf', 'anyOf']) {
    if (Array.isArray(schema[key]) && schema[key].length) {
      const parts = [...new Set(schema[key].map((s) => typeSignature(s, depth + 1)))].sort()
      return parts.length === 1 ? parts[0] : `union<${parts.join('|')}>`
    }
  }

  let type = schema.type
  if (Array.isArray(type)) {
    const parts = [...new Set(type.map((t) => typeSignature({ ...schema, type: t }, depth + 1)))].sort()
    return parts.length === 1 ? parts[0] : `union<${parts.join('|')}>`
  }
  if (!type && schema.properties) type = 'object'
  if (!type) return 'unknown'
  if (type === 'integer') type = 'number'

  if (type === 'object') {
    const properties = schema.properties ?? {}
    const keys = Object.keys(properties).sort()
    if (!keys.length) return 'object{}'
    if (depth >= 4) return 'object{}'
    const body = keys.map((k) => `${k}:${typeSignature(properties[k], depth + 1)}`).join(',')
    return `object{${body}}`
  }

  if (type === 'array') {
    const inner = typeSignature(schema.items, depth + 1)
    if (SCALARS.has(inner)) return `${inner}[]`
    return `array<${inner}>`
  }

  return SCALARS.has(type) ? type : 'unknown'
}

/** The top-level shape of a signature, for coarse compatibility. */
export function topType(signature) {
  if (!signature || signature === 'unknown') return 'unknown'
  if (signature.endsWith('[]') || signature.startsWith('array<')) return 'array'
  if (signature.startsWith('object{')) return 'object'
  if (signature.startsWith('union<')) return 'union'
  return signature
}

/** Object properties of a schema, sorted, as `{name, signature, required}`. */
export function objectFields(schema) {
  if (!schema || typeof schema !== 'object' || !schema.properties) return []
  const required = new Set(Array.isArray(schema.required) ? schema.required : [])
  return Object.keys(schema.properties)
    .sort()
    .map((name) => ({
      name,
      signature: typeSignature(schema.properties[name]),
      required: required.has(name),
      schema: schema.properties[name],
    }))
}

/**
 * Walk a schema and yield every scalar/array-of-scalar leaf with its dotted
 * path (`lines[].text`), bounded by depth. Used for nested hand-off candidates.
 */
export function deepLeaves(schema, depth = 0, prefix = '') {
  const out = []
  if (!schema || typeof schema !== 'object' || depth > 3) return out
  const properties = schema.properties ?? {}
  for (const name of Object.keys(properties).sort()) {
    const child = properties[name]
    const sig = typeSignature(child, depth)
    const path = prefix ? `${prefix}.${name}` : name
    if (child?.type === 'array') {
      const inner = child.items
      const innerSig = typeSignature(inner, depth + 1)
      if (inner && inner.type === 'object') out.push(...deepLeaves(inner, depth + 1, `${path}[]`))
      else if (SCALARS.has(innerSig)) out.push({ path: `${path}[]`, name, signature: innerSig, schema: inner })
      continue
    }
    if (child?.type === 'object') {
      out.push(...deepLeaves(child, depth + 1, path))
      continue
    }
    if (SCALARS.has(sig)) out.push({ path, name, signature: sig, schema: child })
  }
  return out
}
