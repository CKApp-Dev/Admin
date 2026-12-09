// Verification codes and invite codes. A verification code is stored only as
// a salted SHA-256 hash, so reading studentCodes (which no client can) still
// would not reveal it.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

import { INVITE_ALPHABET } from './validate.js'

/** How long an emailed code works. */
export const CODE_TTL_MS = 10 * 60 * 1000
/** Wrong guesses before the code is burnt and a new one must be sent. */
export const MAX_ATTEMPTS = 5
/** Least time between two emails to the same student. */
export const RESEND_INTERVAL_MS = 60 * 1000
/** Emails to one student, and requests from one device, per hour. */
export const SENDS_PER_HOUR = 5
export const REQUESTS_PER_DEVICE_PER_HOUR = 10

export function newCode() {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}

export function newSalt() {
  return randomBytes(16).toString('hex')
}

export function hashCode(code, salt) {
  return createHash('sha256').update(`${salt}:${code}`).digest('hex')
}

/** Constant-time comparison of a typed code with the stored hash. */
export function codeMatches(code, salt, storedHash) {
  if (typeof storedHash !== 'string' || typeof salt !== 'string') return false
  const actual = Buffer.from(hashCode(code, salt), 'hex')
  const expected = Buffer.from(storedHash, 'hex')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export function newInviteCode() {
  let code = ''
  for (let i = 0; i < 6; i += 1) code += INVITE_ALPHABET[randomInt(0, INVITE_ALPHABET.length)]
  return code
}

/**
 * The send times of the last hour, oldest first, with `now` added, or null
 * when sending now would break a limit.
 */
export function nextSendTimes(previous, now, { interval = RESEND_INTERVAL_MS, perHour = SENDS_PER_HOUR } = {}) {
  const recent = (Array.isArray(previous) ? previous : [])
    .filter((time) => typeof time === 'number' && time > now - 60 * 60 * 1000 && time <= now)
    .sort((a, b) => a - b)
  if (recent.length > 0 && now - recent[recent.length - 1] < interval) return null
  if (recent.length >= perHour) return null
  return [...recent, now]
}

/** Seconds until another send is allowed (0 when it is). */
export function secondsUntilSend(previous, now, options) {
  if (nextSendTimes(previous, now, options)) return 0
  const recent = (Array.isArray(previous) ? previous : []).filter((time) => typeof time === 'number' && time > now - 3_600_000).sort((a, b) => a - b)
  const { interval = RESEND_INTERVAL_MS, perHour = SENDS_PER_HOUR } = options ?? {}
  const afterInterval = recent.length ? recent[recent.length - 1] + interval : now
  const afterHour = recent.length >= perHour ? recent[recent.length - perHour] + 3_600_000 : now
  return Math.max(1, Math.ceil((Math.max(afterInterval, afterHour) - now) / 1000))
}
