/* ==========================================================================
   Sending email over HTTPS, through Mailgun (the default) or Amazon SES. No
   SMTP: many hosts block it. Open and click tracking is always off.

   Not configured and not production: the message goes to the console, to
   DATA_DIR/dev-outbox.log, and its HTML to DATA_DIR/dev-outbox/, so sign-in
   works on a laptop. Tests pass their own outbox.

   The site keeps to a small allowance (MAIL_HOURLY_MAX, MAIL_DAILY_MAX), so a
   burst can't hurt a shared account or a new sender's reputation. Sign-in mail may
   use all of it; everything else stops at 80%, so moderators can't be locked out.

   Amazon SES (lib/ses.js) is the other way out: only EMAIL_PROVIDER=ses selects it. With ses chosen and a setting
   missing nothing is sent (reason not_configured); it never falls back to Mailgun. The allowance below applies to both.

   Env: MAILGUN_API_KEY, MAILGUN_DOMAIN, MAILGUN_API_REGION, MAILGUN_API_BASE,
        EMAIL_PROVIDER, SES_REGION, SES_ACCESS_KEY_ID, SES_SECRET_ACCESS_KEY, SES_CONFIGURATION_SET,
        MAIL_FROM, MAIL_HOURLY_MAX (default 40), MAIL_DAILY_MAX (default 200)
   ========================================================================== */

'use strict';

const fs = require('fs');
const path = require('path');
const { sesConfig, sendEmail } = require('./ses');

function apiBase(env) {
  if (env.MAILGUN_API_BASE) return env.MAILGUN_API_BASE.replace(/\/$/, '');
  return String(env.MAILGUN_API_REGION || '').toLowerCase() === 'eu' ? 'https://api.eu.mailgun.net' : 'https://api.mailgun.net';
}

module.exports = function createMail(opts) {
  const env = opts.env || process.env;
  const key = (env.MAILGUN_API_KEY || '').trim();
  const domain = (env.MAILGUN_DOMAIN || '').trim();
  // MAIL_FROM, or the site's own name (as it is now, since Settings can change it) at the Mailgun domain.
  const plainName = () => String((opts.siteName && opts.siteName()) || 'Memorial site').replace(/[<>"\\,;:@()[\]\r\n]/g, ' ').replace(/\s+/g, ' ').trim() || 'Memorial site';
  const from = () => (env.MAIL_FROM || '').trim() || `${plainName()} <memorial@${domain || 'localhost'}>`;
  const replyTo = (env.CONTACT_EMAIL || '').trim();
  const provider = String(env.EMAIL_PROVIDER || '').trim().toLowerCase() === 'ses' ? 'ses' : 'mailgun';
  const sesConf = provider === 'ses' ? sesConfig(env) : null;
  const configured = provider === 'ses' ? !!(sesConf && (env.MAIL_FROM || '').trim()) : !!(key && domain);
  const fetchImpl = opts.fetch || globalThis.fetch;
  const hourlyMax = Number(env.MAIL_HOURLY_MAX) || 40;
  const dailyMax = Number(env.MAIL_DAILY_MAX) || 200;
  const sent = [];   // send times, for the allowance
  let warnedAt = 0;

  function within(essential) {
    const t = Date.now();
    while (sent.length && t - sent[0] > 24 * 3600000) sent.shift();
    const hour = sent.filter(x => t - x < 3600000).length;
    const share = essential ? 1 : 0.8;
    if (hour >= hourlyMax * share || sent.length >= dailyMax * share) return false;
    sent.push(t);
    return true;
  }

  let n = 0;
  const devOutbox = opts.outbox || (msg => {
    const at = new Date().toISOString();
    let file = '';
    if (opts.dataDir && msg.html) {
      try {
        const dir = path.join(opts.dataDir, 'dev-outbox');
        fs.mkdirSync(dir, { recursive: true });
        file = path.join(dir, at.replace(/[:.]/g, '-') + '-' + (++n) + '-' + String(msg.to).replace(/[^a-z0-9@._-]+/gi, '_').slice(0, 50) + '.html');
        fs.writeFileSync(file, msg.html);
        const all = fs.readdirSync(dir).filter(f => f.endsWith('.html')).sort();
        for (const old of all.slice(0, Math.max(0, all.length - 100))) fs.unlinkSync(path.join(dir, old));
      } catch (e) { file = ''; }
    }
    const block = `\n=== mail to ${msg.to} (${at}) ===\nSubject: ${msg.subject}\n${file ? 'HTML: ' + file + '\n' : ''}\n${msg.text}\n`;
    console.log('[mail] email is not set up, so here is the email instead:' + block);
    if (opts.dataDir) fs.appendFile(path.join(opts.dataDir, 'dev-outbox.log'), block, () => {});
  });

  // msg: { to, subject, text, html, replyTo }. how: { essential }.
  async function sendMail(msg, how) {
    if (!within(!!(how && how.essential))) {
      if (Date.now() - warnedAt > 3600000) { warnedAt = Date.now(); console.error('[mail] this site\'s email allowance is used up for now; holding mail back'); }
      return { ok: false, reason: 'ceiling' };
    }
    if (!configured) {
      if (opts.prod && !opts.outbox) return { ok: false, reason: 'not_configured' };
      devOutbox(msg);
      return { ok: true, dev: true };
    }
    if (provider === 'ses') return sendEmail(sesConf, fetchImpl, from(), Object.assign({}, msg, { replyTo: msg.replyTo || replyTo }), ['memorial']);
    const body = new URLSearchParams();
    body.set('from', from());
    body.set('to', msg.to);
    body.set('subject', msg.subject);
    body.set('text', msg.text);
    if (msg.html) body.set('html', msg.html);
    if (msg.replyTo || replyTo) body.set('h:Reply-To', msg.replyTo || replyTo);
    body.set('o:tracking', 'no');
    body.set('o:tracking-opens', 'no');
    body.set('o:tracking-clicks', 'no');
    body.append('o:tag', 'memorial');
    try {
      const res = await fetchImpl(`${apiBase(env)}/v3/${encodeURIComponent(domain)}/messages`, {
        method: 'POST',
        headers: { Authorization: 'Basic ' + Buffer.from('api:' + key).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(15000)
      });
      if (!res.ok) {
        console.error('[mail] Mailgun said', res.status, (await res.text().catch(() => '')).slice(0, 300));
        return { ok: false, reason: 'rejected', status: res.status };
      }
      return { ok: true };
    } catch (e) {
      console.error('[mail] Mailgun unreachable:', e.message);
      return { ok: false, reason: 'unreachable' };
    }
  }

  return { sendMail, configured, provider, from, canSend: configured || !opts.prod || !!opts.outbox };
};
