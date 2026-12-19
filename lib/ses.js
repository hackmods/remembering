/* Amazon SES for lib/mail.js. No AWS SDK: SES v2 SendEmail over HTTPS,
   signed with Signature Version 4 by hand. A send is never retried (SES may already have taken a message that timed
   out). The configuration set must never have open or click events: SendEmail can't switch them off per message.
   Env (only EMAIL_PROVIDER=ses switches; the keys alone change nothing):
     EMAIL_PROVIDER=ses, SES_REGION, SES_ACCESS_KEY_ID, SES_SECRET_ACCESS_KEY, SES_CONFIGURATION_SET (optional),
     MAIL_FROM (required with ses) */

'use strict';

const crypto = require('node:crypto');

const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const hmac = (key, s) => crypto.createHmac('sha256', key).update(s).digest();

// AWS Signature Version 4 for one request. Hands back the headers to send (host and x-amz-date included).
// req: { method, host, path, query (already canonical, default ''), headers, body }; creds: { accessKeyId,
// secretAccessKey, sessionToken }; at: a Date.
function signV4(req, creds, region, service, at) {
  const amzDate = at.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const headers = Object.assign({}, req.headers, { host: req.host, 'x-amz-date': amzDate });
  if (creds.sessionToken) headers['x-amz-security-token'] = creds.sessionToken;
  const names = Object.keys(headers).map(k => k.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')]));
  const signed = names.join(';');
  const canonical = [req.method, req.path, req.query || '', names.map(n => n + ':' + lower[n] + '\n').join(''), signed, sha256(req.body || '')].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac('AWS4' + creds.secretAccessKey, day), region), service), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  headers.Authorization = `AWS4-HMAC-SHA256 Credential=${creds.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`;
  return headers;
}

// SES message tags take letters, digits, _ and - only, up to 256 characters.
const tagValue = v => String(v == null ? '' : v).replace(/[^\w-]/g, '_').slice(0, 256);

// What SES needs from the env, or null when it isn't all there.
function sesConfig(env) {
  const c = {
    region: String(env.SES_REGION || '').trim(),
    accessKeyId: String(env.SES_ACCESS_KEY_ID || '').trim(),
    secretAccessKey: String(env.SES_SECRET_ACCESS_KEY || '').trim(),
    configurationSet: String(env.SES_CONFIGURATION_SET || '').trim(),
    domain: String(env.SES_DOMAIN || '').trim()
  };
  return /^[a-z]{2}(-[a-z]+)+-\d$/.test(c.region) && c.accessKeyId && c.secretAccessKey ? c : null;
}

// One email through SES v2 SendEmail. msg: the message lib/mail.js takes; tags: up to 3 strings.
// Hands back { ok: true, id } or { ok: false, reason, status }.
async function sendEmail(c, fetchImpl, from, msg, tags) {
  const headers = Object.entries(msg.headers || {}).map(([Name, Value]) => ({ Name, Value: String(Value) }));
  const body = JSON.stringify({
    FromEmailAddress: from,
    Destination: { ToAddresses: [msg.to] },
    ReplyToAddresses: msg.replyTo ? [msg.replyTo] : undefined,
    ConfigurationSetName: c.configurationSet || undefined,
    EmailTags: tags.map((t, i) => ({ Name: 'je_tag' + (i + 1), Value: tagValue(t) })),
    Content: { Simple: {
      Subject: { Data: msg.subject, Charset: 'UTF-8' },
      Body: Object.assign({ Text: { Data: msg.text, Charset: 'UTF-8' } }, msg.html ? { Html: { Data: msg.html, Charset: 'UTF-8' } } : {}),
      Headers: headers.length ? headers : undefined
    } }
  });
  const host = `email.${c.region}.amazonaws.com`, path = '/v2/email/outbound-emails';
  const signed = signV4({ method: 'POST', host, path, headers: { 'content-type': 'application/json' }, body }, c, c.region, 'ses', new Date());
  delete signed.host;   // fetch sets Host itself
  try {
    const res = await fetchImpl(`https://${host}${path}`, { method: 'POST', headers: signed, body, signal: AbortSignal.timeout(15000) });
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      // AWS's error names the problem (identity not verified, sandbox, throttled); it can also repeat the address,
      // so only its type goes in the log.
      let type = '';
      try { type = JSON.parse(text).__type || JSON.parse(text).message || ''; } catch (e) { type = res.headers.get('x-amzn-errortype') || ''; }
      console.error('[mail] SES said', res.status, String(type).slice(0, 120));
      return { ok: false, reason: 'rejected', status: res.status };
    }
    let id = '';
    try { id = JSON.parse(text).MessageId || ''; } catch (e) { /* taken, but no id */ }
    return { ok: true, id };
  } catch (e) {
    console.error('[mail] SES unreachable:', e.message, '(the message may still have gone; not retried)');
    return { ok: false, reason: 'unreachable' };
  }
}

module.exports = { signV4, tagValue, sesConfig, sendEmail };
