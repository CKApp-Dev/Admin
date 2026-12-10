import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  cleanDay, cleanMeetingDates, cleanMeetingDecision, cleanMeetingHours, cleanMeetingNote, cleanMeetingPlace, cleanMeetingTitle, taipeiDay,
} from '../src/validate.js'

// 2026-12-10 12:00 in Taiwan.
const now = Date.parse('2026-12-10T04:00:00Z')

test('a meeting needs a short name; place and note may be empty', () => {
  assert.equal(cleanMeetingTitle('  專題  討論 '), '專題 討論')
  assert.equal(cleanMeetingTitle(''), '')
  assert.equal(cleanMeetingTitle('字'.repeat(31)), '')
  assert.equal(cleanMeetingPlace(undefined), '')
  assert.equal(cleanMeetingPlace(' 圖書館\n三樓 '), '圖書館 三樓')
  assert.equal(cleanMeetingPlace('地'.repeat(61)), null)
  assert.equal(cleanMeetingNote('帶筆電\n\n\n\n帶簡報'), '帶筆電\n\n帶簡報')
  assert.equal(cleanMeetingNote(3), null)
})

test('days are real, distinct, sorted, at most seven and not too far away', () => {
  assert.equal(cleanDay('2026-02-29'), '')
  assert.equal(cleanDay('2028-02-29'), '2028-02-29')
  assert.equal(taipeiDay(Date.parse('2026-12-10T17:00:00Z')), '2026-12-11')
  assert.deepEqual(cleanMeetingDates(['2026-12-12', '2026-12-11'], now), ['2026-12-11', '2026-12-12'])
  assert.equal(cleanMeetingDates([], now), null)
  assert.equal(cleanMeetingDates(['2026-12-11', '2026-12-11'], now), null)
  assert.equal(cleanMeetingDates(Array.from({ length: 8 }, (_, i) => `2026-12-${11 + i}`), now), null)
  assert.equal(cleanMeetingDates(['2026-01-01'], now), null)
  assert.equal(cleanMeetingDates(['2028-01-01'], now), null)
})

test('hours and the chosen time stay inside the grid', () => {
  assert.deepEqual(cleanMeetingHours(8, 22), { startHour: 8, endHour: 22 })
  assert.equal(cleanMeetingHours(10, 10), null)
  assert.equal(cleanMeetingHours(-1, 5), null)
  assert.equal(cleanMeetingHours(8, 25), null)
  const grid = { dates: ['2026-12-11'], startHour: 8, endHour: 22 }
  assert.equal(cleanMeetingDecision(null, grid), null)
  assert.deepEqual(cleanMeetingDecision({ date: '2026-12-11', start: 13, end: 15, extra: 1 }, grid), { date: '2026-12-11', start: 13, end: 15 })
  assert.equal(cleanMeetingDecision({ date: '2026-12-12', start: 13, end: 15 }, grid), undefined)
  assert.equal(cleanMeetingDecision({ date: '2026-12-11', start: 7, end: 9 }, grid), undefined)
  assert.equal(cleanMeetingDecision({ date: '2026-12-11', start: 15, end: 15 }, grid), undefined)
  assert.equal(cleanMeetingDecision('soon', grid), undefined)
})
