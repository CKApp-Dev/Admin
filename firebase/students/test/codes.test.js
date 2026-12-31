import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'

import { codeMatches, hashCode, newCode, newInviteCode, newSalt, nextSendTimes, secondsUntilSend } from '../src/codes.js'
import { verificationMessage } from '../src/mail.js'
import { cleanInviteCode } from '../src/validate.js'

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
  assert.match(message.text, /10 分鐘內有效。\n\n012345\n/)
  assert.match(message.html, />012345</, 'in one piece, to copy or fill in')
  assert.match(message.html, /&lt;b&gt;王&lt;\/b&gt;/)
  assert.doesNotMatch(message.html, /<b>王/)
})

test('the email is for every feature, and the website has its logo', () => {
  const { subject, text, html } = verificationMessage({ name: '王', code: '012345', minutes: 10 })
  assert.equal(subject, 'CK APP 建中學生驗證碼：012345')
  for (const body of [text, html]) for (const feature of ['筆記', '建中卷王', '約開會', '10 分鐘內有效']) assert.ok(body.includes(feature))
  const [, logo] = html.match(/src="https:\/\/ckapp\.cksc\.tw\/([^"]+)"/)
  assert.ok(existsSync(new URL(`../../../public/${logo}`, import.meta.url)))
})
