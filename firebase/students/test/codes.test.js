import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'

import { codeMatches, hashCode, newCode, newInviteCode, newSalt, nextSendTimes, secondsUntilSend } from '../src/codes.js'
import { verificationMessage } from '../src/mail.js'
import { cleanInviteCode, cleanPurpose } from '../src/validate.js'

test('codes are six digits and only their hash is compared', () => {
  for (let i = 0; i < 200; i += 1) assert.match(newCode(), /^\d{6}$/)
  const salt = newSalt()
  const hash = hashCode('012345', salt)
  assert.notEqual(hash.includes('012345'), true)
  assert.equal(codeMatches('012345', salt, hash), true)
  assert.equal(codeMatches('012346', salt, hash), false)
  assert.equal(codeMatches('012345', newSalt(), hash), false)
  assert.equal(codeMatches('012345', salt, undefined), false)
})

test('invite codes are always valid invite codes', () => {
  for (let i = 0; i < 200; i += 1) {
    const code = newInviteCode()
    assert.equal(cleanInviteCode(code), code)
  }
})

test('sending is limited to once a minute and five times an hour', () => {
  const t = 10_000_000
  assert.deepEqual(nextSendTimes(undefined, t), [t])
  assert.equal(nextSendTimes([t - 30_000], t), null)
  assert.deepEqual(nextSendTimes([t - 61_000], t), [t - 61_000, t])
  const five = [t - 50 * 60_000, t - 40 * 60_000, t - 30 * 60_000, t - 20 * 60_000, t - 10 * 60_000]
  assert.equal(nextSendTimes(five, t), null)
  // Sends older than an hour no longer count.
  assert.deepEqual(nextSendTimes([t - 61 * 60_000, ...five.slice(1)], t), [...five.slice(1), t])
  assert.equal(secondsUntilSend([t - 30_000], t), 30)
  assert.equal(secondsUntilSend(five, t), 10 * 60)
  assert.equal(secondsUntilSend([], t), 0)
})

test('the email names the code and escapes the name', () => {
  const message = verificationMessage({ name: '<b>王</b>', code: '012345', minutes: 10 })
  assert.match(message.subject, /012345/)
  assert.match(message.text, /012345，10 分鐘內有效/)
  assert.match(message.html, /&lt;b&gt;王&lt;\/b&gt;/)
  assert.doesNotMatch(message.html, /<b>王/)
})

test('筆記 and 建中卷王 each have their own email', () => {
  const details = { name: '<b>王</b>', code: '012345', minutes: 10 }
  const notes = verificationMessage({ ...details, purpose: cleanPurpose('notes') })
  const study = verificationMessage({ ...details, purpose: cleanPurpose(undefined) })
  assert.equal(notes.from, 'CK APP 筆記')
  assert.equal(notes.subject, 'CK APP 筆記驗證碼：012345')
  assert.equal(study.from, 'CK APP 建中卷王')
  assert.equal(study.subject, '建中卷王驗證碼：012345')
  assert.notEqual(notes.html, study.html)
  for (const { text, html } of [notes, study]) {
    assert.match(text, /012345/)
    assert.match(html, /012345/)
    assert.match(html, /10 分鐘內有效/)
    assert.equal(html.includes('<b>王'), false, 'the name is escaped')
    const [, logo] = html.match(/src="https:\/\/ckapp\.cksc\.tw\/([^"]+)"/)
    assert.ok(existsSync(new URL(`../../../public/${logo}`, import.meta.url)), 'the website has the logo')
  }
  // App versions that send nothing, and anything unexpected, get 建中卷王's.
  for (const value of [undefined, null, 'other', '__proto__', {}]) assert.equal(cleanPurpose(value), 'study')
})
