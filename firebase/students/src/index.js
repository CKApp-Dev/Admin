// Callable functions for 建中卷王 in CK APP. Deploy with
//   firebase deploy --only functions:students,firestore
// from firebase/ (see README.md in this folder).
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { onCall } from 'firebase-functions/v2/https'

import { createHandlers } from './handlers.js'
import { NO_SECRETS } from './credentials.js'
import { sendVerificationEmail } from './mail.js'

const app = initializeApp()
const handlers = createHandlers({ db: getFirestore(app), auth: getAuth(app), FieldValue, sendMail: sendVerificationEmail })

// Taiwan, near the students. Small limits: these are cheap, rare calls, and a
// cap bounds the bill if someone hammers them.
const options = { region: 'asia-east1', maxInstances: 5, timeoutSeconds: 30, memory: '256MiB' }

export const studentRequestCode = onCall({ ...options, secrets: NO_SECRETS }, (request) => handlers.requestCode(request))
export const studentVerifyCode = onCall(options, (request) => handlers.verifyCode(request))
export const studentUpdateProfile = onCall(options, (request) => handlers.updateProfile(request))
export const studentSignOut = onCall(options, (request) => handlers.signOut(request))
export const studentDeleteAccount = onCall({ ...options, timeoutSeconds: 60 }, (request) => handlers.deleteAccount(request))
export const studyCreateGroup = onCall(options, (request) => handlers.createGroup(request))
export const studyJoinGroup = onCall(options, (request) => handlers.joinGroup(request))
export const studyLeaveGroup = onCall(options, (request) => handlers.leaveGroup(request))
export const meetingCreate = onCall(options, (request) => handlers.createMeeting(request))
export const meetingJoin = onCall(options, (request) => handlers.joinMeeting(request))
export const meetingUpdate = onCall(options, (request) => handlers.updateMeeting(request))
export const meetingLeave = onCall(options, (request) => handlers.leaveMeeting(request))
export const noteShareCreate = onCall(options, (request) => handlers.createNoteShare(request))
export const noteShareFinish = onCall(options, (request) => handlers.finishNoteShare(request))
export const noteShareOpen = onCall(options, (request) => handlers.openNoteShare(request))
export const noteShareStop = onCall(options, (request) => handlers.stopNoteShare(request))
export const noteShareList = onCall(options, (request) => handlers.listNoteShares(request))
export const noteShareReport = onCall(options, (request) => handlers.reportNoteShare(request))
export const noteShareMute = onCall(options, (request) => handlers.muteNoteAuthor(request))
