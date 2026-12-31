// 建中卷王's server side. A student proves they are a 建中 student by
// typing the code mailed to ck{學號}@gl.ck.tp.edu.tw; the device's existing
// anonymous Firebase account (the one push notifications use) then gets a
// `studentId` custom claim, which firestore.rules checks. Only this code
// writes students/*, the server fields of studyProfiles/* and studyGroups/*.
//
// Collections:
//   studentCodes/{studentId}      pending code: hash, salt, expiry, attempts, the device, the sign-up details
//   studentCodeDevices/{uid}      a device's recent code requests (rate limit)
//   students/{studentId}          private: name, class, seat, email, signed-in devices, groups
//   studyProfiles/{studentId}     seen by other students: nickname, grade, class, study status and today's total
//   studyProfiles/{id}/days/{d}   private: one day's seconds per subject (written by the app)
//   studyGroups/{groupId}         name, owner, members (≤ 30), invite code
//   studyGroupCodes/{code}        invite code → group
//   meetings/{id}                 約開會: name, place, note, candidate days and hours, the chosen time, members (≤ 30), invite code
//   meetings/{id}/availability/{studentId}  when a member can meet (written by the app, firestore.rules checks it)
//   meetingCodes/{code}           invite code → meeting
//   noteShares/{id}               筆記: a shared copy of a note: owner, title, subject, page and part counts, code, expiry
//   noteShares/{id}/noteShareParts/{n}  the copy itself, cut into parts (written by the app, firestore.rules checks it)
//   noteShareCodes/{code}         share code → shared copy
//                                 A `public` copy has no code: every verified student finds it in noteShareList.
//   noteReports/{shareId}_{studentId}  a report of a public note, for an admin to read
//   noteMutes/{studentId}         whose public notes a student does not want to see
//   noteBans/{studentId}          added by hand: this student may not publish notes
import { HttpsError } from 'firebase-functions/v2/https'

import { CODE_TTL_MS, MAX_ATTEMPTS, REQUESTS_PER_DEVICE_PER_HOUR, codeMatches, hashCode, newCode, newInviteCode, newSalt, nextSendTimes, secondsUntilSend } from './codes.js'
import {
  NOTE_LICENSE, cleanCode, cleanGroupId, cleanGroupName, cleanInviteCode, cleanMeetingDates, cleanMeetingDecision, cleanMeetingHours,
  cleanMeetingNote, cleanMeetingPlace, cleanMeetingTitle, cleanNoteCover, cleanNoteReport,
  cleanNoteShare, cleanNoteSubject, cleanProfile, cleanPurpose, cleanStudentId, studentEmail,
} from './validate.js'

/** Devices one student can be signed in on at once; the oldest is signed out. */
export const MAX_DEVICES = 3
export const MAX_GROUPS_PER_STUDENT = 5
/** Firestore `in` queries take 30 values: the app reads a group's members in one. */
export const MAX_GROUP_MEMBERS = 30
export const MAX_MEETINGS_PER_STUDENT = 10
/** The app reads a meeting's members' nicknames with one `in` query too. */
export const MAX_MEETING_MEMBERS = 30
/** Notes one student can be sharing at once, and how long each share code works. */
export const MAX_NOTE_SHARES = 10
export const NOTE_SHARE_MS = 30 * 24 * 60 * 60 * 1000
/** Public notes are counted apart from the ones with codes, and stay about a semester. */
export const PUBLIC_NOTE_MS = 180 * 24 * 60 * 60 * 1000
export const PUBLIC_NOTES_PAGE = 20
/** Public notes are stored for months and downloaded by many, so they are smaller: 6.4 MB. Storage and traffic are billed. */
export const MAX_PUBLIC_NOTE_PARTS = 8
/** This many students reporting a public note hides it until an admin looks. */
export const NOTE_REPORTS_TO_HIDE = 3
const MAX_MUTES = 500
/** An upload that has not finished by then was given up. */
const NOTE_UPLOAD_MS = 60 * 60 * 1000

function fail(code, message, details) {
  return new HttpsError(code, message, details)
}

function deviceUid(request) {
  const uid = request.auth?.uid
  if (typeof uid !== 'string' || !uid) throw fail('unauthenticated', '請連上網路後再試一次。')
  return uid
}

function publicFields(profile) {
  return { nickname: profile.nickname, grade: profile.grade, classId: profile.classId }
}

/**
 * Everything the handlers need from the outside, so tests can pass fakes.
 * @param {{ db: FirebaseFirestore.Firestore, auth: import('firebase-admin/auth').Auth,
 *   FieldValue: typeof import('firebase-admin/firestore').FieldValue,
 *   sendMail: (message: { to: string, name: string, code: string, minutes: number }) => Promise<void>,
 *   now?: () => number }} deps
 */
export function createHandlers({ db, auth, FieldValue, sendMail, now = Date.now }) {
  const students = db.collection('students')
  const profiles = db.collection('studyProfiles')
  const codes = db.collection('studentCodes')
  const devices = db.collection('studentCodeDevices')
  const groups = db.collection('studyGroups')
  const groupCodes = db.collection('studyGroupCodes')
  const meetings = db.collection('meetings')
  const meetingCodes = db.collection('meetingCodes')
  const noteShares = db.collection('noteShares')
  const noteShareCodes = db.collection('noteShareCodes')
  const noteReports = db.collection('noteReports')
  const noteMutes = db.collection('noteMutes')
  const noteBans = db.collection('noteBans')

  /** A fresh invite code no group of `codes` uses yet, read inside `tx`. */
  async function freeInviteCode(tx, codes) {
    for (let tries = 0; tries < 8; tries += 1) {
      const candidate = newInviteCode()
      if (!(await tx.get(codes.doc(candidate))).exists) return candidate
    }
    throw fail('unavailable', '請再試一次。')
  }

  /** The meeting's schedule fields from `data`, each checked; `current` fills in what `data` leaves out. */
  function meetingFields(data, current) {
    const fields = {}
    if (!current || data.title !== undefined) {
      fields.title = cleanMeetingTitle(data.title)
      if (!fields.title) throw fail('invalid-argument', '名稱需要 1 到 30 個字。')
    }
    if (!current || data.place !== undefined) {
      fields.place = cleanMeetingPlace(data.place)
      if (fields.place === null) throw fail('invalid-argument', '地點最多 60 個字。')
    }
    if (!current || data.note !== undefined) {
      fields.note = cleanMeetingNote(data.note)
      if (fields.note === null) throw fail('invalid-argument', '備註最多 200 個字。')
    }
    if (!current || data.dates !== undefined) {
      fields.dates = cleanMeetingDates(data.dates, now())
      if (!fields.dates) throw fail('invalid-argument', '請選 1 到 7 天，一年內的日期。')
    }
    if (!current || data.startHour !== undefined || data.endHour !== undefined) {
      const hours = cleanMeetingHours(data.startHour ?? current?.startHour, data.endHour ?? current?.endHour)
      if (!hours) throw fail('invalid-argument', '結束時間要晚於開始時間。')
      Object.assign(fields, hours)
    }
    const grid = {
      dates: fields.dates ?? current?.dates ?? [],
      startHour: fields.startHour ?? current?.startHour ?? 0,
      endHour: fields.endHour ?? current?.endHour ?? 24,
    }
    if (data.decision !== undefined) {
      const decision = cleanMeetingDecision(data.decision, grid)
      if (decision === undefined) throw fail('invalid-argument', '選的時間不在候選的日期或時段裡。')
      fields.decision = decision
    } else if (!current) {
      fields.decision = null
    } else if (current.decision && cleanMeetingDecision(current.decision, grid) === undefined) {
      // The days or hours moved away from the chosen time: it is no longer decided.
      fields.decision = null
    }
    return fields
  }

  async function setStudentClaim(uid, studentId) {
    const user = await auth.getUser(uid)
    const claims = { ...(user.customClaims ?? {}) }
    if (studentId) claims.studentId = studentId
    else delete claims.studentId
    await auth.setCustomUserClaims(uid, claims)
  }

  /** Clears the claim of devices that were signed out of `studentId`, unless they moved on to another student. */
  async function clearClaims(uids, studentId) {
    await Promise.all(uids.map(async (uid) => {
      try {
        const user = await auth.getUser(uid)
        if (user.customClaims?.studentId === studentId) await setStudentClaim(uid, '')
      } catch {
        // The device's account is gone: nothing to clear.
      }
    }))
  }

  /**
   * The signed-in student, checked against students/{id}.uids rather than
   * the token alone, so a sign-out applies at once, not when the token expires.
   */
  async function requireStudent(request) {
    const uid = deviceUid(request)
    const studentId = cleanStudentId(request.auth?.token?.studentId)
    if (studentId) {
      const snapshot = await students.doc(studentId).get()
      if (snapshot.exists && (snapshot.data().uids ?? []).includes(uid)) return { uid, studentId, student: snapshot.data() }
    }
    throw fail('permission-denied', '請先完成建中學生驗證。')
  }

  return {
    /** Mails a code to the school account of the given 學號. */
    async requestCode(request) {
      const uid = deviceUid(request)
      const studentId = cleanStudentId(request.data?.studentId)
      const profile = cleanProfile(request.data)
      if (!studentId) throw fail('invalid-argument', '學號應為 6 到 8 位數字。')
      if (!profile) throw fail('invalid-argument', '請確認年級、班級、座號、姓名與暱稱都填寫正確。')
      const email = studentEmail(studentId)
      const time = now()
      const code = newCode()
      const salt = newSalt()

      await db.runTransaction(async (tx) => {
        const [pending, device] = await Promise.all([tx.get(codes.doc(studentId)), tx.get(devices.doc(uid))])
        const deviceTimes = nextSendTimes(device.data()?.times, time, { interval: 0, perHour: REQUESTS_PER_DEVICE_PER_HOUR })
        if (!deviceTimes) throw fail('resource-exhausted', '這支手機申請太多次了，請一小時後再試。')
        const previous = pending.data()?.sendTimes
        const sendTimes = nextSendTimes(previous, time)
        if (!sendTimes) {
          const wait = secondsUntilSend(previous, time)
          throw fail('resource-exhausted', wait > 60 ? `寄太多次了，請 ${Math.ceil(wait / 60)} 分鐘後再試。` : `請 ${wait} 秒後再重寄。`, { retryAfter: wait })
        }
        tx.set(devices.doc(uid), { times: deviceTimes })
        // A new code replaces the old one and is tied to the device that asked for it.
        tx.set(codes.doc(studentId), {
          uid, salt, codeHash: hashCode(code, salt), expiresAt: time + CODE_TTL_MS, attempts: 0, sendTimes, profile,
        })
      })

      try {
        await sendMail({ to: email, name: profile.name, code, minutes: CODE_TTL_MS / 60_000, purpose: cleanPurpose(request.data?.purpose) })
      } catch (error) {
        console.error('Verification email failed', { studentId, error: error?.name ?? 'Error' })
        throw fail('unavailable', '驗證信寄送失敗，請稍後再試。')
      }
      return { email, expiresInSeconds: CODE_TTL_MS / 1000 }
    },

    /** Checks the typed code; on success the device becomes this student's. */
    async verifyCode(request) {
      const uid = deviceUid(request)
      const studentId = cleanStudentId(request.data?.studentId)
      const code = cleanCode(request.data?.code)
      if (!studentId || !code) throw fail('invalid-argument', '請輸入信中的 6 位數驗證碼。')
      // The claim the device holds now, which may name another student.
      const previousId = cleanStudentId((await auth.getUser(uid)).customClaims?.studentId)
      const time = now()

      const outcome = await db.runTransaction(async (tx) => {
        const reads = [tx.get(codes.doc(studentId)), tx.get(students.doc(studentId)), tx.get(profiles.doc(studentId))]
        if (previousId && previousId !== studentId) reads.push(tx.get(students.doc(previousId)))
        const [pending, student, profile, previousStudent] = await Promise.all(reads)
        const data = pending.data()
        if (!pending.exists || data.uid !== uid) return { error: fail('failed-precondition', '請先按「寄送驗證碼」。') }
        if (data.expiresAt < time) {
          tx.delete(pending.ref)
          return { error: fail('deadline-exceeded', '驗證碼已過期，請重新寄送。') }
        }
        if (!codeMatches(code, data.salt, data.codeHash)) {
          const attempts = (data.attempts ?? 0) + 1
          if (attempts >= MAX_ATTEMPTS) {
            // Burnt; sendTimes go with it, but the device limit still holds.
            tx.delete(pending.ref)
            return { error: fail('resource-exhausted', '錯誤次數太多，請重新寄送驗證碼。') }
          }
          tx.update(pending.ref, { attempts })
          return { error: fail('invalid-argument', `驗證碼不正確，還可以再試 ${MAX_ATTEMPTS - attempts} 次。`) }
        }

        const details = data.profile
        const signedIn = [...(student.data()?.uids ?? []).filter((other) => other !== uid), uid]
        const signedOut = signedIn.slice(0, Math.max(0, signedIn.length - MAX_DEVICES))
        const uids = signedIn.slice(signedOut.length)
        tx.delete(pending.ref)
        tx.set(students.doc(studentId), {
          studentId,
          email: studentEmail(studentId),
          ...details,
          uids,
          groupIds: student.data()?.groupIds ?? [],
          meetingIds: student.data()?.meetingIds ?? [],
          verifiedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        })
        if (profile.exists) {
          tx.update(profile.ref, { ...publicFields(details) })
        } else {
          tx.set(profile.ref, {
            ...publicFields(details),
            status: 'idle',
            subject: '',
            statusSince: FieldValue.serverTimestamp(),
            day: '',
            daySeconds: 0,
            updatedAt: FieldValue.serverTimestamp(),
          })
        }
        if (previousStudent?.exists) {
          tx.update(previousStudent.ref, { uids: FieldValue.arrayRemove(uid) })
        }
        return { signedOut }
      })
      if (outcome.error) throw outcome.error

      await setStudentClaim(uid, studentId)
      await clearClaims(outcome.signedOut, studentId)
      return { studentId }
    },

    /** Changes class, seat, name or nickname (e.g. in a new school year). */
    async updateProfile(request) {
      const { studentId } = await requireStudent(request)
      const details = cleanProfile(request.data)
      if (!details) throw fail('invalid-argument', '請確認年級、班級、座號、姓名與暱稱都填寫正確。')
      const batch = db.batch()
      batch.update(students.doc(studentId), { ...details, updatedAt: FieldValue.serverTimestamp() })
      batch.update(profiles.doc(studentId), publicFields(details))
      // Public notes name their author for months, so they follow the change.
      for (const share of (await noteShares.where('ownerId', '==', studentId).get()).docs) {
        if (share.data().public) batch.update(share.ref, { ownerName: details.nickname, ownerGrade: details.grade })
      }
      await batch.commit()
      return { ok: true }
    },

    /** Signs this device out; the account and its study time stay. */
    async signOut(request) {
      const uid = deviceUid(request)
      const studentId = cleanStudentId((await auth.getUser(uid)).customClaims?.studentId)
      if (studentId) {
        const remaining = await db.runTransaction(async (tx) => {
          const snapshot = await tx.get(students.doc(studentId))
          if (!snapshot.exists) return 0
          const uids = (snapshot.data().uids ?? []).filter((other) => other !== uid)
          tx.update(snapshot.ref, { uids })
          return uids.length
        })
        // Nobody can still be studying on a device that is signed out.
        if (remaining === 0) {
          await profiles.doc(studentId).update({ status: 'idle', subject: '', statusSince: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }).catch(() => {})
        }
      }
      await setStudentClaim(uid, '')
      return { ok: true }
    },

    /** Deletes the student's data everywhere and signs every device out. */
    async deleteAccount(request) {
      const { studentId, student } = await requireStudent(request)
      for (const groupId of student.groupIds ?? []) await leaveGroup(studentId, groupId)
      for (const meetingId of student.meetingIds ?? []) await leaveMeeting(studentId, meetingId)
      for (const share of (await noteShares.where('ownerId', '==', studentId).get()).docs) await removeNoteShare(share)
      for (const report of (await noteReports.where('reporterId', '==', studentId).get()).docs) await report.ref.delete()
      await noteMutes.doc(studentId).delete()
      await db.recursiveDelete(profiles.doc(studentId))
      await students.doc(studentId).delete()
      await codes.doc(studentId).delete()
      await clearClaims(student.uids ?? [], studentId)
      return { ok: true }
    },

    async createGroup(request) {
      const { studentId } = await requireStudent(request)
      const name = cleanGroupName(request.data?.name)
      if (!name) throw fail('invalid-argument', '群組名稱需要 1 到 20 個字。')
      const group = groups.doc()
      const inviteCode = await db.runTransaction(async (tx) => {
        const student = await tx.get(students.doc(studentId))
        if ((student.data()?.groupIds ?? []).length >= MAX_GROUPS_PER_STUDENT) {
          throw fail('resource-exhausted', `最多只能加入 ${MAX_GROUPS_PER_STUDENT} 個群組。`)
        }
        const code = await freeInviteCode(tx, groupCodes)
        tx.set(group, {
          name, ownerId: studentId, memberIds: [studentId], inviteCode: code,
          createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        })
        tx.set(groupCodes.doc(code), { groupId: group.id })
        tx.update(student.ref, { groupIds: FieldValue.arrayUnion(group.id) })
        return code
      })
      return { groupId: group.id, inviteCode }
    },

    async joinGroup(request) {
      const { studentId } = await requireStudent(request)
      const inviteCode = cleanInviteCode(request.data?.inviteCode)
      if (!inviteCode) throw fail('invalid-argument', '邀請碼是 6 個英文字母或數字。')
      const groupId = await db.runTransaction(async (tx) => {
        const link = await tx.get(groupCodes.doc(inviteCode))
        const id = cleanGroupId(link.data()?.groupId)
        if (!id) throw fail('not-found', '找不到這個邀請碼的群組。')
        const [group, student] = await Promise.all([tx.get(groups.doc(id)), tx.get(students.doc(studentId))])
        if (!group.exists) throw fail('not-found', '找不到這個邀請碼的群組。')
        const members = group.data().memberIds ?? []
        if (members.includes(studentId)) return id
        if (members.length >= MAX_GROUP_MEMBERS) throw fail('resource-exhausted', `這個群組已滿 ${MAX_GROUP_MEMBERS} 人。`)
        if ((student.data()?.groupIds ?? []).length >= MAX_GROUPS_PER_STUDENT) {
          throw fail('resource-exhausted', `最多只能加入 ${MAX_GROUPS_PER_STUDENT} 個群組。`)
        }
        tx.update(group.ref, { memberIds: FieldValue.arrayUnion(studentId), updatedAt: FieldValue.serverTimestamp() })
        tx.update(student.ref, { groupIds: FieldValue.arrayUnion(id) })
        return id
      })
      return { groupId }
    },

    async leaveGroup(request) {
      const { studentId } = await requireStudent(request)
      const groupId = cleanGroupId(request.data?.groupId)
      if (!groupId) throw fail('invalid-argument', '找不到這個群組。')
      await leaveGroup(studentId, groupId)
      return { ok: true }
    },

    /** 約開會: a meeting with its candidate days and hours; the creator is its first member. */
    async createMeeting(request) {
      const { studentId } = await requireStudent(request)
      const fields = meetingFields(request.data ?? {}, null)
      const meeting = meetings.doc()
      const inviteCode = await db.runTransaction(async (tx) => {
        const student = await tx.get(students.doc(studentId))
        if ((student.data()?.meetingIds ?? []).length >= MAX_MEETINGS_PER_STUDENT) {
          throw fail('resource-exhausted', `最多只能加入 ${MAX_MEETINGS_PER_STUDENT} 個會議，請先離開已經結束的。`)
        }
        const code = await freeInviteCode(tx, meetingCodes)
        tx.set(meeting, {
          ...fields, ownerId: studentId, memberIds: [studentId], inviteCode: code,
          createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        })
        tx.set(meetingCodes.doc(code), { meetingId: meeting.id })
        tx.update(student.ref, { meetingIds: FieldValue.arrayUnion(meeting.id) })
        return code
      })
      return { meetingId: meeting.id, inviteCode }
    },

    async joinMeeting(request) {
      const { studentId } = await requireStudent(request)
      const inviteCode = cleanInviteCode(request.data?.inviteCode)
      if (!inviteCode) throw fail('invalid-argument', '邀請碼是 6 個英文字母或數字。')
      const meetingId = await db.runTransaction(async (tx) => {
        const link = await tx.get(meetingCodes.doc(inviteCode))
        const id = cleanGroupId(link.data()?.meetingId)
        if (!id) throw fail('not-found', '找不到這個邀請碼的會議。')
        const [meeting, student] = await Promise.all([tx.get(meetings.doc(id)), tx.get(students.doc(studentId))])
        if (!meeting.exists) throw fail('not-found', '找不到這個邀請碼的會議。')
        const members = meeting.data().memberIds ?? []
        if (members.includes(studentId)) return id
        if (members.length >= MAX_MEETING_MEMBERS) throw fail('resource-exhausted', `這個會議已滿 ${MAX_MEETING_MEMBERS} 人。`)
        if ((student.data()?.meetingIds ?? []).length >= MAX_MEETINGS_PER_STUDENT) {
          throw fail('resource-exhausted', `最多只能加入 ${MAX_MEETINGS_PER_STUDENT} 個會議，請先離開已經結束的。`)
        }
        tx.update(meeting.ref, { memberIds: FieldValue.arrayUnion(studentId), updatedAt: FieldValue.serverTimestamp() })
        tx.update(student.ref, { meetingIds: FieldValue.arrayUnion(id) })
        return id
      })
      return { meetingId }
    },

    /**
     * Any member may change the name, place, note, days or hours, or choose
     * (or clear, with `decision: null`) the time; fields left out stay.
     */
    async updateMeeting(request) {
      const { studentId } = await requireStudent(request)
      const meetingId = cleanGroupId(request.data?.meetingId)
      if (!meetingId) throw fail('invalid-argument', '找不到這個會議。')
      await db.runTransaction(async (tx) => {
        const meeting = await tx.get(meetings.doc(meetingId))
        if (!meeting.exists || !(meeting.data().memberIds ?? []).includes(studentId)) throw fail('not-found', '找不到這個會議。')
        const fields = meetingFields(request.data, meeting.data())
        tx.update(meeting.ref, { ...fields, updatedAt: FieldValue.serverTimestamp() })
      })
      return { ok: true }
    },

    async leaveMeeting(request) {
      const { studentId } = await requireStudent(request)
      const meetingId = cleanGroupId(request.data?.meetingId)
      if (!meetingId) throw fail('invalid-argument', '找不到這個會議。')
      await leaveMeeting(studentId, meetingId)
      return { ok: true }
    },

    /**
     * 筆記: starts sharing a copy of a note. The app then writes its parts
     * itself (firestore.rules) and calls finishNoteShare; the code does not
     * work before that. With `public` it gets no code but is listed for every
     * verified student. `replaces` names the student's copy this one takes
     * over from once it is finished.
     */
    async createNoteShare(request) {
      const { studentId, student } = await requireStudent(request)
      const fields = cleanNoteShare(request.data)
      if (!fields) throw fail('invalid-argument', '這本筆記太大，無法分享。')
      const isPublic = request.data.public === true
      if (isPublic && request.data.license !== NOTE_LICENSE) throw fail('failed-precondition', `公開筆記要先同意以 ${NOTE_LICENSE} 授權，請更新 CK APP 後再試。`)
      if (isPublic && (await noteBans.doc(studentId).get()).exists) throw fail('failed-precondition', '你的帳號目前不能公開筆記。')
      if (isPublic && fields.partCount > MAX_PUBLIC_NOTE_PARTS) throw fail('invalid-argument', '這本筆記的照片或 PDF 太多，無法公開。可以用代碼分享。')
      const replaces = cleanGroupId(request.data.replaces)
      const time = now()
      // TTL deletes expired copies within a day or so; do not count them until then.
      for (const share of (await noteShares.where('ownerId', '==', studentId).get()).docs) {
        const { expiresAt, ready, createdAt } = share.data()
        if (expiresAt.toMillis() <= time || (!ready && createdAt.toMillis() <= time - NOTE_UPLOAD_MS)) await removeNoteShare(share)
      }
      const share = noteShares.doc()
      const expiresAt = new Date(time + (isPublic ? PUBLIC_NOTE_MS : NOTE_SHARE_MS))
      const code = await db.runTransaction(async (tx) => {
        const mine = await tx.get(noteShares.where('ownerId', '==', studentId))
        const others = mine.docs.filter((other) => other.id !== replaces && (other.data().public === true) === isPublic)
        if (others.length >= MAX_NOTE_SHARES) {
          throw fail('resource-exhausted', isPublic
            ? `最多同時公開 ${MAX_NOTE_SHARES} 本筆記，請先取消公開其他筆記。`
            : `最多同時分享 ${MAX_NOTE_SHARES} 本筆記，請先停止分享其他筆記。`)
        }
        const old = mine.docs.find((other) => other.id === replaces && (other.data().public === true) === isPublic)
        const free = isPublic ? '' : await freeInviteCode(tx, noteShareCodes)
        tx.set(share, {
          ...fields, ownerId: studentId, ownerName: student.nickname ?? '', code: free, ready: false, createdAt: new Date(time), expiresAt,
          public: isPublic, listed: false, hidden: false, replaces: old?.id ?? '',
          ...(isPublic ? { license: NOTE_LICENSE, ownerGrade: student.grade ?? 0, cover: cleanNoteCover(request.data.cover), reporterIds: [] } : {}),
        })
        if (free) tx.set(noteShareCodes.doc(free), { shareId: share.id, expiresAt })
        return free
      })
      return { shareId: share.id, code, expiresAt: expiresAt.getTime() }
    },

    /** The last part is up: from now on the code works and the copy cannot change. */
    async finishNoteShare(request) {
      const { studentId } = await requireStudent(request)
      const share = await ownNoteShare(studentId, request.data?.shareId)
      const parts = await share.ref.collection('noteShareParts').count().get()
      if (parts.data().count !== share.data().partCount) throw fail('failed-precondition', '筆記沒有上傳完整，請再試一次。')
      const { replaces } = share.data()
      const old = replaces ? await noteShares.doc(replaces).get() : null
      await db.runTransaction(async (tx) => {
        // Reports follow the note to its new copy, so a new upload does not clear them.
        const before = old ? (await tx.get(old.ref)).data() : undefined
        const hidden = before?.hidden === true
        tx.update(share.ref, {
          ready: true, listed: share.data().public === true && !hidden, hidden, replaces: '',
          ...(before?.reporterIds ? { reporterIds: before.reporterIds } : {}),
        })
      })
      if (old?.exists) await removeNoteShare(old)
      return { ok: true }
    },

    /** What a share code, or a public note's id, opens; the id lets the app read the parts. */
    async openNoteShare(request) {
      const { studentId } = await requireStudent(request)
      if (request.data?.shareId !== undefined) {
        const id = cleanGroupId(request.data.shareId)
        const share = id ? await noteShares.doc(id).get() : null
        if (!share?.exists || !canSeePublic(share.data(), studentId)) throw fail('not-found', '這本筆記已經取消公開。')
        return publicNote(share, studentId)
      }
      const code = cleanInviteCode(request.data?.code)
      if (!code) throw fail('invalid-argument', '分享代碼是 6 個英文字母或數字。')
      const shareId = cleanGroupId((await noteShareCodes.doc(code).get()).data()?.shareId)
      const data = shareId ? (await noteShares.doc(shareId).get()).data() : undefined
      if (!data?.ready || data.expiresAt.toMillis() <= now()) throw fail('not-found', '找不到這個代碼的筆記，可能已過期或停止分享。')
      return { shareId, title: data.title, subject: data.subject, pageCount: data.pageCount, partCount: data.partCount, ownerName: data.ownerName }
    },

    /** Stops the code and deletes the copy; copies classmates already took stay theirs. */
    async stopNoteShare(request) {
      const { studentId } = await requireStudent(request)
      const shareId = cleanGroupId(request.data?.shareId)
      const share = shareId ? await noteShares.doc(shareId).get() : null
      // Already expired and deleted is as good as stopped.
      if (share?.exists && share.data().ownerId === studentId) await removeNoteShare(share)
      return { ok: true }
    },

    /**
     * Public notes, the newest first, a page at a time: `subject` narrows them
     * and `before` is the last page's `next`. With `mine`, all of the
     * student's own, hidden ones too. Covers of the notes in `have` are on the
     * phone already and are left out, as traffic is billed.
     */
    async listNoteShares(request) {
      const { studentId } = await requireStudent(request)
      const have = new Set(Array.isArray(request.data?.have) ? request.data.have.slice(0, 500) : [])
      const listed = (share) => ({ ...publicNote(share, studentId), ...(have.has(share.id) ? { cover: '' } : {}) })
      if (request.data?.mine === true) {
        const mine = (await noteShares.where('ownerId', '==', studentId).get()).docs
          .filter((share) => canSeePublic(share.data(), studentId))
          .sort((a, b) => b.data().createdAt.toMillis() - a.data().createdAt.toMillis())
        return { notes: mine.map(listed), next: null, muted: 0 }
      }
      const subject = cleanNoteSubject(request.data?.subject)
      const { before } = request.data ?? {}
      let query = noteShares.where('listed', '==', true)
      if (subject !== null) query = query.where('subject', '==', subject)
      query = query.orderBy('createdAt', 'desc')
      if (Number.isSafeInteger(before) && before > 0) query = query.startAfter(new Date(before))
      const [page, mutes] = await Promise.all([query.limit(PUBLIC_NOTES_PAGE).get(), noteMutes.doc(studentId).get()])
      const muted = new Set(mutes.data()?.ownerIds ?? [])
      return {
        muted: muted.size,
        notes: page.docs
          .filter((share) => canSeePublic(share.data(), studentId) && !muted.has(share.data().ownerId))
          .map(listed),
        next: page.size === PUBLIC_NOTES_PAGE ? page.docs[page.size - 1].data().createdAt.toMillis() : null,
      }
    },

    /** Reports a public note. Enough students doing so hides it; an admin finds the reports in noteReports. */
    async reportNoteShare(request) {
      const { studentId } = await requireStudent(request)
      const report = cleanNoteReport(request.data)
      if (!report) throw fail('invalid-argument', '請選擇檢舉的原因，說明最多 200 個字。')
      const shareId = cleanGroupId(request.data.shareId)
      if (!shareId) throw fail('not-found', '這本筆記已經取消公開。')
      await db.runTransaction(async (tx) => {
        const share = await tx.get(noteShares.doc(shareId))
        const data = share.data()
        if (!data || !canSeePublic(data, studentId)) throw fail('not-found', '這本筆記已經取消公開。')
        if (data.ownerId === studentId) throw fail('failed-precondition', '這是你自己的筆記。')
        const reporterIds = [...new Set([...(data.reporterIds ?? []), studentId])]
        const hidden = reporterIds.length >= NOTE_REPORTS_TO_HIDE
        tx.set(noteReports.doc(`${shareId}_${studentId}`), {
          ...report, shareId, title: data.title, ownerId: data.ownerId, reporterId: studentId, createdAt: new Date(now()),
        })
        tx.update(share.ref, { reporterIds, ...(hidden ? { hidden, listed: false } : {}) })
      })
      console.warn('Public note reported', { shareId, reason: report.reason })
      return { ok: true }
    },

    /** Leaves the author of `shareId` out of this student's lists; with `clear`, shows everyone again. */
    async muteNoteAuthor(request) {
      const { studentId } = await requireStudent(request)
      if (request.data?.clear === true) {
        await noteMutes.doc(studentId).delete()
        return { ok: true }
      }
      const shareId = cleanGroupId(request.data?.shareId)
      const data = shareId ? (await noteShares.doc(shareId).get()).data() : undefined
      if (!data?.public || data.ownerId === studentId) throw fail('not-found', '找不到這本筆記的作者。')
      await db.runTransaction(async (tx) => {
        const mutes = await tx.get(noteMutes.doc(studentId))
        const ownerIds = [...new Set([...(mutes.data()?.ownerIds ?? []), data.ownerId])].slice(-MAX_MUTES)
        tx.set(mutes.ref, { ownerIds })
      })
      return { ok: true }
    },
  }

  /** Everyone sees a public note until it expires or is hidden; its owner sees it hidden too. */
  function canSeePublic(data, studentId) {
    return data.public === true && data.ready && data.expiresAt.toMillis() > now() && (!data.hidden || data.ownerId === studentId)
  }

  /** What other students get of a public note: the nickname and grade, never the 學號. */
  function publicNote(share, studentId) {
    const { title, subject, pageCount, partCount, ownerName, ownerGrade, cover, license, createdAt, expiresAt, hidden, ownerId } = share.data()
    return {
      shareId: share.id, title, subject, pageCount, partCount, ownerName, ownerGrade, cover, license,
      createdAt: createdAt.toMillis(), expiresAt: expiresAt.toMillis(), mine: ownerId === studentId, hidden,
    }
  }

  async function ownNoteShare(studentId, value) {
    const shareId = cleanGroupId(value)
    const share = shareId ? await noteShares.doc(shareId).get() : null
    if (!share?.exists || share.data().ownerId !== studentId) throw fail('not-found', '找不到這份分享，請重新分享。')
    return share
  }

  async function removeNoteShare(share) {
    const { code } = share.data()
    if (code) await noteShareCodes.doc(code).delete()
    await db.recursiveDelete(share.ref)
  }

  /** Removes the student and their availability; the last one out deletes the meeting, and an owner leaving hands it on. */
  async function leaveMeeting(studentId, meetingId) {
    const emptied = await db.runTransaction(async (tx) => {
      const meeting = await tx.get(meetings.doc(meetingId))
      tx.update(students.doc(studentId), { meetingIds: FieldValue.arrayRemove(meetingId) })
      if (!meeting.exists) return false
      const data = meeting.data()
      const members = (data.memberIds ?? []).filter((id) => id !== studentId)
      tx.delete(meeting.ref.collection('availability').doc(studentId))
      if (members.length === 0) {
        tx.delete(meeting.ref)
        if (data.inviteCode) tx.delete(meetingCodes.doc(data.inviteCode))
        return true
      }
      tx.update(meeting.ref, {
        memberIds: members,
        ownerId: data.ownerId === studentId ? members[0] : data.ownerId,
        updatedAt: FieldValue.serverTimestamp(),
      })
      return false
    })
    // Anything left under it, e.g. a write that raced the last member out.
    if (emptied) await db.recursiveDelete(meetings.doc(meetingId))
  }

  /** Removes the student; the last one out deletes the group, and an owner leaving hands it on. */
  async function leaveGroup(studentId, groupId) {
    await db.runTransaction(async (tx) => {
      const group = await tx.get(groups.doc(groupId))
      tx.update(students.doc(studentId), { groupIds: FieldValue.arrayRemove(groupId) })
      if (!group.exists) return
      const data = group.data()
      const members = (data.memberIds ?? []).filter((id) => id !== studentId)
      if (members.length === 0) {
        tx.delete(group.ref)
        if (data.inviteCode) tx.delete(groupCodes.doc(data.inviteCode))
        return
      }
      tx.update(group.ref, {
        memberIds: members,
        ownerId: data.ownerId === studentId ? members[0] : data.ownerId,
        updatedAt: FieldValue.serverTimestamp(),
      })
    })
  }
}
