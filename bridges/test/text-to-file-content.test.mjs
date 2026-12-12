import assert from 'node:assert/strict'
import test from 'node:test'
import { toFileContent } from '../text-to-file-content.mjs'

test('default keeps the text exactly as given', () => {
  assert.equal(toFileContent('hello\r\nworld\n'), 'hello\r\nworld\n')
})

test('normalizes mixed line endings to LF', () => {
  assert.equal(toFileContent('a\r\nb\rc\nd', { eol: 'lf' }), 'a\nb\nc\nd')
})

test('normalizes to CRLF', () => {
  assert.equal(toFileContent('a\nb', { eol: 'crlf' }), 'a\r\nb')
})

test('ensure adds exactly one final newline', () => {
  assert.equal(toFileContent('a\nb', { finalNewline: 'ensure' }), 'a\nb\n')
  assert.equal(toFileContent('a\nb\n', { finalNewline: 'ensure' }), 'a\nb\n')
  assert.equal(toFileContent('a\nb\n\n', { finalNewline: 'ensure' }), 'a\nb\n\n')
})

test('ensure follows CRLF when the text already uses it', () => {
  assert.equal(toFileContent('a\r\nb', { finalNewline: 'ensure' }), 'a\r\nb\r\n')
})

test('strip removes all trailing newlines', () => {
  assert.equal(toFileContent('a\n\n\n', { finalNewline: 'strip' }), 'a')
  assert.equal(toFileContent('a\r\n', { finalNewline: 'strip' }), 'a')
})

test('empty input stays empty under every policy', () => {
  assert.equal(toFileContent('', { eol: 'crlf', finalNewline: 'ensure' }), '')
  assert.equal(toFileContent('', { finalNewline: 'strip' }), '')
})

test('a single line without a newline is unchanged unless ensure is asked', () => {
  assert.equal(toFileContent('line'), 'line')
  assert.equal(toFileContent('line', { finalNewline: 'ensure' }), 'line\n')
})

test('a very long line survives normalization', () => {
  const long = 'y'.repeat(300000)
  assert.equal(toFileContent(long, { eol: 'lf', finalNewline: 'ensure' }), `${long}\n`)
})

test('a BOM is only removed on request', () => {
  assert.equal(toFileContent('\uFEFFhello'), '\uFEFFhello')
  assert.equal(toFileContent('\uFEFFhello', { stripBom: true }), 'hello')
})

test('CRLF input with ensure and lf output', () => {
  assert.equal(toFileContent('a\r\nb\r\n', { eol: 'lf', finalNewline: 'ensure' }), 'a\nb\n')
})

test('round trip through a utf8 file is byte identical', () => {
  const content = toFileContent('第一行\r\n第二行', { eol: 'lf', finalNewline: 'ensure' })
  assert.equal(Buffer.from(content, 'utf8').toString('utf8'), content)
})
