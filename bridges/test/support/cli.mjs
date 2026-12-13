/**
 * Shared helpers for tests that run a CLI from `tools/`.
 *
 * Every test works on a throwaway copy of the repository, so a bug in the tool
 * under test can never touch the checkout.
 *
 * `runCli` captures output through temp files instead of pipes: some sandboxes
 * refuse to create pipes for child processes (spawn EPERM), and file handles
 * behave the same on every platform.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const ROOT = path.resolve(HERE, '..', '..', '..')

/** Copy the repository (minus git and run output) into a fresh temp directory. */
export function copyRepo() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'capmap-tools-'))
  const repo = path.join(base, 'repo')
  fs.cpSync(ROOT, repo, {
    recursive: true,
    filter: (source) =>
      !source.includes(`${path.sep}.git`) && !source.includes(`${path.sep}chains${path.sep}out`),
  })
  return { base, repo, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) }
}

/** Run a CLI from `cwd`; resolve with exit status, stdout and stderr. */
export function runCli(cwd, args) {
  const capture = fs.mkdtempSync(path.join(os.tmpdir(), 'capmap-output-'))
  const outFile = path.join(capture, 'stdout.log')
  const errFile = path.join(capture, 'stderr.log')
  const outFd = fs.openSync(outFile, 'w')
  const errFd = fs.openSync(errFile, 'w')
  let result
  try {
    result = spawnSync(process.execPath, args, {
      cwd,
      env: process.env,
      stdio: ['ignore', outFd, errFd],
    })
  } finally {
    fs.closeSync(outFd)
    fs.closeSync(errFd)
  }
  try {
    return {
      status: result.status,
      signal: result.signal,
      error: result.error,
      stdout: fs.readFileSync(outFile, 'utf8'),
      stderr: fs.readFileSync(errFile, 'utf8'),
    }
  } finally {
    fs.rmSync(capture, { recursive: true, force: true })
  }
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

export function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}
