import assert from 'node:assert/strict'
import test from 'node:test'
import { joinLines, readLinesFromText } from '../join-lines.mjs'

test('joins lines with LF by default, no trailing newline', () => {
  assert.equal(joinLines(['a', 'b', 'c']), 'a\nb\nc')
})

test('accepts read-style {number, text} entries', () => {
  assert.equal(joinLines([{ number: 1, text: 'x' }, { number: 2, text: 'y' }]), 'x\ny')
})

test('empty input is the empty string', () => {
  assert.equal(joinLines([]), '')
})

test('a single line is unchanged', () => {
  assert.equal(joinLines(['only']), 'only')
  assert.equal(joinLines(['only'], { trailingNewline: true }), 'only\n')
})

test('CRLF and trailing newline are explicit choices', () => {
  assert.equal(joinLines(['a', 'b'], { eol: '\r\n' }), 'a\r\nb')
  assert.equal(joinLines(['a', 'b'], { eol: 'crlf', trailingNewline: true }), 'a\r\nb\r\n')
  assert.equal(joinLines(['a', 'b'], { trailingNewline: true }), 'a\nb\n')
})

test('a very long line is preserved byte for byte', () => {
  const long = 'x'.repeat(200000)
  assert.equal(joinLines([long, 'tail']), `${long}\ntail`)
})

test('readLinesFromText strips CR and does not invent a trailing empty line', () => {
  assert.deepEqual(readLinesFromText('a\nb\n'), ['a', 'b'])
  assert.deepEqual(readLinesFromText('a\r\nb\r\n'), ['a', 'b'])
  assert.deepEqual(readLinesFromText('a\n\nb'), ['a', '', 'b'])
  assert.deepEqual(readLinesFromText(''), [])
  assert.deepEqual(readLinesFromText('single'), ['single'])
})

test('round trip: text -> read lines -> join reproduces LF files', () => {
  const text = 'one\ntwo\nthree\n'
  const lines = readLinesFromText(text)
  assert.equal(joinLines(lines, { trailingNewline: true }), text)
})

test('bad input is rejected instead of coerced', () => {
  assert.throws(() => joinLines('nope'), /expects an array/)
  assert.throws(() => joinLines([1]), /neither a string nor \{text\}/)
  assert.throws(() => joinLines([{ nope: 1 }]), /neither a string nor \{text\}/)
})
