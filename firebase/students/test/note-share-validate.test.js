import assert from 'node:assert/strict'
import { test } from 'node:test'

import { cleanNoteCover, cleanNoteReport, cleanNoteShare, cleanNoteSubject } from '../src/validate.js'

const note = { title: ' 數學  12/30 ', subject: '數學', pageCount: 3, partCount: 24 }

test('a shared note keeps only its checked fields', () => {
  assert.deepEqual(cleanNoteShare({ ...note, ownerId: 'x' }), { title: '數學 12/30', subject: '數學', pageCount: 3, partCount: 24 })
  assert.equal(cleanNoteShare({ ...note, subject: undefined }).subject, '')
})

test('a malformed or oversized note is refused', () => {
  for (const change of [{ title: '' }, { title: 'x'.repeat(61) }, { subject: 'x'.repeat(21) }, { pageCount: 0 }, { partCount: 25 }, { partCount: 1.5 }, { partCount: '2' }]) {
    assert.equal(cleanNoteShare({ ...note, ...change }), null)
  }
  assert.equal(cleanNoteShare(null), null)
})

test('a cover is a small JPEG or nothing', () => {
  assert.equal(cleanNoteCover('/9j/4AAQ=='), '/9j/4AAQ==')
  for (const bad of [undefined, 5, 'iVBORw0KGgo', '/9j/"onload=', '/9j/<svg>', `/9j/${'A'.repeat(100_000)}`]) assert.equal(cleanNoteCover(bad), '')
})

test('a list is for one subject, for 其他, or for all', () => {
  assert.equal(cleanNoteSubject(' 數學 '), '數學')
  assert.equal(cleanNoteSubject(''), '')
  for (const all of [undefined, null, 3, 'x'.repeat(21)]) assert.equal(cleanNoteSubject(all), null)
})

test('a report needs a known reason', () => {
  assert.deepEqual(cleanNoteReport({ reason: 'privacy' }), { reason: 'privacy', detail: '' })
  for (const bad of [undefined, {}, { reason: 'x' }, { reason: 'other', detail: 'x'.repeat(201) }]) assert.equal(cleanNoteReport(bad), null)
})
