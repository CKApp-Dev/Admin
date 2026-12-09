// The verification email, sent through AWS SES with the same Secret Manager
// secrets as the Souvenir and Tickets projects (set them again in
// ck-app-database; secrets are per project).
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2'

export const MAIL_SECRETS = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'SENDER_EMAIL', 'AWS_REGION']

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
}

/** The message for `code`, addressed to `name`. */
export function verificationMessage({ name, code, minutes }) {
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
  if (!sender) throw new Error('Missing SENDER_EMAIL secret')
  const message = verificationMessage({ name, code, minutes })
  await ses().send(new SendEmailCommand({
    FromEmailAddress: `"CK APP 建中卷王" <${sender}>`,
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
