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

test('a code goes to ck{學號}@gl.ck.tp.edu.tw and signs the device in', async () => {
  const uid = await device('phone-a')
  const sent = await handlers.requestCode(call(uid, { ...signUp, email: 'me@gmail.com' }))
  assert.equal(sent.email, 'ck1130524@gl.ck.tp.edu.tw')
  assert.equal(mail[0].to, 'ck1130524@gl.ck.tp.edu.tw')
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
