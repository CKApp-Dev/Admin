// Runs against the Firestore and Auth emulators: npm run test:emulator.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, beforeEach, test } from 'node:test'

import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { Timestamp, collection, doc, getDoc, getDocs, limit, orderBy, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore'

import { createHandlers } from '../src/handlers.js'

const projectId = 'demo-ck-announcements'
const app = initializeApp({ projectId }, 'students-test')
const db = getFirestore(app)
const auth = getAuth(app)
let env
let mail = []
let clock = Date.now()
const handlers = createHandlers({
  db, auth, FieldValue, now: () => clock,
  sendMail: async (message) => { mail.push(message) },
})

const signUp = { studentId: '1130524', grade: 2, classId: '212', seatNumber: 7, name: '王小明', nickname: '小明' }
const call = (uid, data = {}, token = {}) => ({ auth: { uid, token }, data })

async function device(uid) {
  await auth.createUser({ uid }).catch(() => {})
  return uid
}

async function verify(uid, details = signUp) {
  await handlers.requestCode(call(uid, details))
  const { code } = mail.at(-1)
  await handlers.verifyCode(call(uid, { studentId: details.studentId, code }))
}

before(async () => {
  env = await initializeTestEnvironment({ projectId, firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
beforeEach(async () => {
  await env.clearFirestore()
  mail = []
  clock += 2 * 60 * 60 * 1000
})
after(async () => { await env.cleanup() })

test('verifying from 筆記 sends its email', async () => {
  await handlers.requestCode(call(await device('phone-a'), { ...signUp, purpose: 'notes' }))
  assert.equal(mail[0].purpose, 'notes')
})

test('a code goes to ck{學號}@gl.ck.tp.edu.tw and signs the device in', async () => {
  const uid = await device('phone-a')
  const sent = await handlers.requestCode(call(uid, { ...signUp, email: 'me@gmail.com' }))
  assert.equal(sent.email, 'ck1130524@gl.ck.tp.edu.tw')
  assert.equal(mail[0].to, 'ck1130524@gl.ck.tp.edu.tw')
  assert.equal(mail[0].purpose, 'study')
  const stored = (await db.doc('studentCodes/1130524').get()).data()
  assert.equal(JSON.stringify(stored).includes(mail[0].code), false, 'only the hash is stored')

  await assert.rejects(handlers.verifyCode(call(uid, { studentId: '1130524', code: mail[0].code === '000000' ? '111111' : '000000' })), /還可以再試 4 次/)
  await handlers.verifyCode(call(uid, { studentId: '1130524', code: mail[0].code }))
  assert.equal((await auth.getUser(uid)).customClaims.studentId, '1130524')
  const student = (await db.doc('students/1130524').get()).data()
  assert.deepEqual(student.uids, [uid])
  assert.equal(student.name, '王小明')
  assert.equal(student.email, 'ck1130524@gl.ck.tp.edu.tw')
  const profile = (await db.doc('studyProfiles/1130524').get()).data()
  assert.deepEqual([profile.nickname, profile.grade, profile.classId, profile.daySeconds], ['小明', 2, '212', 0])
  assert.equal(profile.name, undefined, 'the real name stays private')
  assert.equal((await db.doc('studentCodes/1130524').get()).exists, false)
})

test('a code only works on the device that asked for it, and not after five misses', async () => {
  const a = await device('phone-a')
  const b = await device('phone-b')
  await handlers.requestCode(call(a, signUp))
  await assert.rejects(handlers.verifyCode(call(b, { studentId: '1130524', code: mail[0].code })), /請先按/)
  const wrong = mail[0].code === '000000' ? '111111' : '000000'
  for (let i = 0; i < 4; i += 1) await assert.rejects(handlers.verifyCode(call(a, { studentId: '1130524', code: wrong })))
  await assert.rejects(handlers.verifyCode(call(a, { studentId: '1130524', code: wrong })), /錯誤次數太多/)
  await assert.rejects(handlers.verifyCode(call(a, { studentId: '1130524', code: mail[0].code })), /請先按/)
})

test('codes expire and resends are spaced', async () => {
  const uid = await device('phone-a')
  await handlers.requestCode(call(uid, signUp))
  await assert.rejects(handlers.requestCode(call(uid, signUp)), /秒後再重寄/)
  clock += 11 * 60 * 1000
  await assert.rejects(handlers.verifyCode(call(uid, { studentId: '1130524', code: mail[0].code })), /已過期/)
})

test('a fourth device signs out the oldest', async () => {
  const phones = []
  for (const name of ['p1', 'p2', 'p3', 'p4']) {
    phones.push(await device(name))
    clock += 2 * 60 * 1000
    await verify(name)
  }
  assert.deepEqual((await db.doc('students/1130524').get()).data().uids, ['p2', 'p3', 'p4'])
  assert.equal((await auth.getUser('p1')).customClaims.studentId, undefined)
  await assert.rejects(handlers.createGroup(call('p1', { name: 'x' }, { studentId: '1130524' })), /請先完成/)
})

test('groups: create, join by code, leave, last one out deletes', async () => {
  await device('a'); await device('b')
  await verify('a')
  clock += 2 * 60 * 1000
  await verify('b', { ...signUp, studentId: '1130525', nickname: '阿華', name: '李阿華' })
  const created = await handlers.createGroup(call('a', { name: '212 衝刺' }, { studentId: '1130524' }))
  await handlers.joinGroup(call('b', { inviteCode: created.inviteCode.toLowerCase() }, { studentId: '1130525' }))
  let group = (await db.doc(`studyGroups/${created.groupId}`).get()).data()
  assert.deepEqual(group.memberIds, ['1130524', '1130525'])
  await handlers.leaveGroup(call('a', { groupId: created.groupId }, { studentId: '1130524' }))
  group = (await db.doc(`studyGroups/${created.groupId}`).get()).data()
  assert.equal(group.ownerId, '1130525')
  await handlers.leaveGroup(call('b', { groupId: created.groupId }, { studentId: '1130525' }))
  assert.equal((await db.doc(`studyGroups/${created.groupId}`).get()).exists, false)
  assert.equal((await db.doc(`studyGroupCodes/${created.inviteCode}`).get()).exists, false)
  await assert.rejects(handlers.joinGroup(call('b', { inviteCode: created.inviteCode }, { studentId: '1130525' })), /找不到/)
})

test('signing out and deleting the account', async () => {
  await device('a')
  await verify('a')
  const { groupId } = await handlers.createGroup(call('a', { name: 'g' }, { studentId: '1130524' }))
  await handlers.signOut(call('a'))
  assert.equal((await auth.getUser('a')).customClaims.studentId, undefined)
  assert.ok((await db.doc('studyProfiles/1130524').get()).exists, 'study time stays')
  clock += 2 * 60 * 1000
  await verify('a')
  await handlers.deleteAccount(call('a', {}, { studentId: '1130524' }))
  for (const path of ['students/1130524', 'studyProfiles/1130524', `studyGroups/${groupId}`]) {
    assert.equal((await db.doc(path).get()).exists, false, path)
  }
  assert.equal((await auth.getUser('a')).customClaims.studentId, undefined)
})

// Rules ----------------------------------------------------------------------

const student = (id) => env.authenticatedContext(`device-${id}`, { firebase: { sign_in_provider: 'anonymous' }, studentId: id }).firestore()
const anonymous = () => env.authenticatedContext('device-x', { firebase: { sign_in_provider: 'anonymous' } }).firestore()

async function seedProfile(id, { minutesAgo = 10, day = '2026-12-09', daySeconds = 0 } = {}) {
  await env.withSecurityRulesDisabled(async (context) => {
    const at = Timestamp.fromMillis(Date.now() - minutesAgo * 60_000)
    await setDoc(doc(context.firestore(), 'studyProfiles', id), { nickname: 'n', grade: 2, classId: '212', status: 'idle', subject: '', statusSince: at, day, daySeconds, updatedAt: at })
    await setDoc(doc(context.firestore(), 'students', id), { studentId: id, name: '王小明' })
    await setDoc(doc(context.firestore(), 'studyGroups', 'g1'), { name: 'g', memberIds: ['1130524'] })
  })
}
const status = (over) => ({ status: 'studying', subject: '數學', statusSince: serverTimestamp(), day: '2026-12-09', daySeconds: 0, updatedAt: serverTimestamp(), ...over })

test('rules: only verified students see profiles; nobody else sees private data', async () => {
  await seedProfile('1130524')
  await assertSucceeds(getDoc(doc(student('1130525'), 'studyProfiles/1130524')))
  await assertFails(getDoc(doc(anonymous(), 'studyProfiles/1130524')))
  await assertSucceeds(getDoc(doc(student('1130524'), 'students/1130524')))
  await assertFails(getDoc(doc(student('1130525'), 'students/1130524')))
  await assertFails(updateDoc(doc(student('1130524'), 'students/1130524'), { name: 'x' }))
  await assertFails(getDoc(doc(student('1130524'), 'studentCodes/1130524')))
  await assertSucceeds(getDocs(query(collection(student('1130524'), 'studyGroups'), where('memberIds', 'array-contains', '1130524'))))
  await assertFails(getDocs(collection(student('1130525'), 'studyGroups')))
  await assertSucceeds(getDocs(query(collection(student('1130525'), 'studyProfiles'), where('day', '==', '2026-12-09'), orderBy('daySeconds', 'desc'), limit(50))))
})

test('rules: study time cannot grow faster than real time', async () => {
  await seedProfile('1130524', { minutesAgo: 10 })
  const mine = doc(student('1130524'), 'studyProfiles/1130524')
  await assertFails(updateDoc(mine, status({ daySeconds: 15 * 60 })))
  await assertFails(updateDoc(doc(student('1130525'), 'studyProfiles/1130524'), status({ daySeconds: 60 })))
  await assertFails(updateDoc(mine, status({ nickname: 'hacked' })))
  await assertFails(updateDoc(mine, status({ statusSince: Timestamp.fromMillis(0) })))
  await assertFails(updateDoc(mine, status({ day: '2026-12-08' })))
  await assertSucceeds(updateDoc(mine, status({ daySeconds: 10 * 60 })))
  // Right after, almost nothing more can be added.
  await assertFails(updateDoc(mine, status({ daySeconds: 10 * 60 + 300 })))
  await assertSucceeds(updateDoc(mine, status({ status: 'idle', subject: '', daySeconds: 10 * 60 + 30 })))
})

test('rules: day documents are the student’s own', async () => {
  await seedProfile('1130524')
  const day = { subjects: { 數學: 600 }, total: 600, updatedAt: serverTimestamp() }
  await assertSucceeds(setDoc(doc(student('1130524'), 'studyProfiles/1130524/days/2026-12-09'), day))
  await assertFails(setDoc(doc(student('1130525'), 'studyProfiles/1130524/days/2026-12-09'), day))
  await assertFails(getDoc(doc(student('1130525'), 'studyProfiles/1130524/days/2026-12-09')))
  await assertFails(setDoc(doc(student('1130524'), 'studyProfiles/1130524/days/today'), day))
  await assertFails(setDoc(doc(student('1130524'), 'studyProfiles/1130524/days/2026-12-09'), { ...day, total: 90000 }))
})

// 約開會 ---------------------------------------------------------------------

const dayAfter = (days) => new Date(clock + 8 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10)
const plan = () => ({ title: '專題討論', place: '圖書館', note: '', dates: [dayAfter(1), dayAfter(2)], startHour: 8, endHour: 22 })

test('meetings: create, join by code, update, choose a time, leave', async () => {
  await device('a'); await device('b')
  await verify('a')
  clock += 2 * 60 * 1000
  await verify('b', { ...signUp, studentId: '1130525', nickname: '阿華', name: '李阿華' })
  const a = (data) => call('a', data, { studentId: '1130524' })
  const b = (data) => call('b', data, { studentId: '1130525' })

  await assert.rejects(handlers.createMeeting(a({ ...plan(), title: '' })), /名稱/)
  await assert.rejects(handlers.createMeeting(a({ ...plan(), endHour: 8 })), /結束時間/)
  const created = await handlers.createMeeting(a(plan()))
  await assert.rejects(handlers.updateMeeting(b({ meetingId: created.meetingId, place: '教室' })), /找不到/)
  await handlers.joinMeeting(b({ inviteCode: created.inviteCode.toLowerCase() }))
  let meeting = (await db.doc(`meetings/${created.meetingId}`).get()).data()
  assert.deepEqual(meeting.memberIds, ['1130524', '1130525'])
  assert.equal(meeting.decision, null)
  assert.deepEqual((await db.doc('students/1130525').get()).data().meetingIds, [created.meetingId])

  const decision = { date: dayAfter(2), start: 14, end: 16 }
  await handlers.updateMeeting(b({ meetingId: created.meetingId, place: '212 教室', decision }))
  meeting = (await db.doc(`meetings/${created.meetingId}`).get()).data()
  assert.deepEqual([meeting.place, meeting.title, meeting.decision], ['212 教室', '專題討論', decision])
  await assert.rejects(handlers.updateMeeting(a({ meetingId: created.meetingId, decision: { date: dayAfter(5), start: 9, end: 10 } })), /候選/)
  // Dropping the chosen day undoes the choice.
  await handlers.updateMeeting(a({ meetingId: created.meetingId, dates: [dayAfter(1)] }))
  meeting = (await db.doc(`meetings/${created.meetingId}`).get()).data()
  assert.equal(meeting.decision, null)

  await db.doc(`meetings/${created.meetingId}/availability/1130524`).set({ slots: {}, updatedAt: FieldValue.serverTimestamp() })
  await handlers.leaveMeeting(a({ meetingId: created.meetingId }))
  meeting = (await db.doc(`meetings/${created.meetingId}`).get()).data()
  assert.equal(meeting.ownerId, '1130525')
  assert.equal((await db.doc(`meetings/${created.meetingId}/availability/1130524`).get()).exists, false)
  await db.doc(`meetings/${created.meetingId}/availability/1130525`).set({ slots: {}, updatedAt: FieldValue.serverTimestamp() })
  await handlers.leaveMeeting(b({ meetingId: created.meetingId }))
  assert.equal((await db.doc(`meetings/${created.meetingId}`).get()).exists, false)
  assert.equal((await db.doc(`meetingCodes/${created.inviteCode}`).get()).exists, false)
  assert.equal((await db.collection(`meetings/${created.meetingId}/availability`).get()).size, 0)
  await assert.rejects(handlers.joinMeeting(b({ inviteCode: created.inviteCode })), /找不到/)
})

test('meetings: re-verifying keeps them, deleting the account leaves them', async () => {
  await device('a')
  await verify('a')
  const { meetingId } = await handlers.createMeeting(call('a', plan(), { studentId: '1130524' }))
  clock += 2 * 60 * 1000
  await verify('a')
  assert.deepEqual((await db.doc('students/1130524').get()).data().meetingIds, [meetingId])
  await handlers.deleteAccount(call('a', {}, { studentId: '1130524' }))
  assert.equal((await db.doc(`meetings/${meetingId}`).get()).exists, false)
})

test('rules: only members see a meeting and each writes only their own availability', async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), 'meetings', 'm1'), { title: 'm', memberIds: ['1130524', '1130525'] })
    await setDoc(doc(context.firestore(), 'meetingCodes', 'ABCDEF'), { meetingId: 'm1' })
  })
  const slots = { slots: { '2026-12-11': '0'.repeat(8) + '1'.repeat(4) + '0'.repeat(12) }, updatedAt: serverTimestamp() }
  await assertSucceeds(getDoc(doc(student('1130525'), 'meetings/m1')))
  await assertSucceeds(getDocs(query(collection(student('1130524'), 'meetings'), where('memberIds', 'array-contains', '1130524'))))
  await assertFails(getDoc(doc(student('1130526'), 'meetings/m1')))
  await assertFails(getDocs(collection(student('1130526'), 'meetings')))
  await assertFails(getDoc(doc(student('1130524'), 'meetingCodes/ABCDEF')))
  await assertFails(updateDoc(doc(student('1130524'), 'meetings/m1'), { title: 'x' }))

  await assertSucceeds(setDoc(doc(student('1130524'), 'meetings/m1/availability/1130524'), slots))
  await assertSucceeds(getDocs(collection(student('1130525'), 'meetings/m1/availability')))
  await assertFails(getDocs(collection(student('1130526'), 'meetings/m1/availability')))
  await assertFails(setDoc(doc(student('1130525'), 'meetings/m1/availability/1130524'), slots))
  await assertFails(setDoc(doc(student('1130526'), 'meetings/m1/availability/1130526'), slots))
  await assertFails(setDoc(doc(anonymous(), 'meetings/m1/availability/1130524'), slots))
  await assertFails(setDoc(doc(student('1130524'), 'meetings/m1/availability/1130524'), { ...slots, extra: 1 }))
  await assertFails(setDoc(doc(student('1130524'), 'meetings/m1/availability/1130524'), { ...slots, updatedAt: Timestamp.fromMillis(0) }))
  await assertFails(setDoc(doc(student('1130524'), 'meetings/missing/availability/1130524'), slots))
})

const note = { title: '數學 12/30', subject: '數學', pageCount: 3, partCount: 2 }

test('note shares: upload, open by code, stop', async () => {
  await device('a')
  await device('b')
  await verify('a')
  await verify('b', { ...signUp, studentId: '1130525', nickname: '阿華' })
  const a = (data) => call('a', data, { studentId: '1130524' })
  const b = (data) => call('b', data, { studentId: '1130525' })
  const share = await handlers.createNoteShare(a(note))
  assert.match(share.code, /^[A-HJ-KM-NP-Z2-9]{6}$/)
  assert.equal(share.expiresAt, clock + 30 * 24 * 60 * 60 * 1000)
  await assert.rejects(handlers.openNoteShare(b({ code: share.code })), /找不到/, 'not before it is uploaded')
  await assert.rejects(handlers.finishNoteShare(a({ shareId: share.shareId })), /沒有上傳完整/)

  const part = { data: 'x', expiresAt: Timestamp.fromMillis(share.expiresAt) }
  for (const n of ['0', '1']) await assertSucceeds(setDoc(doc(student('1130524'), `noteShares/${share.shareId}/noteShareParts/${n}`), part))
  await assert.rejects(handlers.finishNoteShare(b({ shareId: share.shareId })), /找不到/, 'only the owner finishes it')
  await handlers.finishNoteShare(a({ shareId: share.shareId }))
  assert.deepEqual(await handlers.openNoteShare(b({ code: ` ${share.code.toLowerCase()} ` })), { ...note, shareId: share.shareId, ownerName: '小明' })
  await assert.rejects(handlers.openNoteShare(call('c', { code: share.code })), /建中學生驗證/, 'not without verification')

  await handlers.stopNoteShare(b({ shareId: share.shareId }))
  await handlers.openNoteShare(b({ code: share.code }))
  await handlers.stopNoteShare(a({ shareId: share.shareId }))
  await handlers.stopNoteShare(a({ shareId: share.shareId }))
  await assert.rejects(handlers.openNoteShare(b({ code: share.code })), /找不到/)
  assert.equal((await db.collection(`noteShares/${share.shareId}/noteShareParts`).get()).size, 0)
  assert.equal((await db.doc(`noteShareCodes/${share.code}`).get()).exists, false)
})

test('note shares: ten at a time, expiring, gone with the account', async () => {
  await device('a')
  await verify('a')
  const a = (data) => call('a', data, { studentId: '1130524' })
  const first = await handlers.createNoteShare(a({ ...note, partCount: 1 }))
  await db.doc(`noteShares/${first.shareId}/noteShareParts/0`).set({ data: 'x' })
  await handlers.finishNoteShare(a({ shareId: first.shareId }))
  for (let i = 0; i < 9; i += 1) await handlers.createNoteShare(a(note))
  await assert.rejects(handlers.createNoteShare(a(note)), /最多同時分享 10 本/)
  // The nine never uploaded are given up after an hour; the finished one stays.
  clock += 61 * 60 * 1000
  await handlers.createNoteShare(a(note))
  assert.equal((await db.collection('noteShares').get()).size, 2)
  await handlers.openNoteShare(a({ code: first.code }))
  clock += 30 * 24 * 60 * 60 * 1000
  await assert.rejects(handlers.openNoteShare(a({ code: first.code })), /過期/)
  await handlers.createNoteShare(a(note))
  assert.equal((await db.collection('noteShares').get()).size, 1)
  await handlers.deleteAccount(a())
  assert.equal((await db.collection('noteShares').get()).size + (await db.collection('noteShareCodes').get()).size, 0)
})

test('rules: a shared note is written by its owner, then read by verified students with its id', async () => {
  const expiresAt = Timestamp.fromMillis(Date.now() + 60_000)
  const set = (id, data) => env.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), 'noteShares', id), { ownerId: '1130524', partCount: 11, expiresAt, ...data }))
  await set('open', { ready: false })
  const part = { data: 'x'.repeat(800_000), expiresAt }
  const at = (who, n, id = 'open') => doc(who, `noteShares/${id}/noteShareParts/${n}`)
  await assertSucceeds(setDoc(at(student('1130524'), '0'), part))
  await assertSucceeds(setDoc(at(student('1130524'), '10'), part))
  await assertSucceeds(setDoc(at(student('1130524'), '0'), part), 'a retry')
  for (const n of ['11', '00', 'x']) await assertFails(setDoc(at(student('1130524'), n), part))
  await assertFails(setDoc(at(student('1130525'), '1'), part))
  await assertFails(setDoc(at(anonymous(), '1'), part))
  await assertFails(setDoc(at(student('1130524'), '1'), { ...part, data: `${part.data}x` }))
  await assertFails(setDoc(at(student('1130524'), '1'), { ...part, expiresAt: Timestamp.fromMillis(0) }))
  await assertFails(setDoc(at(student('1130524'), '1'), { ...part, extra: 1 }))
  await assertFails(setDoc(at(student('1130524'), '1', 'missing'), part))
  await assertFails(getDoc(at(student('1130525'), '0')), 'not before it is ready')

  await set('open', { ready: true })
  await assertSucceeds(getDoc(at(student('1130525'), '0')))
  await assertFails(getDoc(at(anonymous(), '0')))
  await assertFails(getDocs(collection(student('1130525'), 'noteShares/open/noteShareParts')))
  await assertFails(getDoc(doc(student('1130524'), 'noteShares/open')))
  await assertFails(getDocs(collection(student('1130525'), 'noteShares')))
  await assertFails(setDoc(at(student('1130524'), '0'), part), 'not once it is ready')
  await set('open', { ready: true, expiresAt: Timestamp.fromMillis(Date.now() - 1000) })
  await assertFails(getDoc(at(student('1130525'), '0')), 'not once it expired')
})

/** Students 1130524, 1130525 … on devices of the same name, and what calls as them. */
async function classmates(count) {
  const out = []
  for (let i = 0; i < count; i += 1) {
    const studentId = String(1130524 + i)
    await device(`p${i}`)
    await verify(`p${i}`, { ...signUp, studentId, nickname: `同學${i}` })
    out.push((data) => call(`p${i}`, data, { studentId }))
  }
  return out
}

async function publish(as, data = {}) {
  const { shareId, code } = await handlers.createNoteShare(as({ ...note, partCount: 1, public: true, license: 'CC BY-NC-ND 4.0', ...data }))
  await db.doc(`noteShares/${shareId}/noteShareParts/0`).set({ data: 'x' })
  await handlers.finishNoteShare(as({ shareId }))
  clock += 1000
  return { shareId, code }
}
const titles = ({ notes }) => notes.map(({ title }) => title)

test('public notes: listed for verified students, by subject and page, until taken down', async () => {
  const [a, b] = await classmates(2)
  const cover = '/9j/4AAQ'
  const math = await publish(a, { title: '數學', cover })
  await publish(b, { title: '物理', subject: '物理' })
  // One with a code, and one still being uploaded, are not in the list.
  const coded = await handlers.createNoteShare(a(note))
  await handlers.createNoteShare(a({ ...note, public: true, license: 'CC BY-NC-ND 4.0' }))
  await assert.rejects(handlers.createNoteShare(a({ ...note, public: true })), /同意以 CC BY-NC-ND 4\.0 授權/)
  assert.equal(math.code, '')

  const list = await handlers.listNoteShares(b())
  assert.deepEqual(titles(list), ['物理', '數學'])
  assert.equal(list.next, null)
  const [, seen] = list.notes
  assert.deepEqual([seen.shareId, seen.ownerName, seen.ownerGrade, seen.cover, seen.license, seen.mine, seen.hidden], [math.shareId, '同學0', 2, cover, 'CC BY-NC-ND 4.0', false, false])
  await handlers.updateProfile(a({ ...signUp, nickname: '新暱稱' }))
  assert.equal((await handlers.listNoteShares(b())).notes[1].ownerName, '新暱稱')
  assert.equal(JSON.stringify(list).includes('1130524'), false, 'the 學號 stays private')
  const again = await handlers.listNoteShares(b({ have: [math.shareId] }))
  assert.deepEqual([again.notes[1].title, again.notes[1].cover], ['數學', ''], 'a cover the phone has is not sent again')
  await assert.rejects(handlers.createNoteShare(a({ ...note, partCount: 9, public: true, license: 'CC BY-NC-ND 4.0' })), /無法公開/)
  assert.deepEqual(titles(await handlers.listNoteShares(b({ subject: '數學' }))), ['數學'])
  assert.deepEqual(titles(await handlers.listNoteShares(b({ subject: '' }))), [])
  assert.deepEqual(titles(await handlers.listNoteShares(b({ mine: true }))), ['物理'])
  assert.equal((await handlers.openNoteShare(b({ shareId: math.shareId }))).partCount, 1)
  await assert.rejects(handlers.openNoteShare(b({ shareId: coded.shareId })), /取消公開/, 'a coded share only opens by its code')
  await assert.rejects(handlers.listNoteShares(call('x')), /建中學生驗證/)

  await handlers.stopNoteShare(b({ shareId: math.shareId }))
  assert.equal((await handlers.listNoteShares(b())).notes.length, 2, 'only its owner takes it down')
  await handlers.stopNoteShare(a({ shareId: math.shareId }))
  assert.deepEqual(titles(await handlers.listNoteShares(b())), ['物理'])
  await assert.rejects(handlers.openNoteShare(b({ shareId: math.shareId })), /取消公開/)
  clock += 180 * 24 * 60 * 60 * 1000
  assert.deepEqual(titles(await handlers.listNoteShares(b())), [], 'expired, though TTL has not deleted it yet')
})

test('public notes: pages, ten each, a new copy in place of the old', async () => {
  const [a, b, c] = await classmates(3)
  for (const as of [a, b]) for (let i = 0; i < 10; i += 1) await publish(as)
  const last = await publish(c, { title: '最新' })
  const first = await handlers.listNoteShares(c())
  assert.equal(first.notes.length, 20)
  const second = await handlers.listNoteShares(c({ before: first.next }))
  assert.deepEqual([second.notes.length, second.next], [1, null])
  assert.equal(new Set([...first.notes, ...second.notes].map(({ shareId }) => shareId)).size, 21)

  await assert.rejects(handlers.createNoteShare(a({ ...note, public: true, license: 'CC BY-NC-ND 4.0' })), /最多同時公開 10 本/)
  await handlers.createNoteShare(a(note))
  const [mine] = (await handlers.listNoteShares(a({ mine: true }))).notes
  await publish(a, { title: '更新', replaces: mine.shareId })
  const after = await handlers.listNoteShares(a({ mine: true }))
  assert.equal(after.notes.length, 10)
  assert.equal(after.notes.some(({ shareId }) => shareId === mine.shareId), false)
  await publish(a, { title: '搶走', replaces: last.shareId }).then(() => assert.fail('someone else’s'), (error) => assert.match(error.message, /10 本/))
  assert.equal((await handlers.openNoteShare(b({ shareId: last.shareId }))).title, '最新')
})

test('public notes: three reports hide one, an author can be muted, and a banned student cannot publish', async () => {
  const [a, b, c, d] = await classmates(4)
  const { shareId } = await publish(a)
  const report = (as, reason = 'privacy') => handlers.reportNoteShare(as({ shareId, reason }))
  await assert.rejects(report(a), /你自己的筆記/)
  await assert.rejects(report(b, 'x'), /原因/)
  await report(b)
  await report(b)
  await report(c)
  assert.equal((await handlers.listNoteShares(d())).notes.length, 1, 'two students are not enough')
  // An update does not wash the reports off.
  const next = await publish(a, { replaces: shareId })
  await handlers.reportNoteShare(d({ shareId: next.shareId, reason: 'other', detail: '說明' }))
  assert.equal((await handlers.listNoteShares(d())).notes.length, 0)
  await assert.rejects(handlers.openNoteShare(d({ shareId: next.shareId })), /取消公開/)
  assert.deepEqual((await handlers.listNoteShares(a({ mine: true }))).notes.map(({ hidden }) => hidden), [true])
  const again = await publish(a, { replaces: next.shareId })
  assert.equal((await db.doc(`noteShares/${again.shareId}`).get()).data().listed, false)
  assert.equal((await db.collection('noteReports').get()).size, 3)

  const other = await publish(a, { title: '另一本' })
  await handlers.muteNoteAuthor(b({ shareId: other.shareId }))
  const quiet = await handlers.listNoteShares(b())
  assert.deepEqual([quiet.notes.length, quiet.muted], [0, 1])
  assert.equal((await handlers.listNoteShares(c())).notes.length, 1)
  await handlers.muteNoteAuthor(b({ clear: true }))
  assert.equal((await handlers.listNoteShares(b())).notes.length, 1)

  await db.doc('noteBans/1130526').set({})
  await assert.rejects(handlers.createNoteShare(c({ ...note, public: true, license: 'CC BY-NC-ND 4.0' })), /不能公開/)
  await handlers.createNoteShare(c(note))
  await handlers.deleteAccount(b())
  assert.equal((await db.collection('noteReports').get()).size, 2)
})

test('rules: a hidden note closes, and the moderation data is private', async () => {
  const set = (path, data) => env.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), path), data))
  const share = { ownerId: '1130524', partCount: 1, public: true, ready: true, expiresAt: Timestamp.fromMillis(Date.now() + 60_000) }
  await set('noteShares/s/noteShareParts/0', { data: 'x' })
  await set('noteShares/s', { ...share, hidden: false })
  await assertSucceeds(getDoc(doc(student('1130525'), 'noteShares/s/noteShareParts/0')))
  await set('noteShares/s', { ...share, hidden: true })
  await assertFails(getDoc(doc(student('1130525'), 'noteShares/s/noteShareParts/0')))
  await assertSucceeds(getDoc(doc(student('1130524'), 'noteShares/s/noteShareParts/0')))
  for (const path of ['noteReports/s_1130524', 'noteMutes/1130524', 'noteBans/1130524']) {
    await set(path, { ownerIds: [] })
    await assertFails(getDoc(doc(student('1130524'), path)))
    await assertFails(setDoc(doc(student('1130524'), path), {}))
  }
})
