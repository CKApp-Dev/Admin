// The verification email, sent through AWS SES with the keys in
// .env.ck-app-database (see credentials.js).
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2'

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
}

/** Whose name each email comes under, by `purpose` (cleanPurpose in validate.js). */
const SENDERS = { study: 'CK APP 建中卷王', notes: 'CK APP 筆記' }

// The CK APP logo's colours: its letters, their shadow, 紅樓's brick and its windows.
const NAVY = '#1D2087'
const GOLD = '#D0BC88'
const BRICK = '#CF7968'
const WINDOW = '#E3F4FB'

/** public/email-logo.png of this repository, which the admin website serves. */
const LOGO_URL = 'https://ckapp.cksc.tw/email-logo.png'

const IGNORE = '如果不是你本人申請，請忽略這封信，別把驗證碼告訴任何人。'

/** The message for `code`, addressed to `name`, for where the student is verifying. */
export function verificationMessage({ name, code, minutes, purpose }) {
  const message = purpose === 'notes' ? notesMessage : studyMessage
  return { from: SENDERS[purpose] ?? SENDERS.study, ...message({ name, code, minutes }) }
}

function plainText({ name, code, minutes, feature, about }) {
  return [
    `${name} 同學你好：`,
    '',
    `你的 CK APP「${feature}」驗證碼是 ${code}，${minutes} 分鐘內有效。`,
    '',
    ...about,
    '',
    IGNORE,
    '',
    'CK APP',
  ].join('\n')
}

/**
 * What both emails share: a white card under a brick line, with the logo, the
 * greeting, `panel` (a table row's worth of HTML with the code) and what
 * verifying is for. Tables and inline styles, which mail apps keep. The logo
 * has its own white background, so it also reads on a dark one.
 */
function page({ name, about, panel }) {
  return `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="margin:0;padding:0;background-color:${WINDOW};font-family:-apple-system,'PingFang TC','Noto Sans TC',sans-serif;color:#1c1c1e;line-height:1.6">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:${WINDOW}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background-color:#FFFFFF;border-top:8px solid ${BRICK}">
<tr><td align="center" style="padding:24px 24px 8px"><img src="${LOGO_URL}" width="160" alt="CK APP" style="display:block;width:160px;height:auto;border:0;color:${NAVY};font-size:24px;font-weight:700"></td></tr>
<tr><td style="padding:16px 24px">${escapeHtml(name)} 同學你好：</td></tr>
<tr><td style="padding:0 24px">${panel}</td></tr>
<tr><td style="padding:24px 24px 0">${about.join('<br>')}</td></tr>
<tr><td style="padding:16px 24px 24px;font-size:14px;color:#6e6e73">${IGNORE}</td></tr>
</table>
</td></tr></table>
</body></html>`
}

/** 建中卷王's: the code on navy over a gold edge, as the logo's letters are. */
function studyMessage({ name, code, minutes }) {
  const about = ['驗證後就能計時讀書、和同學組群組，也能看全校今日排行。', '只要驗證一次，筆記和約開會也能直接使用。']
  const panel = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:${NAVY};border-bottom:8px solid ${GOLD}"><tr><td align="center" style="padding:20px 12px;color:#FFFFFF">
<p style="margin:0;font-size:18px;font-weight:700">建中卷王 驗證碼</p>
<p style="margin:8px 0;padding-left:8px;font-size:36px;line-height:1.3;font-weight:700;letter-spacing:8px">${escapeHtml(code)}</p>
<p style="margin:0;font-size:14px">${minutes} 分鐘內有效</p>
</td></tr></table>`
  return {
    subject: `建中卷王驗證碼：${code}`,
    text: plainText({ name, code, minutes, feature: '建中卷王', about }),
    html: page({ name, about, panel }),
  }
}

/** 筆記's: a sheet of note paper with a brick margin line, the code marked as with a highlighter. */
function notesMessage({ name, code, minutes }) {
  const about = ['驗證後就能寫筆記、分享給同學，也能看同學公開的筆記。', '只要驗證一次，建中卷王和約開會也能直接使用。']
  const line = 'padding:10px 16px;border-bottom:1px solid #C9DDE8'
  const margin = `<td width="24" style="border-right:2px solid ${BRICK};border-bottom:1px solid #C9DDE8;font-size:0">&nbsp;</td>`
  const panel = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#FFFDF5;border:1px solid #C9DDE8;border-bottom:0">
<tr>${margin}<td style="${line};font-size:18px;font-weight:700;color:${NAVY}">筆記 驗證碼</td></tr>
<tr>${margin}<td style="${line}"><span style="background-color:#FFE66D;color:${NAVY};padding:2px 2px 2px 10px;font-size:36px;line-height:1.3;font-weight:700;letter-spacing:8px">${escapeHtml(code)}</span></td></tr>
<tr>${margin}<td style="${line};font-size:14px">${minutes} 分鐘內有效</td></tr>
</table>`
  return {
    subject: `CK APP 筆記驗證碼：${code}`,
    text: plainText({ name, code, minutes, feature: '筆記', about }),
    html: page({ name, about, panel }),
  }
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
