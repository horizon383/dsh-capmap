#!/usr/bin/env node
/**
 * text-to-file-content — normalize a text blob into the exact string `write`
 * should store: chosen EOL, chosen final-newline policy, optional BOM strip.
 *
 * The bridge does not "interpret" the text: it fixes the encoding-level details
 * that a file expects and that LLM output gets wrong (mixed CRLF, a missing or
 * doubled final newline).
 *
 * CLI:
 *   printf 'hello\nworld' | node bridges/text-to-file-content.mjs --eol lf --final-newline ensure
 *   node bridges/text-to-file-content.mjs --write out.txt < in.txt
 */
import fs from 'node:fs'

/**
 * @param {string} text
 * @param {{eol?: 'lf'|'crlf'|'keep', finalNewline?: 'keep'|'ensure'|'strip', stripBom?: boolean}} [options]
 * @returns {string}
 */
export function toFileContent(text, options = {}) {
  const eol = options.eol ?? 'keep'
  const finalNewline = options.finalNewline ?? 'keep'
  const stripBom = options.stripBom ?? false
  let value = String(text ?? '')
  if (stripBom && value.charCodeAt(0) === 0xfeff) value = value.slice(1)

  if (eol !== 'keep') {
    const newline = eol === 'crlf' ? '\r\n' : '\n'
    value = value.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, newline)
  }

  if (finalNewline === 'ensure') {
    if (value.length && !value.endsWith('\n')) {
      const newline = eol === 'crlf' || (eol === 'keep' && value.includes('\r\n')) ? '\r\n' : '\n'
      value += newline
    }
  } else if (finalNewline === 'strip') {
    value = value.replace(/\r?\n+$/, '')
  }
  return value
}

function main(argv) {
  const args = argv.slice(2)
  const value = (name) => {
    const index = args.indexOf(`--${name}`)
    return index >= 0 ? args[index + 1] : undefined
  }
  const text = fs.readFileSync(0, 'utf8')
  const content = toFileContent(text, {
    eol: value('eol') ?? 'keep',
    finalNewline: value('final-newline') ?? 'keep',
    stripBom: args.includes('--strip-bom'),
  })
  const write = value('write')
  if (write) {
    fs.writeFileSync(write, content, 'utf8')
    process.stderr.write(`wrote ${Buffer.byteLength(content, 'utf8')} bytes to ${write}\n`)
    return
  }
  process.stdout.write(content)
}

if (process.argv[1] && process.argv[1].endsWith('text-to-file-content.mjs')) main(process.argv)
