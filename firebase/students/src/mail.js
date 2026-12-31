// The verification email, sent through AWS SES with the keys in
// .env.ck-app-database (see credentials.js).
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2'

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
}

// The CK APP logo's colours: its letters, their shadow, 紅樓's brick and its windows.
const NAVY = '#1D2087'
const GOLD = '#D0BC88'
const BRICK = '#CF7968'
const WINDOW = '#E3F4FB'

/** public/email-logo.png of this repository, which the admin website serves. */
const LOGO_URL = 'https://ckapp.cksc.tw/email-logo.png'

const ABOUT = '只要驗證一次，就能使用筆記、建中卷王和約開會。'
const IGNORE = '如果不是你本人申請，請忽略這封信，別把驗證碼告訴任何人。'

/**
 * The message for `code`, addressed to `name`. One for every feature: they
 * share the student's account. Tables and inline styles, which mail apps
 * keep; the logo has its own white background, so it also reads on a dark one.
 */
export function verificationMessage({ name, code, minutes }) {
  const subject = `CK APP 建中學生驗證碼：${code}`
  const text = [
    `${name} 同學你好：`,
    '',
    `你的 CK APP 建中學生驗證碼是 ${code}，${minutes} 分鐘內有效。`,
    '',
    ABOUT,
    '',
    IGNORE,
    '',
    'CK APP',
  ].join('\n')
  const html = `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="margin:0;padding:0;background-color:${WINDOW};font-family:-apple-system,'PingFang TC','Noto Sans TC',sans-serif;color:#1c1c1e;line-height:1.6">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:${WINDOW}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background-color:#FFFFFF;border-top:8px solid ${BRICK}">
<tr><td align="center" style="padding:24px 24px 8px"><img src="${LOGO_URL}" width="160" alt="CK APP" style="display:block;width:160px;height:auto;border:0;color:${NAVY};font-size:24px;font-weight:700"></td></tr>
<tr><td style="padding:16px 24px">${escapeHtml(name)} 同學你好：</td></tr>
<tr><td style="padding:0 24px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:${NAVY};border-bottom:8px solid ${GOLD}"><tr><td align="center" style="padding:20px 12px;color:#FFFFFF">
<p style="margin:0;font-size:18px;font-weight:700">建中學生驗證</p>
<p style="margin:8px 0;padding-left:8px;font-size:36px;line-height:1.3;font-weight:700;letter-spacing:8px">${escapeHtml(code)}</p>
<p style="margin:0;font-size:14px">${minutes} 分鐘內有效</p>
</td></tr></table></td></tr>
<tr><td style="padding:24px 24px 0">${ABOUT}</td></tr>
<tr><td style="padding:16px 24px 24px;font-size:14px;color:#6e6e73">${IGNORE}</td></tr>
</table>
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

export async function sendVerificationEmail({ to, name, code, minutes }) {
  const sender = (process.env.SENDER_EMAIL || '').trim()
  if (!sender) throw new Error('Missing SENDER_EMAIL')
  const message = verificationMessage({ name, code, minutes })
  await ses().send(new SendEmailCommand({
    FromEmailAddress: `"CK APP 建中學生驗證" <${sender}>`,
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
