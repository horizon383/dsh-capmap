/**
 * Side-effect classification.
 *
 * `sideEffects` is one of the ledger levels, ordered by risk:
 *   read < local-write < network < spend < destructive
 * plus `unknown` for capabilities whose effect cannot be decided statically.
 *
 * Every entry also carries:
 *   writes      none | local | remote
 *   irreversible  true when an effect cannot be undone through the same API
 *   basis       manual-review | heuristic | unknown
 *   note        one line on why
 *
 * The rules are deliberately conservative: a tool that can execute arbitrary
 * code is `unknown`, not `read`.
 */

export const LEVELS = ['read', 'local-write', 'network', 'spend', 'destructive']

/** @typedef {'read'|'local-write'|'network'|'spend'|'destructive'|'unknown'} Level */

const M = (sideEffects, writes, irreversible, note) => ({
  sideEffects,
  writes,
  irreversible,
  basis: 'manual-review',
  note,
})

/** Tools that only read host state or render UI. */
const READ = [
  'load_workspace_dependencies',
  'context_aging_report',
  'context_aging_recall',
  'terminal_read',
  'terminal_list',
  'user_terminal_list',
  'user_terminal_read',
  'job_output',
  'job_list',
  'present',
  'read',
  'glob',
  'grep',
  'skill',
  'read_image',
  'cordis_inspect_list',
  'cordis_inspect_query',
  'schedule_list',
  'schedule_view',
  'list_bots',
  'list_bot_models',
  'list_capabilities',
  'read_own_chat',
  'bot_recall',
  'list_secrets',
  'list_connectors',
  'approve_agent_action',
  'ask_user',
  'show_view',
  'prepare_ds_bot_issue',
]

/** Tools that change local files, the session log, or the profile. */
const LOCAL_WRITE = [
  'write',
  'edit',
  'todo_write',
  'exit_plan_mode',
  'working_directory',
  'schedule_create',
  'schedule_edit',
  'save_capability',
  'attach_capability',
  'detach_capability',
  'bot_remember',
  'bot_forget',
  'note_bot',
  'update_bot',
  'request_secret',
  'plugin_manager',
  'terminal_open',
  'terminal_close',
  'terminal_signal',
  'job_kill',
  'ask_back',
  'answer_work',
  'cancel_work',
]

/** Tools whose primary effect crosses the network. */
const NETWORK = [
  'web_search',
  'web_fetch',
  'request_connector',
  'retry_connector',
  'list_mcp_resources',
  'list_mcp_resource_templates',
  'read_mcp_resource',
  'mail_search',
  'mail_read',
  'mail_draft',
  'mail_update',
  'read_browser',
]

const MANUAL = new Map()
for (const name of READ) MANUAL.set(name, M('read', 'none', false, 'reads host state or renders a view'))
for (const name of LOCAL_WRITE) MANUAL.set(name, M('local-write', 'local', false, 'changes local files, session state, or the profile'))
for (const name of NETWORK) MANUAL.set(name, M('network', 'remote', false, 'talks to a remote service'))

MANUAL.set('delegate_work', M('spend', 'local', false, 'runs another agent, which consumes model tokens'))
MANUAL.set('delete_capability', M('destructive', 'remote', true, 'removes a shared capability from every Bot and pack'))
MANUAL.set('mail_send', M('destructive', 'remote', true, 'sends mail that cannot be unsent'))
MANUAL.set('request_secret', M('local-write', 'local', false, 'stores a secret in the vault'))
MANUAL.set('request_connector', M('network', 'remote', false, 'starts an OAuth connection; no data is written until the user approves'))
MANUAL.set('pwsh', M('unknown', 'local', false, 'arbitrary PowerShell: can read, write, and (depending on the sandbox) reach the network'))
MANUAL.set('terminal_send', M('unknown', 'local', false, 'types into a live shell, which can do anything that shell can do'))
MANUAL.set('plugin_manager', M('local-write', 'local', true, 'can install, disable, or remove plugins; removal is not automatically undone'))
MANUAL.set('job_kill', M('local-write', 'local', true, 'terminates a running background job; its work is lost'))
MANUAL.set('terminal_signal', M('local-write', 'local', true, 'SIGKILL/SIGTERM can kill a running process'))
MANUAL.set('show_view', M('read', 'none', false, 'draws a view in the conversation'))
MANUAL.set('ask_user', M('read', 'none', false, 'asks the user; ends the turn'))
MANUAL.set('present', M('read', 'none', false, 'declares existing files as deliverables; copies nothing'))

const GITHUB_READ = /^(get_|list_|search_|ui_get$|issue_read$|pull_request_read$)/

function github(tool) {
  if (tool === 'delete_file') {
    return { sideEffects: 'destructive', writes: 'remote', irreversible: true, basis: 'heuristic', note: 'deletes a file in a Git repository' }
  }
  if (GITHUB_READ.test(tool)) {
    return { sideEffects: 'network', writes: 'none', irreversible: false, basis: 'heuristic', note: 'reads Git repository data over the network' }
  }
  return {
    sideEffects: 'network',
    writes: 'remote',
    irreversible: tool === 'merge_pull_request',
    basis: 'heuristic',
    note: tool === 'merge_pull_request' ? 'merges a pull request' : 'mutates remote Git repository state',
  }
}

function notion(tool) {
  if (/^notion-delete-/.test(tool) || /^notion-cancel-/.test(tool)) {
    return { sideEffects: 'destructive', writes: 'remote', irreversible: true, basis: 'heuristic', note: 'deletes or cancels remote Notion content' }
  }
  if (/^notion-(spawn-session|send-message-to-session|stop-session)$/.test(tool)) {
    return { sideEffects: 'spend', writes: 'remote', irreversible: false, basis: 'heuristic', note: 'starts or drives a Notion agent session, which consumes model work' }
  }
  if (/^notion-(search|fetch|get-|list-|query-|read-|watch|view-version|get-version-changes)/.test(tool)) {
    return { sideEffects: 'network', writes: 'none', irreversible: false, basis: 'heuristic', note: 'reads Notion content over the network' }
  }
  return { sideEffects: 'network', writes: 'remote', irreversible: false, basis: 'heuristic', note: 'mutates remote Notion content' }
}

function mcp(server, tool) {
  if (server === 'github') return github(tool)
  if (server === 'notion') return notion(tool)
  return { sideEffects: 'network', writes: 'remote', irreversible: false, basis: 'unknown', note: 'unknown MCP server: remote effect not reviewed' }
}

/**
 * @param {string} name runtime tool name
 * @returns {{sideEffects: Level, writes: string, irreversible: boolean, basis: string, note: string}}
 */
export function classifyTool(name) {
  if (!name) return { sideEffects: 'unknown', writes: 'unknown', irreversible: false, basis: 'unknown', note: 'no name' }
  if (MANUAL.has(name)) return MANUAL.get(name)

  const mcpMatch = /^mcp__([a-z0-9_-]+)__(.+)$/.exec(name)
  if (mcpMatch) return mcp(mcpMatch[1], mcpMatch[2])

  return { sideEffects: 'unknown', writes: 'unknown', irreversible: false, basis: 'unknown', note: 'not in the reviewed rule table' }
}

/** Package that owns a runtime tool name, when it is known from the shipped layout. */
const TOOL_PACKAGES = {
  read: '@deepseek-ai/dsh-tool-fs',
  write: '@deepseek-ai/dsh-tool-fs',
  edit: '@deepseek-ai/dsh-tool-fs',
  read_image: '@deepseek-ai/dsh-tool-fs',
  glob: '@deepseek-ai/dsh-tool-fs-search',
  grep: '@deepseek-ai/dsh-tool-fs-search',
  pwsh: '@deepseek-ai/dsh-tool-pwsh',
  skill: '@deepseek-ai/dsh-tool-skill',
  web_search: '@deepseek-ai/dsh-tool-web',
  web_fetch: '@deepseek-ai/dsh-tool-web',
  todo_write: '@deepseek-ai/dsh-tool-todo',
  cordis_inspect_list: '@deepseek-ai/dsh-tool-cordis',
  cordis_inspect_query: '@deepseek-ai/dsh-tool-cordis',
  job_output: '@deepseek-ai/dsh-tool-jobs',
  job_list: '@deepseek-ai/dsh-tool-jobs',
  job_kill: '@deepseek-ai/dsh-tool-jobs',
  schedule_create: '@deepseek-ai/dsh-tool-schedule',
  schedule_list: '@deepseek-ai/dsh-tool-schedule',
  schedule_view: '@deepseek-ai/dsh-tool-schedule',
  schedule_edit: '@deepseek-ai/dsh-tool-schedule',
  present: '@deepseek-ai/dsh-tool-present',
  load_workspace_dependencies: '@deepseek-ai/dsh-tool-workspace-dependencies',
  working_directory: '@deepseek-ai/dsh-tool-working-directory',
  terminal_open: '@deepseek-ai/dsh-terminal-panel',
  terminal_send: '@deepseek-ai/dsh-terminal-panel',
  terminal_read: '@deepseek-ai/dsh-terminal-panel',
  terminal_signal: '@deepseek-ai/dsh-terminal-panel',
  terminal_close: '@deepseek-ai/dsh-terminal-panel',
  terminal_list: '@deepseek-ai/dsh-terminal-panel',
  user_terminal_list: '@deepseek-ai/dsh-terminal-panel',
  user_terminal_read: '@deepseek-ai/dsh-terminal-panel',
  plugin_manager: '@deepseek-ai/dsh-plugin-manager',
  exit_plan_mode: '@deepseek-ai/dsh-plan-mode',
  list_mcp_resources: '@deepseek-ai/dsh-mcp-resources',
  list_mcp_resource_templates: '@deepseek-ai/dsh-mcp-resources',
  read_mcp_resource: '@deepseek-ai/dsh-mcp-resources',
  context_aging_report: 'dsh-context-aging',
  context_aging_recall: 'dsh-context-aging',
}

/** Tool names the DS Bot layer adds on top of the Harness. */
const DS_BOT_TOOLS = new Set([
  'list_bots', 'delegate_work', 'ask_back', 'answer_work', 'cancel_work', 'note_bot', 'update_bot',
  'list_bot_models', 'ask_user', 'show_view', 'list_capabilities', 'save_capability', 'delete_capability',
  'attach_capability', 'detach_capability', 'prepare_ds_bot_issue', 'read_own_chat', 'bot_remember',
  'bot_forget', 'bot_recall', 'request_secret', 'list_secrets', 'list_connectors', 'retry_connector',
  'request_connector', 'mail_search', 'mail_read', 'mail_draft', 'mail_send', 'mail_update', 'read_browser',
  'approve_agent_action',
])

/** @param {string} name */
export function toolLayer(name) {
  if (/^mcp__/.test(name)) return 'mcp'
  if (DS_BOT_TOOLS.has(name)) return 'ds-bot'
  return 'dsh'
}

/** @param {string} name */
export function toolPackage(name) {
  if (/^mcp__/.test(name)) return null
  return TOOL_PACKAGES[name] ?? (DS_BOT_TOOLS.has(name) ? 'ds-bot' : null)
}
