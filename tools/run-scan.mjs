#!/usr/bin/env node
/**
 * Run the capability scanner on the runtime that can actually read the install.
 *
 * A DSH installation ships inside `app.asar`, which only an asar-aware binary
 * (the Desktop Electron executable) can read. Plain `node` sees an empty or
 * missing tree, and the scanner would then write a smaller, wrong ledger with a
 * null harness version and exit 0 — which is exactly what this wrapper and the
 * scanner's own guard exist to prevent.
 *
 *   npm run scan              # asar-aware when DSH_NODE_EXECUTABLE is set
 *   npm run scan:plain        # force plain node (non-asar installs only)
 *
 * The scanner itself refuses to write when it cannot read the install, so a
 * wrong runtime fails loudly instead of producing a degraded ledger.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const rawArgs = process.argv.slice(2)
const plain = rawArgs.includes('--plain') || process.env.CAPMAP_SCAN_RUNTIME === 'node'
const args = rawArgs.filter((arg) => arg !== '--plain')
const scanner = fileURLToPath(new URL('./scan-capabilities.mjs', import.meta.url))

function run(command, argv, env) {
  const result = spawnSync(command, argv, { stdio: 'inherit', env })
  if (result.error) {
    console.error(`cannot start ${command}: ${result.error.message}`)
    return 2
  }
  return result.status ?? 1
}

const asarAware = process.env.DSH_NODE_EXECUTABLE
if (!plain && asarAware && fs.existsSync(asarAware)) {
  process.stderr.write(`scan: using the asar-aware runtime ${asarAware}\n`)
  process.exit(
    run(asarAware, [scanner, ...args], {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
    }),
  )
}

if (!plain) {
  process.stderr.write(
    'scan: DSH_NODE_EXECUTABLE is not set, so this falls back to plain node.\n' +
      '      A plain node cannot read an app.asar install; if the scanner cannot\n' +
      '      read it, it exits 2 without writing. Set DSH_NODE_EXECUTABLE to the\n' +
      '      Desktop binary, or run "npm run scan:plain" to ask for plain node.\n',
  )
}

process.exit(run(process.execPath, [scanner, ...args], { ...process.env }))
