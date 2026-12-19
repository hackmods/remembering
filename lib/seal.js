/* ==========================================================================
   Signed values (HMAC) and sealed values (AES-256-GCM), keyed from the
   server secret: sign/verify is for
   short-lived values like the form timestamp and the family-room cookie.
   ========================================================================== */

'use strict';

const crypto = require('crypto');

module.exports = function createSeal(secret, purpose) {
  const key = crypto.createHmac('sha256', String(secret)).update('seal\n' + purpose).digest();
  const macKey = crypto.createHmac('sha256', String(secret)).update('sign\n' + purpose).digest();

  function seal(text) {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
    return 'v1.' + Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
  }

  function open(sealed) {
    try {
      const s = String(sealed || '');
      if (!s.startsWith('v1.')) return null;
      const b = Buffer.from(s.slice(3), 'base64url');
      const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
      d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
    } catch (e) { return null; }
  }

  const mac = v => crypto.createHmac('sha256', macKey).update(String(v)).digest('base64url').slice(0, 32);

  // "value.sig". value must not contain '.' at its end-sig boundary issue: we split on the last '.'.
  function sign(value) { return String(value) + '.' + mac(value); }
  function verify(signed) {
    const s = String(signed || '');
    const i = s.lastIndexOf('.');
    if (i < 1) return null;
    const value = s.slice(0, i), sig = s.slice(i + 1);
    const good = Buffer.from(mac(value)), got = Buffer.from(sig);
    if (good.length !== got.length || !crypto.timingSafeEqual(good, got)) return null;
    return value;
  }

  return { seal, open, sign, verify };
};
