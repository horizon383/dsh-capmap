import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { PathScopeError, fromRepoPath, toRepoPath } from '../path-scope-map.mjs'

const ROOT = path.resolve('repo-root')
const inside = (...parts) => path.join(ROOT, ...parts)

test('maps a file inside the root to a relative posix path', () => {
  assert.deepEqual(toRepoPath(inside('src', 'index.js'), { root: ROOT }), {
    repoPath: 'src/index.js',
    kind: 'file',
  })
})

test('marks directories and keeps the requested kind', () => {
  assert.deepEqual(toRepoPath(inside('docs'), { root: ROOT, kind: 'dir' }), {
    repoPath: 'docs',
    kind: 'dir',
  })
})

test('the root itself maps to "."', () => {
  assert.deepEqual(toRepoPath(ROOT, { root: ROOT, kind: 'dir' }), { repoPath: '.', kind: 'dir' })
})

test('Windows separators become posix separators', () => {
  const mapped = toRepoPath(inside('a', 'b', 'c.txt'), { root: ROOT })
  assert.equal(mapped.repoPath, 'a/b/c.txt')
})

test('a path outside the root is rejected', () => {
  assert.throws(
    () => toRepoPath(path.resolve(ROOT, '..', 'elsewhere', 'x.txt'), { root: ROOT }),
    (error) => error instanceof PathScopeError && error.code === 'outside-root',
  )
})

test('a relative path is rejected instead of guessed', () => {
  assert.throws(
    () => toRepoPath('src/index.js', { root: ROOT }),
    (error) => error instanceof PathScopeError && error.code === 'not-absolute',
  )
})

test('empty input and NUL bytes are rejected', () => {
  assert.throws(() => toRepoPath('', { root: ROOT }), /non-empty string/)
  assert.throws(() => toRepoPath(`${ROOT}\u0000x`, { root: ROOT }), /NUL byte/)
})

test('round trips repo path -> local path', () => {
  const local = inside('src', 'deep', 'file.ts')
  const { repoPath } = toRepoPath(local, { root: ROOT })
  assert.equal(repoPath, 'src/deep/file.ts')
  assert.equal(fromRepoPath(repoPath, { root: ROOT }).toLowerCase(), local.toLowerCase())
})

test('fromRepoPath rejects absolute and escaping inputs', () => {
  assert.throws(() => fromRepoPath('/etc/passwd', { root: ROOT }), /must be relative/)
  assert.throws(() => fromRepoPath('C:/x', { root: ROOT }), /must be relative/)
  assert.throws(() => fromRepoPath('../escape', { root: ROOT }), /escapes the root/)
  assert.throws(() => fromRepoPath('', { root: ROOT }), /non-empty string/)
})

test('fromRepoPath ignores redundant separators and dots', () => {
  assert.equal(fromRepoPath('./a//b', { root: ROOT }).toLowerCase(), inside('a', 'b').toLowerCase())
})

test('mapping is case preserving, not case folding', () => {
  const { repoPath } = toRepoPath(inside('Docs', 'README.MD'), { root: ROOT })
  assert.equal(repoPath, 'Docs/README.MD')
})
