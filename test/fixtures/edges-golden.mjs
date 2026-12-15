/**
 * Hand-written golden fixture for the edge rules in tools/edges.mjs.
 *
 * This is the only test that can catch "the rule itself is wrong": every value
 * here (schema, labels, expectation, why) is written by hand from the published
 * rule definitions, never copied from generated output. If a rule changes, this
 * file must fail until the change is deliberate.
 *
 * Rules being pinned (see tools/edges.mjs header):
 *   exact      same field name + JSON type + tag + scope
 *   semantic   different field name + same JSON type + tag + scope
 *   type-only  only the name and type line up (tag/scope differ) — never used by chain
 *   semantic/type-only never bridge namespace tags (name/id) across different names
 *   chain safe mode refuses a destructive or irreversible target, even with a
 *   perfect edge; --allow-destructive is what bypasses that gate
 */

/** Minimal ledger entries: only the fields edges.mjs actually reads. */
const entry = (id, fields) => ({
  id: `tool:${id}`,
  kind: 'tool',
  name: id,
  description: fields.description ?? '',
  inputSchema: fields.inputSchema ?? { type: 'object', properties: {} },
  outputSchema: fields.outputSchema ?? null,
  sideEffects: fields.sideEffects ?? 'read',
  irreversible: fields.irreversible ?? false,
  typeSignature: fields.typeSignature ?? { input: null, output: null },
  semantics: {
    scope: fields.scope ?? 'local',
    input: fields.input ?? {},
    output: fields.output ?? {},
  },
})

export const ledger = {
  format: 'dsh-capabilities/1',
  capabilities: [
    // Producer: emits a path and a content string, both with explicit labels.
    entry('writer', {
      description: 'Write a file.',
      outputSchema: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
      },
      output: { path: { tag: 'path', scope: 'local-file' }, content: { tag: 'content', scope: 'local' } },
      typeSignature: { input: 'object{}', output: 'object{content:string,path:string}' },
    }),
    // Consumer 1: same field name, type, tag and scope -> exact.
    entry('copy_exact', {
      description: 'Consume the same path field.',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      input: { path: { tag: 'path', scope: 'local-file' } },
    }),
    // Consumer 2: different field name, same type/tag/scope -> semantic.
    entry('copy_semantic', {
      description: 'Consume a differently named path field.',
      inputSchema: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] },
      input: { file_path: { tag: 'path', scope: 'local-file' } },
    }),
    // Consumer 3: same field name and type, but a different scope -> type-only.
    entry('copy_typeonly', {
      description: 'Consume a path field in another namespace.',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
      input: { path: { tag: 'path', scope: 'external' } },
    }),
    // Consumer 4: perfect exact edge, but the target is destructive + irreversible.
    entry('destroyer', {
      description: 'Delete everything at a path.',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      input: { path: { tag: 'path', scope: 'local-file' } },
      sideEffects: 'destructive',
      irreversible: true,
    }),
    // Namespace-tag pair: both sides are `id` in `repo`, names differ -> no edge.
    entry('idmaker', {
      description: 'Return an id.',
      outputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      output: { id: { tag: 'id', scope: 'repo' } },
      typeSignature: { input: 'object{}', output: 'object{id:string}' },
    }),
    entry('iduser', {
      description: 'Take a different id.',
      inputSchema: { type: 'object', properties: { other_id: { type: 'string' } }, required: ['other_id'] },
      input: { other_id: { tag: 'id', scope: 'repo' } },
    }),
  ],
}

/** Every edge the fixture must produce, with the reason it must exist. */
export const expectations = [
  {
    from: 'tool:writer',
    to: 'tool:copy_exact',
    confidence: 'exact',
    basis: 'field+tag+scope',
    provides: ['path'],
    why: 'both sides declare the field name `path`, type string, tag path and scope local-file',
  },
  {
    from: 'tool:writer',
    to: 'tool:copy_semantic',
    confidence: 'semantic',
    basis: 'tag+scope',
    provides: ['file_path'],
    why: 'writer.path and copy_semantic.file_path share type string, tag path and scope local-file',
  },
  {
    from: 'tool:writer',
    to: 'tool:copy_typeonly',
    confidence: 'type-only',
    basis: 'name-only',
    provides: ['path'],
    why: 'same field name and type, but scope local-file vs external, so only the type lines up',
  },
  {
    from: 'tool:writer',
    to: 'tool:destroyer',
    confidence: 'exact',
    basis: 'field+tag+scope',
    provides: ['path'],
    why: 'the edge itself is exact; safe `chain` must still refuse it because the target is destructive/irreversible',
  },
]

/** Pairs that must NOT produce an edge. */
export const noEdge = [
  {
    from: 'tool:idmaker',
    to: 'tool:iduser',
    why: 'name/id are namespace tags: a different field name never becomes semantic or type-only',
  },
]

/** Safe mode refuses the destructive target; --allow-destructive admits it. */
export const destructiveGate = {
  from: 'tool:writer',
  to: 'tool:destroyer',
  safe: null,
  allowDestructive: 1,
}
