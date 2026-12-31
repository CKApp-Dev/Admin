// The verification email, sent through AWS SES with the keys in
// .env.ck-app-database (see credentials.js).
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2'

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
}

// Light, then dark. The digits are the logo's letters: navy over a flat gold
// shadow, on the blue of 紅樓's windows. Everything around them stays quiet.
const LIGHT = { page: '#FFFFFF', text: '#1D1D1F', soft: '#6E6E73', tile: '#EAF6FB', code: '#1D2087', shadow: '#D0BC88', line: '#D2D2D7' }
const DARK = { page: '#1C1C1E', text: '#F5F5F7', soft: '#A1A1A6', tile: '#262A44', code: '#E4E8FF', shadow: '#8A7742', line: '#3A3A3C' }

/** The app icon: public/email-logo.png of this repository, which the admin website serves. */
const LOGO_URL = 'https://ckapp.cksc.tw/email-logo.png'

/**
 * The message for `code`, addressed to `name`. One for every feature: they
 * share the student's account. The code is one run of text, so a phone can
 * offer to fill it in and a long press copies all of it. Tables and inline
 * styles, which mail apps keep; those that read <style> get the dark colours,
 * and Gmail makes its own.
 */
export function verificationMessage({ name, code, minutes }) {
  const subject = `CK APP 建中學生驗證碼：${code}`
  const greeting = `${name} 同學你好：`
  const what = `在 CK APP 輸入驗證碼，${minutes} 分鐘內有效。`
  const about = ['驗證一次，筆記、建中卷王和', '約開會都能使用。']
  const ignore = ['別把驗證碼告訴任何人。', '不是你申請的話，忽略這封信就好。']
  const text = ['建中學生驗證', '', greeting, what, '', code, '', about.join(''), '', ...ignore, '', 'CK APP'].join('\n')
  const html = `<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<style>
:root{color-scheme:light dark}
@media (prefers-color-scheme:dark){
.page{background-color:${DARK.page}!important}
.text{color:${DARK.text}!important}
.soft{color:${DARK.soft}!important}
.tile{background-color:${DARK.tile}!important}
.code{color:${DARK.code}!important;text-shadow:3px 3px 0 ${DARK.shadow}!important}
.line{border-color:${DARK.line}!important}
}
</style></head>
<body class="page" style="margin:0;padding:0;background-color:${LIGHT.page};font-family:-apple-system,BlinkMacSystemFont,'PingFang TC','Noto Sans TC','Microsoft JhengHei',sans-serif;-webkit-text-size-adjust:100%">
<table role="presentation" class="page" width="100%" cellpadding="0" cellspacing="0" style="background-color:${LIGHT.page}"><tr><td align="center" style="padding:40px 24px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:420px">
<tr><td><img class="line soft" src="${LOGO_URL}" width="76" height="76" alt="CK APP" style="display:block;width:76px;height:76px;border:1px solid ${LIGHT.line};border-radius:18px;font-size:15px;line-height:76px;text-align:center;color:${LIGHT.soft}"></td></tr>
<tr><td class="text" style="padding-top:24px;font-size:28px;line-height:1.3;font-weight:700;color:${LIGHT.text}">建中學生驗證</td></tr>
<tr><td class="text" style="padding-top:8px;font-size:17px;line-height:1.6;color:${LIGHT.text}">${escapeHtml(greeting)}<br>${what}</td></tr>
<tr><td style="padding-top:24px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td class="tile" align="center" style="padding:24px 0 24px 8px;background-color:${LIGHT.tile};border-radius:20px"><span class="code" style="font-size:48px;line-height:1.2;font-weight:800;letter-spacing:8px;color:${LIGHT.code};text-shadow:3px 3px 0 ${LIGHT.shadow}">${escapeHtml(code)}</span></td></tr></table></td></tr>
<tr><td class="text" style="padding-top:24px;font-size:17px;line-height:1.6;color:${LIGHT.text}">${about.map((part) => `<span style="white-space:nowrap">${part}</span>`).join('<wbr>')}</td></tr>
<tr><td class="soft" style="padding-top:16px;font-size:14px;line-height:1.6;color:${LIGHT.soft}">${ignore.join('<br>')}</td></tr>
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
