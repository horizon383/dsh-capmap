#!/usr/bin/env node
/**
 * join-lines — the `read` tool returns `lines: [{number, text}]`; most file
 * consumers want one string. This converts the array back into text.
 *
 * What it cannot recover: `read` strips line terminators, so the original EOL
 * style (LF vs CRLF) and whether the file ended with a newline are not in the
 * output. The caller chooses both, and the default is LF without a trailing
 * newline.
 *
 * CLI:
 *   node bridges/join-lines.mjs --from-file <path> [--eol lf|crlf] [--trailing-newline] [--out <file>]
 *   printf '["a","b"]' | node bridges/join-lines.mjs
 */
import fs from 'node:fs'

/**
 * Simulate the `read` tool: one entry per line, terminators stripped.
 * A file ending in a newline does not produce an extra empty line.
 * @param {string} text
 * @returns {string[]}
 */
export function readLinesFromText(text) {
  const value = String(text ?? '')
  if (value === '') return []
  const parts = value.split('\n')
  if (parts[parts.length - 1] === '') parts.pop()
  return parts.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
}

/**
 * @param {Array<string | {text: string, number?: number}>} lines
 * @param {{eol?: '\n' | '\r\n', trailingNewline?: boolean}} [options]
 * @returns {string}
 */
export function joinLines(lines, options = {}) {
  const eol = options.eol === '\r\n' || options.eol === 'crlf' ? '\r\n' : '\n'
  const trailingNewline = options.trailingNewline ?? false
  if (!Array.isArray(lines)) throw new TypeError('joinLines expects an array of lines')
  if (lines.length === 0) return ''
  const texts = lines.map((line, index) => {
    if (typeof line === 'string') return line
    if (line && typeof line.text === 'string') return line.text
    throw new TypeError(`line ${index} is neither a string nor {text}`)
  })
  const body = texts.join(eol)
  return trailingNewline ? body + eol : body
}

function main(argv) {
  const args = argv.slice(2)
  const flag = (name) => args.includes(`--${name}`)
  const value = (name) => {
    const index = args.indexOf(`--${name}`)
    return index >= 0 ? args[index + 1] : undefined
  }
  const eol = value('eol') === 'crlf' ? '\r\n' : '\n'
  const trailingNewline = flag('trailing-newline')
  const fromFile = value('from-file')

  let lines
  if (fromFile) {
    lines = readLinesFromText(fs.readFileSync(fromFile, 'utf8'))
  } else {
    const input = fs.readFileSync(0, 'utf8').trim()
    lines = input ? JSON.parse(input) : []
  }
  const text = joinLines(lines, { eol, trailingNewline })
  const out = value('out')
  if (out) {
    fs.writeFileSync(out, Buffer.from(text, 'utf8'))
    return
  }
  if (flag('json')) {
    process.stdout.write(JSON.stringify({ lines: lines.length, bytes: Buffer.byteLength(text, 'utf8'), text }) + '\n')
    return
  }
  process.stdout.write(text)
}

if (process.argv[1] && process.argv[1].endsWith('join-lines.mjs')) main(process.argv)
