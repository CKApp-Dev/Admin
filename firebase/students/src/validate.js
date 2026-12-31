// Input checks for 建中卷王. Every callable runs its arguments through these
// before touching Firestore; anything that does not pass becomes ''. The app
// mirrors them in src/features/study/model.ts so most mistakes never leave
// the phone, but only these decide.

export const SCHOOL_DOMAIN = 'gl.ck.tp.edu.tw'

/** Full-width digits (０–９) become ASCII; everything else is left alone. */
function asciiDigits(text) {
  return text.replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0))
}

/** A 學號: 6–8 digits. Spaces and full-width digits are tidied. */
export function cleanStudentId(value) {
  if (typeof value !== 'string') return ''
  const id = asciiDigits(value).replace(/\s+/g, '')
  return /^\d{6,8}$/.test(id) ? id : ''
}

/** Every 建中 student's school account is ck{學號}@gl.ck.tp.edu.tw. */
export function studentEmail(studentId) {
  const id = cleanStudentId(studentId)
  return id ? `ck${id}@${SCHOOL_DOMAIN}` : ''
}

/** 1, 2 or 3; 0 for anything else. */
export function cleanGrade(value) {
  return value === 1 || value === 2 || value === 3 ? value : 0
}

/** A class such as "212", which must belong to `grade`. */
export function cleanClassId(value, grade) {
  if (typeof value !== 'string') return ''
  const id = asciiDigits(value).trim()
  return /^[123]\d{2}$/.test(id) && Number(id[0]) === grade && id.slice(1) !== '00' ? id : ''
}

/** A 座號, 1–60. */
export function cleanSeatNumber(value) {
  return Number.isInteger(value) && value >= 1 && value <= 60 ? value : 0
}

// Control characters, zero-width and bidi overrides: never wanted in a name
// that other students see.
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g

function cleanText(value, max) {
  if (typeof value !== 'string') return ''
  const text = value.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim()
  return text.length > 0 && [...text].length <= max ? text : ''
}

/** The student's real name: private, 1–20 characters. */
export function cleanName(value) {
  return cleanText(value, 20)
}

/** The name other students see: 1–16 characters. */
export function cleanNickname(value) {
  return cleanText(value, 16)
}

/** A study group's name: 1–20 characters. */
export function cleanGroupName(value) {
  return cleanText(value, 20)
}

/** Where the student verifies from, which picks the email; app versions that do not say are 建中卷王's. */
export function cleanPurpose(value) {
  return value === 'notes' ? 'notes' : 'study'
}

/** A six-digit verification code. */
export function cleanCode(value) {
  if (typeof value !== 'string') return ''
  const code = asciiDigits(value).replace(/\s+/g, '')
  return /^\d{6}$/.test(code) ? code : ''
}

// No 0/O or 1/I/L, so a code read aloud or copied by hand still works.
export const INVITE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

/** A group's invite code: six characters of INVITE_ALPHABET, case ignored. */
export function cleanInviteCode(value) {
  if (typeof value !== 'string') return ''
  const code = value.replace(/\s+/g, '').toUpperCase()
  return code.length === 6 && [...code].every((char) => INVITE_ALPHABET.includes(char)) ? code : ''
}

/** A Firestore document id this code made: 20 URL-safe characters. */
export function cleanGroupId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9]{20}$/.test(value) ? value : ''
}

/**
 * The student's details for sign-up or a profile change, or null when any of
 * them is missing or malformed.
 */
export function cleanProfile(data) {
  if (!data || typeof data !== 'object') return null
  const grade = cleanGrade(data.grade)
  const profile = {
    grade,
    classId: cleanClassId(data.classId, grade),
    seatNumber: cleanSeatNumber(data.seatNumber),
    name: cleanName(data.name),
    nickname: cleanNickname(data.nickname),
  }
  return Object.values(profile).every(Boolean) ? profile : null
}

// 約開會 ---------------------------------------------------------------------

/** Candidate days a meeting can ask about: one week's worth, so the grid fits a phone. */
export const MAX_MEETING_DATES = 7
const DAY_MS = 24 * 60 * 60 * 1000

/** A meeting's name: 1–30 characters. */
export function cleanMeetingTitle(value) {
  return cleanText(value, 30)
}

/**
 * Where to meet, or a note: up to `max` characters, '' allowed; a note keeps
 * its line breaks (at most one blank line in a row). Null when too long or not text.
 */
function cleanOptionalText(value, max, multiline) {
  if (value === '' || value === undefined) return ''
  if (typeof value !== 'string') return null
  const lines = value.split(/\r?\n/).map((line) => line.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim())
  const text = multiline ? lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() : lines.filter(Boolean).join(' ')
  return [...text].length <= max ? text : null
}

export function cleanMeetingPlace(value) {
  return cleanOptionalText(value, 60, false)
}

export function cleanMeetingNote(value) {
  return cleanOptionalText(value, 200, true)
}

/** "YYYY-MM-DD" naming a real day, else ''. */
export function cleanDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return ''
  const time = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? value : ''
}

/** Taiwan's calendar day of `time`. */
export function taipeiDay(time) {
  return new Date(time + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

/**
 * 1–7 distinct days, sorted, none more than 60 days back or a year ahead of
 * `now` (Taiwan time); null for anything else.
 */
export function cleanMeetingDates(value, now) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MEETING_DATES) return null
  const days = value.map(cleanDay)
  if (days.some((day) => !day)) return null
  const sorted = [...new Set(days)].sort()
  if (sorted.length !== days.length) return null
  const earliest = taipeiDay(now - 60 * DAY_MS)
  const latest = taipeiDay(now + 365 * DAY_MS)
  return sorted[0] >= earliest && sorted[sorted.length - 1] <= latest ? sorted : null
}

/** The hours the grid shows: from `start` (0–23) up to `end` (start+1–24); null otherwise. */
export function cleanMeetingHours(start, end) {
  return Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end <= 24 && start < end
    ? { startHour: start, endHour: end }
    : null
}

/**
 * The chosen time: { date, start, end } on one of `dates`, within the grid's
 * hours. `null` (no decision yet) stays null; anything malformed is undefined.
 */
export function cleanMeetingDecision(value, { dates, startHour, endHour }) {
  if (value === null) return null
  if (!value || typeof value !== 'object') return undefined
  const { date, start, end } = value
  if (!dates.includes(date)) return undefined
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < startHour || end > endHour || start >= end) return undefined
  return { date, start, end }
}

// 筆記 -----------------------------------------------------------------------

/** Parts a shared note may have; firestore.rules caps each at 800,000 characters. */
export const MAX_NOTE_PARTS = 24

/** What is kept about a shared note besides its contents; null when malformed or too large. */
export function cleanNoteShare(data) {
  if (!data || typeof data !== 'object') return null
  const { pageCount, partCount } = data
  const title = cleanText(data.title, 60)
  const subject = cleanOptionalText(data.subject, 20, false)
  if (!title || subject === null) return null
  if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 1000) return null
  if (!Number.isInteger(partCount) || partCount < 1 || partCount > MAX_NOTE_PARTS) return null
  return { title, subject, pageCount, partCount }
}

/** What every public note is licensed under; the app names it when the student agrees to publish. */
export const NOTE_LICENSE = 'CC BY-NC-ND 4.0'

/** A public note's small cover: a JPEG in base64, or '' without one (or with one that is not). */
export function cleanNoteCover(value) {
  return typeof value === 'string' && value.length <= 100_000 && /^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : ''
}

/** The 科目 a list of public notes is narrowed to ('' is 其他), or null for all of them. */
export function cleanNoteSubject(value) {
  return typeof value === 'string' ? cleanOptionalText(value, 20, false) : null
}

export const NOTE_REPORT_REASONS = ['inappropriate', 'privacy', 'copyright', 'other']

/** Why a public note is reported; null when malformed. */
export function cleanNoteReport(data) {
  const reason = NOTE_REPORT_REASONS.includes(data?.reason) ? data.reason : ''
  const detail = cleanOptionalText(data?.detail, 200, true)
  return reason && detail !== null ? { reason, detail } : null
}
