'use strict';

// Sign-in codes leave by Amazon SES. The Lambda Node.js runtime provides the
// SES client; the code is never written to a log line.

let client;
const SENDER = /^[^\s@<>]+@[^\s@<>]+$/;

// Whether this runtime has a sender at all. Without one, sign-in is refused
// for everyone, the same way, before any email is looked at.
const ready = () => SENDER.test(process.env.UNTL_SITE_FROM || '');

// A display name for the From header: plain ASCII as a quoted string, other
// text as an RFC 2047 encoded word. The sending address never changes.
function display(name, from) {
  if (typeof name !== 'string' || !name) return from;
  const quoted = /^[\x20-\x7e]+$/.test(name) ? `"${name.replace(/["\\]/g, '')}"`
    : `=?UTF-8?B?${Buffer.from(name, 'utf8').toString('base64')}?=`;
  return `${quoted} <${from}>`;
}

async function sendCode({ host, email, code, brand }) {
  const from = process.env.UNTL_SITE_FROM || '';
  if (!SENDER.test(from)) throw Error('No sender address is configured.');
  const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
  client ||= new SESv2Client({ region: process.env.AWS_REGION || 'us-east-1', maxAttempts: 2 });
  // A branded workspace names itself in the subject and sender; the link
  // host stays in the body so people can tell where the code is for.
  const label = typeof brand === 'string' && brand ? brand : host;
  const text = `Your sign-in code for ${label} (${host}) is ${code}.\n\n` +
    'It works for 10 minutes. If you did not ask for it, you can ignore this email.\n';
  await client.send(new SendEmailCommand({
    FromEmailAddress: display(brand, from),
    Destination: { ToAddresses: [email] },
    Content: { Simple: {
      Subject: { Data: `${code} is your sign-in code for ${label}`, Charset: 'UTF-8' },
      Body: { Text: { Data: text, Charset: 'UTF-8' } },
    } },
  }));
}

async function sendNotice({ to, subject, text }) {
  const from = process.env.UNTL_SITE_FROM || '';
  if (!SENDER.test(from)) throw Error('No sender address is configured.');
  const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
  client ||= new SESv2Client({ region: process.env.AWS_REGION || 'us-east-1', maxAttempts: 2 });
  await client.send(new SendEmailCommand({
    FromEmailAddress: from,
    Destination: { ToAddresses: [to] },
    Content: { Simple: {
      Subject: { Data: subject, Charset: 'UTF-8' },
      Body: { Text: { Data: text, Charset: 'UTF-8' } },
    } },
  }));
}

module.exports = { sendCode, sendNotice, ready, display };
