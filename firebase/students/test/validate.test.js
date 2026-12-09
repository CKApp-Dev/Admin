import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  cleanClassId, cleanCode, cleanGroupId, cleanInviteCode, cleanName, cleanNickname, cleanProfile, cleanSeatNumber, cleanStudentId, studentEmail,
} from '../src/validate.js'

test('student IDs are 6–8 digits; spaces and full-width digits are tidied', () => {
  assert.equal(cleanStudentId('1130524'), '1130524')
  assert.equal(cleanStudentId(' 113 0524 '), '1130524')
  assert.equal(cleanStudentId('１１３０５２４'), '1130524')
  for (const bad of ['12345', '123456789', 'B1234567', 'ck1130524', '', null, 1130524, ['1130524']]) {
    assert.equal(cleanStudentId(bad), '', String(bad))
  }
})

test('the email is always built from the 學號, never taken from the app', () => {
  assert.equal(studentEmail('1130524'), 'ck1130524@gl.ck.tp.edu.tw')
  assert.equal(studentEmail('1130524@gmail.com'), '')
  assert.equal(studentEmail('abc'), '')
})

test('a class belongs to its grade', () => {
  assert.equal(cleanClassId('212', 2), '212')
  assert.equal(cleanClassId(' ２１２ ', 2), '212')
  assert.equal(cleanClassId('212', 1), '')
  assert.equal(cleanClassId('200', 2), '')
  assert.equal(cleanClassId('412', 4), '')
  assert.equal(cleanClassId(212, 2), '')
})

test('seat numbers are whole numbers from 1 to 60', () => {
  assert.equal(cleanSeatNumber(1), 1)
  assert.equal(cleanSeatNumber(60), 60)
  for (const bad of [0, 61, 1.5, '5', null]) assert.equal(cleanSeatNumber(bad), 0, String(bad))
})

test('names drop invisible characters and must be short', () => {
  assert.equal(cleanName('  王小明 '), '王小明')
  assert.equal(cleanNickname('讀書​機器'), '讀書機器')
  assert.equal(cleanNickname('‮反轉'), '反轉')
  assert.equal(cleanNickname('a'.repeat(16)), 'a'.repeat(16))
  assert.equal(cleanNickname('a'.repeat(17)), '')
  for (const bad of ['', '   ', '​', null, 12]) assert.equal(cleanNickname(bad), '', String(bad))
})

test('codes and ids', () => {
  assert.equal(cleanCode(' 012 345 '), '012345')
  assert.equal(cleanCode('０１２３４５'), '012345')
  assert.equal(cleanCode('12345'), '')
  assert.equal(cleanInviteCode(' abc234 '), 'ABC234')
  assert.equal(cleanInviteCode('ABC10O'), '')
  assert.equal(cleanGroupId('abcdefghij0123456789'), 'abcdefghij0123456789')
  assert.equal(cleanGroupId('../students/x'), '')
})

test('a profile needs every field', () => {
  const good = { grade: 2, classId: '212', seatNumber: 7, name: '王小明', nickname: '小明' }
  assert.deepEqual(cleanProfile(good), good)
  assert.equal(cleanProfile({ ...good, classId: '112' }), null)
  assert.equal(cleanProfile({ ...good, nickname: '' }), null)
  assert.equal(cleanProfile(null), null)
  // Extra fields are dropped, never stored.
  assert.deepEqual(cleanProfile({ ...good, email: 'x@y.z', uids: ['a'] }), good)
})
