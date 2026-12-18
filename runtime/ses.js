'use strict';

// Sign-in codes leave by Amazon SES. The Lambda Node.js runtime provides the
// SES client; the code is never written to a log line.

let client;
const SENDER = /^[^\s@<>]+@[^\s@<>]+$/;

// Whether this runtime has a sender at all. Without one, sign-in is refused
// for everyone, the same way, before any email is looked at.
const ready = () => SENDER.test(process.env.UNTL_SITE_FROM || '');

async function sendCode({ host, email, code }) {
  const from = process.env.UNTL_SITE_FROM || '';
  if (!SENDER.test(from)) throw Error('No sender address is configured.');
  const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
  client ||= new SESv2Client({ region: process.env.AWS_REGION || 'us-east-1', maxAttempts: 2 });
  const text = `Your sign-in code for ${host} is ${code}.\n\n` +
    'It works for 10 minutes. If you did not ask for it, you can ignore this email.\n';
  await client.send(new SendEmailCommand({
    FromEmailAddress: from,
    Destination: { ToAddresses: [email] },
    Content: { Simple: {
      Subject: { Data: `${code} is your sign-in code for ${host}`, Charset: 'UTF-8' },
      Body: { Text: { Data: text, Charset: 'UTF-8' } },
    } },
  }));
}

module.exports = { sendCode, ready };
