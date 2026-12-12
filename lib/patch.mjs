/**
 * Minimal, line-oriented reader for DSH loader patch files.
 *
 * It intentionally does not implement YAML: patch files are indentation-based
 * lists of `- id:` rows whose two interesting fields are `name:` and, for
 * preset declarations, the `config:` mapping. Anything it cannot understand is
 * skipped rather than guessed.
 */

const ROW = /^(\s*)- id:\s*(\S+)\s*(?:#.*)?$/
const KV = /^(\s*)([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/

function scalar(value) {
  const v = value.trim()
  if (!v || v.startsWith('!!')) return null
  const quoted = /^(['"])(.*)\1$/.exec(v)
  if (quoted) return quoted[2]
  if (v.startsWith('|') || v.startsWith('>')) return null
  return v.replace(/\s+#.*$/, '')
}

/**
 * @param {string} text patch file contents
 * @returns {{ rows: Array<{id: string, name: string|null}>, presets: Array<any> }}
 */
export function parsePatch(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const rows = []
  let row = null
  let configIndent = -1

  const close = () => {
    if (row) rows.push(row)
    row = null
    configIndent = -1
  }

  for (const line of lines) {
    if (!line.trim() || /^\s*#/.test(line)) continue
    const rowMatch = ROW.exec(line)
    const indent = rowMatch ? rowMatch[1].length : (KV.exec(line)?.[1].length ?? -1)

    if (rowMatch) {
      if (row && indent <= row.indent) close()
      if (!row) {
        row = { id: rowMatch[2], name: null, indent, config: null, preset: null }
        continue
      }
      // A deeper `- id:` is a nested list item (a preset's plugin entry).
      if (row.preset && configIndent >= 0 && indent === configIndent + 4) row.preset.plugins.push(rowMatch[2])
      continue
    }

    if (!row) continue
    const kv = KV.exec(line)
    if (!kv) continue
    const key = kv[2]
    const value = scalar(kv[3])

    if (indent === row.indent + 2) {
      if (key === 'name') row.name = value
      else if (key === 'config') {
        configIndent = indent
        if (row.name === '@deepseek-ai/dsh-agent-preset') {
          row.preset = { loaderRow: row.id, id: null, name: null, description: null, order: null, plugins: [] }
        }
      }
      continue
    }

    if (configIndent >= 0 && indent > configIndent && row.preset) {
      if (indent === configIndent + 2) {
        if (key === 'id') row.preset.id = value
        else if (key === 'name') row.preset.name = value
        else if (key === 'description') row.preset.description = value
        else if (key === 'order') row.preset.order = value === null ? null : Number(value)
      }
    }
  }
  close()

  const minIndent = rows.length ? Math.min(...rows.map((r) => r.indent)) : 0
  const top = rows.filter((r) => r.indent === minIndent)
  return {
    rows: top.map((r) => ({ id: r.id, name: r.name })),
    presets: top
      .map((r) => r.preset)
      .filter(Boolean)
      .map((p) => ({
        id: p.id ?? p.loaderRow.replace(/^preset-/, ''),
        loaderRow: p.loaderRow,
        name: p.name,
        description: p.description,
        order: Number.isFinite(p.order) ? p.order : null,
        pluginCount: p.plugins.length,
      })),
  }
}
