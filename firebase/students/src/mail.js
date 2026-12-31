// The verification email, sent through AWS SES with the keys in
// .env.ck-app-database (see credentials.js).
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2'

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
}

/** Whose name each email comes under, by `purpose` (cleanPurpose in validate.js). */
const SENDERS = { study: 'CK APP 建中卷王', notes: 'CK APP 筆記' }

/** The message for `code`, addressed to `name`, for where the student is verifying. */
export function verificationMessage({ name, code, minutes, purpose }) {
  const message = purpose === 'notes' ? notesMessage : studyMessage
  return { from: SENDERS[purpose] ?? SENDERS.study, ...message({ name, code, minutes }) }
}

function studyMessage({ name, code, minutes }) {
  const subject = `建中卷王驗證碼：${code}`
  const text = [
    `${name} 同學你好：`,
    '',
    `你的 CK APP「建中卷王」驗證碼是 ${code}，${minutes} 分鐘內有效。`,
    '',
    '如果不是你本人申請，請忽略這封信，別把驗證碼告訴任何人。',
    '',
    'CK APP',
  ].join('\n')
  const html = `<!DOCTYPE html><html lang="zh-Hant"><body style="font-family:-apple-system,'PingFang TC','Noto Sans TC',sans-serif;color:#1c1c1e;line-height:1.6">
<p>${escapeHtml(name)} 同學你好：</p>
<p>你的 CK APP「建中卷王」驗證碼是</p>
<p style="font-size:32px;font-weight:700;letter-spacing:8px;color:#03328D;margin:8px 0">${escapeHtml(code)}</p>
<p>${minutes} 分鐘內有效。</p>
<p style="color:#6e6e73">如果不是你本人申請，請忽略這封信，別把驗證碼告訴任何人。</p>
<p>CK APP</p>
</body></html>`
  return { subject, text, html }
}

/** 筆記's: a note card, the code marked as with a highlighter. Tables and inline styles, which mail apps keep. */
function notesMessage({ name, code, minutes }) {
  const subject = `CK APP 筆記驗證碼：${code}`
  const text = [
    `${name} 同學你好：`,
    '',
    `你的 CK APP「筆記」驗證碼是 ${code}，${minutes} 分鐘內有效。`,
    '',
    '驗證後就能寫筆記、分享給同學，也能看同學公開的筆記。',
    '只要驗證一次，建中卷王和約開會也能直接使用。',
    '',
    '如果不是你本人申請，請忽略這封信，別把驗證碼告訴任何人。',
    '',
    'CK APP',
  ].join('\n')
  const html = `<!DOCTYPE html><html lang="zh-Hant"><body style="margin:0;padding:0;background-color:#F4F1E8;font-family:-apple-system,'PingFang TC','Noto Sans TC',sans-serif;color:#1c1c1e;line-height:1.6">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#F4F1E8"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background-color:#FFFDF5;border:1px solid #E3DCC8;border-radius:12px"><tr><td style="padding:24px 24px 24px 20px;border-left:4px solid #E5484D;border-radius:12px">
<p style="margin:0 0 16px;font-size:20px;font-weight:700">CK APP 筆記</p>
<p style="margin:0">${escapeHtml(name)} 同學你好：</p>
<p style="margin:0">你的驗證碼是</p>
<p style="margin:12px 0"><span style="background-color:#FFE66D;color:#1c1c1e;padding:4px 4px 4px 12px;font-size:32px;font-weight:700;letter-spacing:8px">${escapeHtml(code)}</span></p>
<p style="margin:0 0 16px">${minutes} 分鐘內有效。</p>
<p style="margin:0;padding-top:16px;border-top:1px solid #C9D8EA">驗證後就能寫筆記、分享給同學，也能看同學公開的筆記。只要驗證一次，建中卷王和約開會也能直接使用。</p>
<p style="margin:16px 0 0;font-size:14px;color:#6e6e73">如果不是你本人申請，請忽略這封信，別把驗證碼告訴任何人。</p>
</td></tr></table>
</td></tr></table>
</body></html>`
  return { subject, text, html }
}

let client = null

function ses() {
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY
  client ??= new SESv2Client({
    region: process.env.AWS_REGION || 'us-east-1',
    // A retried request whose answer was lost would send a second code.
    maxAttempts: 1,
    ...(accessKeyId && secretAccessKey ? { credentials: { accessKeyId, secretAccessKey } } : {}),
  })
  return client
}

export async function sendVerificationEmail({ to, name, code, minutes, purpose }) {
  const sender = (process.env.SENDER_EMAIL || '').trim()
  if (!sender) throw new Error('Missing SENDER_EMAIL')
  const message = verificationMessage({ name, code, minutes, purpose })
  await ses().send(new SendEmailCommand({
    FromEmailAddress: `"${message.from}" <${sender}>`,
    Destination: { ToAddresses: [to] },
    Content: {
      Simple: {
        Subject: { Data: message.subject, Charset: 'UTF-8' },
        Body: {
          Text: { Data: message.text, Charset: 'UTF-8' },
          Html: { Data: message.html, Charset: 'UTF-8' },
        },
      },
    },
  }))
}
