/* ==========================================================================
   Every email the site sends, in plain words, with a plain-text twin.
   ========================================================================== */

'use strict';

const { esc } = require('./html');

module.exports = function createEmails({ mail, siteUrl, settings }) {
  const site = () => siteUrl();
  const siteName = () => settings.get('site_name');
  const first = () => settings.words().first;

  function layout(title, bodyHtml, footer) {
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title></head>
<body style="margin:0;background:#f4ede0;font-family:Georgia,'Times New Roman',serif;color:#2b2420">
<div style="max-width:560px;margin:0 auto;padding:28px 20px">
<div style="background:#2a1416;color:#f6e7c8;padding:18px 22px;border-radius:12px 12px 0 0;font-size:20px;letter-spacing:.02em">${esc(siteName())}</div>
<div style="background:#fffdf7;padding:22px;border-radius:0 0 12px 12px;font-size:17px;line-height:1.55">${bodyHtml}</div>
<p style="font-family:Arial,sans-serif;font-size:13px;color:#6b5f55;line-height:1.5;margin:16px 4px">${footer || `You got this because of something on ${esc(siteName())}.`}</p>
</div></body></html>`;
  }

  const button = (href, label) => `<p style="margin:22px 0"><a href="${esc(href)}" style="background:#9e2f25;color:#fffdf7;text-decoration:none;padding:12px 20px;border-radius:999px;font-family:Arial,sans-serif;font-weight:bold;display:inline-block">${esc(label)}</a></p>`;

  function signIn(email, link, code) {
    return mail.sendMail({
      to: email,
      subject: `Your sign-in code: ${code}`,
      text: `Your sign-in code for ${siteName()} is ${code}.\n\nOr open this link to sign in:\n${link}\n\nIt works for 20 minutes. If you didn't ask for it, ignore this email.`,
      html: layout('Sign in', `<p>Your sign-in code is</p><p style="font-size:34px;letter-spacing:.2em;font-family:Arial,sans-serif;font-weight:bold;margin:8px 0">${esc(code)}</p>
<p>Or tap the button to sign in on this device.</p>${button(link, 'Sign in')}<p style="font-size:14px;color:#6b5f55">It works for 20 minutes. If you didn't ask for it, ignore this email.</p>`)
    }, { essential: true });
  }

  function invite(email, by, name) {
    const link = `${site()}/admin/login?email=${encodeURIComponent(email)}`;
    return mail.sendMail({
      to: email,
      subject: `Help look after ${siteName()}`,
      text: `${name ? name + ', ' : ''}${by} has asked you to help look after ${siteName()}: reading the memories people send, putting them up, and keeping the wall kind.\n\nSign in with this email address here (no password; we email you a code):\n${link}`,
      html: layout('You\'re invited', `<p>${name ? esc(name) + ', ' : ''}<strong>${esc(by)}</strong> has asked you to help look after ${esc(siteName())}: reading the memories people send, putting them up, and keeping the wall kind.</p>
<p>There's no password. Sign in with this email address and we'll send you a code.</p>${button(link, 'Open the moderator page')}`)
    }, { essential: true });
  }

  function receipt(entry, manageUrl) {
    if (!entry.email) return Promise.resolve({ ok: false, reason: 'no_email' });
    return mail.sendMail({
      to: entry.email,
      subject: `Thank you for your memory of ${first()}`,
      text: `Thank you, ${entry.name}. We've got your memory, and a moderator will put it up soon.\n\nYour private link (keep it; anyone with it can change your memory):\n${manageUrl}\n\nWith it you can add more photos or a voice memo, fix a typo, change who can see it, or take it down.`,
      html: layout('Thank you', `<p>Thank you, ${esc(entry.name)}.</p><p>We've got your memory, and a moderator will put it up soon.</p>
<p>This is your private link. With it you can add more photos or a voice memo, fix a typo, change who can see it, or take it down. Keep it to yourself: anyone with it can change your memory.</p>${button(manageUrl, 'My memory')}`)
    });
  }

  function approved(entry, entryUrl) {
    if (!entry.email) return Promise.resolve({ ok: false, reason: 'no_email' });
    const where = entry.visibility === 'family' ? 'in the family room' : 'on the wall';
    return mail.sendMail({
      to: entry.email,
      subject: `Your memory of ${first()} is up`,
      text: `${entry.name}, your memory is now ${where}:\n${entryUrl}\n\nTo add photos, a voice memo or a correction, use the private link in the first email we sent you (or ask for a fresh one at ${site()}/my).`,
      html: layout('It\'s up', `<p>${esc(entry.name)}, your memory is now ${where}.</p>${button(entryUrl, 'See it')}<p style="font-size:15px">To add photos, a voice memo or a correction, use the private link in the first email we sent you, or <a href="${esc(site() + '/my')}">ask for a fresh one</a>.</p>`)
    });
  }

  function lostLinks(email, items) {
    const lines = items.map(i => `${settings.prompt(i.prompt).label} (${new Date(i.created_at).toDateString()}):\n${i.url}`);
    return mail.sendMail({
      to: email,
      subject: `Your links to your memories of ${first()}`,
      text: `Here are fresh private links to what you shared (the old ones no longer work):\n\n${lines.join('\n\n')}`,
      html: layout('Your links', `<p>Here are fresh private links to what you shared. The old ones no longer work.</p><ul>${items.map(i =>
        `<li style="margin:10px 0"><a href="${esc(i.url)}">${esc(settings.prompt(i.prompt).label)}</a> <span style="color:#6b5f55">(${esc(new Date(i.created_at).toDateString())})</span></li>`).join('')}</ul>`)
    });
  }

  function newMemories(to, entries) {
    const n = entries.length;
    const link = `${site()}/admin`;
    const lines = entries.slice(0, 15).map(e => `- ${e.name}: ${String(e.body || '(photos/voice only)').replace(/\s+/g, ' ').slice(0, 120)}`);
    return mail.sendMail({
      to,
      subject: n === 1 ? `A new memory of ${first()} from ${entries[0].name}` : `${n} new memories of ${first()} are waiting`,
      text: `${lines.join('\n')}${n > 15 ? `\n…and ${n - 15} more` : ''}\n\nRead and put them up:\n${link}\n\n(Change how often you hear about these on your admin page.)`,
      html: layout('New memories', `<p>${n === 1 ? 'A new memory is waiting.' : `${n} new memories are waiting.`}</p><ul>${entries.slice(0, 15).map(e =>
        `<li style="margin:8px 0"><strong>${esc(e.name)}</strong>: ${esc(String(e.body || '(photos or voice only)').replace(/\s+/g, ' ').slice(0, 140))}</li>`).join('')}</ul>
${n > 15 ? `<p>…and ${n - 15} more.</p>` : ''}${button(link, 'Open the queue')}`, 'You get these because you help look after the memorial. Change how often on your admin page.')
    });
  }

  function ownerAlert(to, subject, text) {
    return mail.sendMail({ to, subject: '[memorial] ' + subject, text, html: layout(subject, `<p>${esc(text).replace(/\n/g, '<br>')}</p>${button(site() + '/admin/health', 'Open the health page')}`) }, { essential: true });
  }

  function bookReady(entry, message, link) {
    return mail.sendMail({
      to: entry.email,
      subject: (settings.get('book_title') ? settings.get('book_title') + ': ' : '') + 'the book is ready',
      text: `${entry.name},\n\n${message}\n\n${link || ''}\n\nYou asked us to tell you when the book was ready. This is the only email like it we'll send.`,
      html: layout('The book is ready', `<p>${esc(entry.name)},</p><p>${esc(message).replace(/\n/g, '<br>')}</p>${link ? button(link, 'See it') : ''}`,
        'You asked us to tell you when the book was ready. This is the only email like it we\'ll send.')
    });
  }

  return { signIn, invite, receipt, approved, lostLinks, newMemories, ownerAlert, bookReady };
};
