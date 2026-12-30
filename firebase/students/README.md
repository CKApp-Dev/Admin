# 建中卷王 functions

The server side of CK APP's 建中卷王 (校園 → 建中卷王): a YPT-style study timer
with study groups and a school ranking, for 建中 students only; and of
約開會, which finds a time for a group of them to meet.

## How a student proves they are a 建中 student

1. In the app they enter grade, class, seat number, name, 學號 and nickname.
2. `studentRequestCode` emails a 6-digit code to **ck{學號}@gl.ck.tp.edu.tw**.
   The address is always built from the 學號; the app never supplies one, so
   nobody can claim someone else's 學號 without their school inbox.
3. `studentVerifyCode` checks the code and adds a `studentId` custom claim to the
   device's existing anonymous Firebase account (the one push notifications
   already use). `firestore.rules` grants 建中卷王 access by that claim.

Codes are stored only as a salted SHA-256 hash, expire after 10 minutes, are
tied to the device that requested them, and are burnt after 5 wrong tries.
A student gets at most one email a minute and five an hour, and a device can
make at most 10 requests an hour. One student can be signed in on 3 devices;
a fourth signs out the oldest.

## Data

| Path | Who reads | Who writes |
| --- | --- | --- |
| `students/{學號}`: name, class, seat, email, devices, groups | the student | these functions |
| `studyProfiles/{學號}`: nickname, grade, class, status, today's total | verified students | functions (nickname, class); the student (status and total, limited by the rules) |
| `studyProfiles/{學號}/days/{YYYY-MM-DD}`: seconds per subject | the student | the student |
| `studyGroups/{id}`: name, owner, members (≤ 30), invite code | its members | these functions |
| `meetings/{id}` (約開會): name, place, note, 1–7 candidate days, hours, chosen time, owner, members (≤ 30), invite code | its members | these functions (`meetingCreate`, `meetingJoin`, `meetingUpdate`, `meetingLeave`) |
| `meetings/{id}/availability/{學號}`: per candidate day, 24 `0`/`1` hours | the meeting's members | that member (shape checked by the rules) |
| `studentCodes`, `studentCodeDevices`, `studyGroupCodes`, `meetingCodes` | nobody | these functions |

約開會 (校園 → 約開會) uses the same verified account: a student creates a
meeting or joins one with its 6-character invite code (at most 10 meetings
each), marks the hours they are free, and any member can set the place and
choose the time. The last member to leave deletes the meeting.

Other students see only nickname, grade, class and study time. The rules stop
the public daily total from growing faster than real time since the last
write (plus two minutes), so nobody can post a 24-hour day.

## Tests

```sh
npm test               # unit tests
npm run test:emulator  # the whole flow and firestore.rules, on the Firestore and Auth emulators
```

## Deploying (`ck-app-database`, region `asia-east1`)

Billing is already enabled for the Cloud Run announcement worker.

1. **AWS SES.** The keys live in `firebase/students/.env.ck-app-database` on
   the computer of whoever deploys. The deploy sets them as environment
   variables, which is free; Secret Manager bills for every stored version.

   ```sh
   AWS_ACCESS_KEY_ID=
   AWS_SECRET_ACCESS_KEY=
   # a verified SES sender
   SENDER_EMAIL=
   # that SES identity's region
   AWS_REGION=
   ```

   Never commit this file: the repository is public. `.gitignore` covers it,
   and `firebase.json` keeps it out of the uploaded source. Anyone who can view
   the functions in the Google Cloud console can read the values. A deploy asks
   for any that is missing.

   The SES account must be out of the sandbox, otherwise it only delivers to
   verified addresses.
2. **Deploy** from `firebase/`:

   ```sh
   npm --prefix students ci
   firebase deploy --only functions:students,firestore --project ck-app-database
   ```

   This deploys all of `firestore.rules` and `firestore.indexes.json`,
   including the announcement rules already live. The ranking index
   (`studyProfiles`: `day`, `daySeconds` desc) takes a few minutes to build;
   until then 全校今日排行 shows an error.
3. **Check** with one real student account: request a code, confirm it
   arrives in the school Gmail and not in spam, verify, start a timer, and
   watch the status from a second verified phone in a shared group.

### Moving from Secret Manager (once)

1. From `firebase/`, copy the current values into the file (nothing is printed
   or deleted):

   ```sh
   npm --prefix students ci
   npm --prefix students run secrets:export
   ```
2. Deploy as above, and check that a verification code arrives.
3. Only then delete the secrets. This cannot be undone:

   ```sh
   gcloud secrets list --project ck-app-database
   gcloud secrets delete NAME --project ck-app-database   # for each one
   ```

## Known limits

- The callables accept any anonymous account, and anonymous accounts are
  free to create. The limits above stop anyone from flooding one inbox. They
  do not stop someone with many accounts from sending one code to each of many
  學號. Turning on App Check (`enforceAppCheck: true` once the app sends
  tokens) closes that.
- Study time is reported by the app. The rules bound it to real time, but
  someone could still leave a timer running without studying, as in YPT.
