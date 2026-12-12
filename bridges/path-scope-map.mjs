#!/usr/bin/env node
/**
 * path-scope-map — map a local absolute path into a repository-relative path
 * for the `repo-file` / `repo-dir` scope. Pure string/path arithmetic: it does
 * not read, upload, or resolve symlinks.
 *
 * Rules:
 *   - the input must be absolute;
 *   - it must be inside `root`; `..` escaping the root is rejected;
 *   - the result uses `/` separators and no leading `./`;
 *   - the root itself maps to `.` for a directory;
 *   - case is preserved; no case-insensitive matching is attempted.
 *
 * CLI:
 *   node bridges/path-scope-map.mjs --root <dir> <local-path> [...]
 *   node bridges/path-scope-map.mjs --root <dir> --dir <local-dir>
 *   node bridges/path-scope-map.mjs --root <dir> --from-repo <rel-path>
 */
import path from 'node:path'

export class PathScopeError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'PathScopeError'
    this.code = code
  }
}

/**
 * @param {string} localPath absolute local path
 * @param {{root: string, kind?: 'file'|'dir'}} options
 * @returns {{repoPath: string, kind: 'file'|'dir'}}
 */
export function toRepoPath(localPath, options) {
  const root = options?.root
  const kind = options?.kind ?? 'file'
  if (!root) throw new PathScopeError('missing-root', 'root is required')
  if (typeof localPath !== 'string' || localPath.length === 0) {
    throw new PathScopeError('empty-path', 'path must be a non-empty string')
  }
  if (localPath.includes('\0')) throw new PathScopeError('nul-byte', 'path contains a NUL byte')
  if (!path.isAbsolute(localPath)) {
    throw new PathScopeError('not-absolute', `path must be absolute: ${localPath}`)
  }
  if (!path.isAbsolute(root)) throw new PathScopeError('root-not-absolute', `root must be absolute: ${root}`)

  const absolute = path.resolve(localPath)
  const relative = path.relative(path.resolve(root), absolute)
  if (relative === '') return { repoPath: '.', kind: 'dir' }
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new PathScopeError('outside-root', `path is outside root: ${localPath}`)
  }
  return { repoPath: relative.split(path.sep).join('/'), kind }
}

/**
 * @param {string} repoPath
 * @param {{root: string}} options
 * @returns {string}
 */
export function fromRepoPath(repoPath, options) {
  const root = options?.root
  if (!root) throw new PathScopeError('missing-root', 'root is required')
  if (typeof repoPath !== 'string' || repoPath.length === 0) {
    throw new PathScopeError('empty-path', 'repo path must be a non-empty string')
  }
  if (repoPath.includes('\0')) throw new PathScopeError('nul-byte', 'path contains a NUL byte')
  if (repoPath.startsWith('/') || /^[A-Za-z]:/.test(repoPath)) {
    throw new PathScopeError('repo-path-absolute', `repo path must be relative: ${repoPath}`)
  }
  const segments = repoPath.split('/')
  if (segments.some((segment) => segment === '..')) {
    throw new PathScopeError('outside-root', `repo path escapes the root: ${repoPath}`)
  }
  const local = path.resolve(root, ...segments.filter((segment) => segment !== '' && segment !== '.'))
  const relative = path.relative(path.resolve(root), local)
  if (relative.startsWith(`..${path.sep}`) || relative === '..') {
    throw new PathScopeError('outside-root', `repo path escapes the root: ${repoPath}`)
  }
  return local
}

function main(argv) {
  const args = argv.slice(2)
  const value = (name) => {
    const index = args.indexOf(`--${name}`)
    return index >= 0 ? args[index + 1] : undefined
  }
  const root = value('root')
  const fromRepo = value('from-repo')
  const kind = args.includes('--dir') ? 'dir' : 'file'
  const inputs = args.filter((arg, index) => !arg.startsWith('--') && index > 0 && args[index - 1] !== '--root' && args[index - 1] !== '--from-repo')
  const json = args.includes('--json')
  const results = []

  if (fromRepo) {
    try {
      results.push({ input: fromRepo, localPath: fromRepoPath(fromRepo, { root }) })
    } catch (error) {
      results.push({ input: fromRepo, error: error.code ?? 'error', message: error.message })
    }
  } else {
    for (const input of inputs) {
      try {
        results.push({ input, ...toRepoPath(input, { root, kind }) })
      } catch (error) {
        results.push({ input, error: error.code ?? 'error', message: error.message })
      }
    }
  }

  if (json) {
    process.stdout.write(JSON.stringify(results, null, 2) + '\n')
    return
  }
  for (const result of results) {
    if (result.error) process.stdout.write(`${result.input} -> REJECT ${result.error}: ${result.message}\n`)
    else if (result.repoPath !== undefined) process.stdout.write(`${result.input} -> ${result.repoPath} (${result.kind})\n`)
    else process.stdout.write(`${result.input} -> ${result.localPath}\n`)
  }
}

if (process.argv[1] && process.argv[1].endsWith('path-scope-map.mjs')) main(process.argv)
