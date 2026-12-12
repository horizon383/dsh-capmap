/**
 * Controlled semantic tags and namespaces for tool fields.
 *
 * A field is labelled with exactly one `{ tag, scope }` pair:
 *   tag   — what kind of value it is (path, url, text, ...);
 *   scope — which namespace that value lives in (local filesystem, git repo,
 *           Notion workspace, the team, ...).
 *
 * Both vocabularies are fixed. Anything that cannot be decided is `unlabeled`
 * (tag) or `unknown` (scope), never a guess.
 *
 * Sources, in priority order:
 *   a) the field's own name and description keywords;
 *   b) the owning tool's description (root scalar output; pagination vs content
 *      offset);
 *   c) the JSON shape;
 *   d) the tool's package / MCP server for the scope, then the field for the
 *      path/id refinement;
 *   e) otherwise unlabeled / unknown.
 */

/** The complete tag vocabulary. */
export const SEMANTIC_TAGS = [
  'path',
  'dir',
  'url',
  'query',
  'pattern',
  'text',
  'content',
  'code',
  'json',
  'id',
  'name',
  'offset',
  'cursor',
  'count',
  'image',
  'none',
]

export const UNLABELED = 'unlabeled'

/** The base scope vocabulary. */
export const SCOPES = ['local', 'repo', 'notion', 'memory', 'team', 'session', 'job', 'connector', 'external', 'unknown']

/** Allowed refined scopes for path/dir fields. */
export const SCOPE_REFINEMENTS = ['local-file', 'local-dir', 'repo-file', 'repo-dir']

/**
 * Ordered keyword rules; first match wins. Matching is done on the field NAME
 * first, then on its description, so a field named `description` stays text even
 * when its prose mentions a command.
 */
const RULES = [
  ['image', /\b(image|img|photo|picture|screenshot|avatar|thumbnail|icon)\b/],
  ['url', /\b(url|uri|href|link)\b|https?:\/\//],
  ['dir', /\b(directory|folder|work ?dir|cwd|root)\b/],
  ['path', /\b(path|file ?path|filename|filepath)\b/],
  ['pattern', /\b(pattern|regex|regexp|glob|match pattern)\b/],
  ['query', /\b(query|search|keyword|needle|question)\b/],
  ['code', /\b(code|script|command|cmd|patch|diff|shell|program|expression)\b/],
  ['content', /\b(content|body|markdown|document|payload|file contents?)\b/],
  ['text', /\b(text|message|output|summary|description|reason|note|log|report|html)\b/],
  ['id', /\b(id|identifier|uuid|callid|call id|sessionid|session id|messageid|message id)\b/],
  ['name', /\b(name|title|label|display name)\b/],
  ['offset', /\b(offset|position|start|line start|skip)\b/],
  ['count', /\b(limit|count|total|size|max|min|length|bytes|width|height|index|number|quantity|maxresults|top)\b/],
  ['json', /\b(data|json|meta|metadata|config|state|params|parameters|arguments|result|response|entry|record|item|value|structure|schema)\b/],
  ['none', /\b(enabled|flag|mode|action|type|kind|format|level|priority|status|option|choice)\b/],
]

function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[_-]/g, ' ')
}

function keywordTag(text) {
  const hay = normalize(text)
  for (const [tag, pattern] of RULES) if (pattern.test(hay)) return tag
  return null
}

function firstLine(text) {
  return String(text ?? '').split('\n')[0]
}

function toolTendency(toolDescription) {
  const line = firstLine(toolDescription).toLowerCase()
  if (/\burl\b|https?:\/\//.test(line)) return 'url'
  if (/\bimage\b|\bphoto\b|\bscreenshot\b/.test(line)) return 'image'
  if (/\bfile ?path\b|\bpath\b/.test(line)) return 'path'
  if (/\bdirectory\b/.test(line)) return 'dir'
  if (/\bsearch query\b|\bquery\b/.test(line)) return 'query'
  if (/\btext\b|\bcontent\b|\bmessage\b/.test(line)) return 'text'
  return null
}

function isPagination(fieldName, fieldDescription, toolDescription) {
  const field = `${fieldName} ${fieldDescription ?? ''}`.toLowerCase()
  const tool = firstLine(toolDescription).toLowerCase()
  if (!/offset|skip|position|start|page/.test(field)) return false
  const paginationField = /zero-?based|pagination|\bskip\b|page ?size|directory offset/.test(field)
  const listingTool = /^(list|search|browse|explore|query)\b|\bpaginat/.test(tool)
  return paginationField || (listingTool && /offset|page/.test(field))
}

/** Tag one field (the value kind only; `scopeForField` adds the namespace). */
export function tagField(name, schema, toolDescription = '', options = {}) {
  const description = typeof schema?.description === 'string' ? schema.description : ''
  const fromWords = keywordTag(name) ?? keywordTag(description)

  if (fromWords === 'offset' && isPagination(name, description, toolDescription)) return 'cursor'
  if (fromWords === 'offset') return 'offset'

  if (fromWords) {
    if (schema?.type === 'number' || schema?.type === 'integer') {
      if (fromWords === 'id' || fromWords === 'name') return fromWords
      return 'count'
    }
    return fromWords
  }

  if (options.root && (schema?.type === 'string' || !schema?.type)) {
    const tendency = toolTendency(toolDescription)
    if (tendency) return tendency
  }

  if (Array.isArray(schema?.enum) && schema.enum.length) return 'none'
  if (schema?.type === 'boolean') return 'none'
  if (schema?.type === 'object' || schema?.type === 'array') return 'json'
  if (schema?.type === 'number' || schema?.type === 'integer') return 'count'
  return UNLABELED
}

/** Packages whose tools operate on one well-known namespace. */
const PACKAGE_SCOPE = {
  '@deepseek-ai/dsh-tool-fs': 'local',
  '@deepseek-ai/dsh-tool-fs-search': 'local',
  '@deepseek-ai/dsh-tool-pwsh': 'local',
  '@deepseek-ai/dsh-tool-working-directory': 'local',
  '@deepseek-ai/dsh-tool-workspace-dependencies': 'local',
  '@deepseek-ai/dsh-plugin-manager': 'local',
  '@deepseek-ai/dsh-terminal-panel': 'session',
  '@deepseek-ai/dsh-tool-web': 'external',
  '@deepseek-ai/dsh-tool-jobs': 'job',
  '@deepseek-ai/dsh-tool-schedule': 'session',
  '@deepseek-ai/dsh-tool-cordis': 'session',
  '@deepseek-ai/dsh-plan-mode': 'session',
  '@deepseek-ai/dsh-tool-present': 'session',
  '@deepseek-ai/dsh-tool-skill': 'session',
  '@deepseek-ai/dsh-tool-todo': 'session',
  '@deepseek-ai/dsh-mcp-resources': 'external',
  'dsh-context-aging': 'session',
}

/** DS Bot tool names whose namespace is clear from the name alone. */
const TOOL_SCOPE = {
  memory: ['bot_remember', 'bot_forget', 'bot_recall'],
  team: [
    'list_bots', 'delegate_work', 'ask_back', 'answer_work', 'cancel_work', 'note_bot', 'update_bot',
    'list_bot_models', 'list_capabilities', 'save_capability', 'delete_capability', 'attach_capability',
    'detach_capability',
  ],
  external: ['mail_search', 'mail_read', 'mail_draft', 'mail_send', 'mail_update', 'read_browser', 'request_connector', 'retry_connector', 'list_connectors'],
  session: ['ask_user', 'show_view', 'present', 'prepare_ds_bot_issue', 'approve_agent_action', 'read_own_chat'],
  local: ['request_secret', 'list_secrets'],
}

/**
 * The namespace a capability operates in, from its kind, package and MCP server.
 * @param {any} entry
 * @returns {string}
 */
export function toolScope(entry) {
  const pkg = entry?.source?.package ?? null
  if (pkg && PACKAGE_SCOPE[pkg]) return PACKAGE_SCOPE[pkg]
  if (pkg === 'connector:github') return 'repo'
  if (pkg === 'connector:notion') return 'notion'
  if (typeof pkg === 'string' && pkg.startsWith('connector:')) return 'external'
  if (pkg === 'ds-bot') {
    for (const [scope, names] of Object.entries(TOOL_SCOPE)) if (names.includes(entry.name)) return scope
  }
  return 'unknown'
}

const DIR_WORDS = /\b(directory|folder|dir|cwd|work ?dir|root|search in|workspace)\b/i

/**
 * Refine a field's scope from its tag and the base namespace.
 * Only path/dir get a file/dir refinement; id keeps a domain only when the tool
 * already says which domain it is.
 * @param {string} tag
 * @param {string} name
 * @param {any} schema
 * @param {string} base
 */
export function scopeForField(tag, name, schema, base) {
  if (!base || base === 'unknown') return 'unknown'
  if (tag === 'path' || tag === 'dir') {
    if (base === 'local' || base === 'session') {
      const hay = `${name} ${schema?.description ?? ''}`
      return DIR_WORDS.test(hay) ? 'local-dir' : 'local-file'
    }
    if (base === 'repo') {
      const hay = `${name} ${schema?.description ?? ''}`
      return DIR_WORDS.test(hay) ? 'repo-dir' : 'repo-file'
    }
    return 'unknown'
  }
  if (tag === 'id') {
    if (base === 'job' || base === 'connector' || base === 'session') return base
    return 'unknown'
  }
  return base
}

/**
 * Label every field of one schema.
 * Object schemas yield `{ "<field>": {tag, scope} }`; a root scalar or array
 * uses the key `$`.
 *
 * @param {any} schema
 * @param {string} [toolDescription]
 * @param {string} [baseScope]
 * @returns {Record<string, {tag: string, scope: string}>}
 */
export function tagSchema(schema, toolDescription = '', baseScope = 'unknown') {
  const labels = {}
  if (!schema || typeof schema !== 'object') return labels
  const properties = schema.properties
  if (properties && typeof properties === 'object' && Object.keys(properties).length) {
    for (const name of Object.keys(properties).sort()) {
      const tag = tagField(name, properties[name], toolDescription)
      labels[name] = { tag, scope: scopeForField(tag, name, properties[name], baseScope) }
    }
    return labels
  }
  const tag = tagField('$', schema, toolDescription, { root: true })
  labels.$ = { tag, scope: scopeForField(tag, '$', schema, baseScope) }
  return labels
}

/**
 * Attach `semantics.scope` (the tool's own namespace) plus `semantics.input` and
 * `semantics.output` field labels to one ledger entry.
 * @param {any} entry
 */
export function attachSemantics(entry) {
  const scope = toolScope(entry)
  entry.semantics = {
    scope,
    input: entry.inputSchema ? tagSchema(entry.inputSchema, entry.description ?? '', scope) : {},
    output: entry.outputSchema ? tagSchema(entry.outputSchema, entry.description ?? '', scope) : {},
  }
  return entry
}

/** Read one field label safely; old ledgers stored a bare tag string. */
export function labelOf(labels, name) {
  const value = labels?.[name]
  if (!value) return { tag: UNLABELED, scope: 'unknown' }
  if (typeof value === 'string') return { tag: value, scope: 'unknown' }
  return { tag: value.tag ?? UNLABELED, scope: value.scope ?? 'unknown' }
}
