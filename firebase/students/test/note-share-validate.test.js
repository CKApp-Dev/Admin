import assert from 'node:assert/strict'
import { test } from 'node:test'

import { cleanNoteShare } from '../src/validate.js'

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
