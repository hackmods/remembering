'use strict';
// Amazon SES (lib/ses.js, lib/mail.js): signing against AWS's published vectors, the provider switch, no quiet
// fall back to Mailgun, and the allowance counting both providers. No AWS account needed.
const test = require('node:test');
const assert = require('node:assert');
const { signV4 } = require('../lib/ses');
const createMail = require('../lib/mail');

test('Signature Version 4 matches AWS\'s get-vanilla and post-vanilla test vectors', () => {
  const creds = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };
  const at = new Date('2015-08-30T12:36:00Z');
  assert.match(signV4({ method: 'GET', host: 'example.amazonaws.com', path: '/', headers: {} }, creds, 'us-east-1', 'service', at).Authorization,
    /SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31$/);
  assert.match(signV4({ method: 'POST', host: 'example.amazonaws.com', path: '/', headers: {} }, creds, 'us-east-1', 'service', at).Authorization,
    /Signature=5da7c1a2acd57cee7505fc6676e4e544621c30862966e37dddb68e92efbe5d6b$/);
});

const SES = { EMAIL_PROVIDER: 'ses', SES_REGION: 'us-east-2', SES_ACCESS_KEY_ID: 'AKIATEST', SES_SECRET_ACCESS_KEY: 'secret', SES_CONFIGURATION_SET: 'memorial', MAIL_FROM: 'Nell <nell@example.test>', CONTACT_EMAIL: 'hello@example.test' };
const MG = { MAILGUN_API_KEY: 'k', MAILGUN_DOMAIN: 'mg.example.test' };
const msg = { to: 'ana@example.com', subject: 'Hi', text: 'Code 123456', html: '<p>Code 123456</p>' };

test('EMAIL_PROVIDER=ses sends one signed SES v2 request and is never retried', async () => {
  const calls = [];
  const mail = createMail({ env: { ...SES, ...MG }, prod: true, fetch: async (url, init) => { calls.push({ url, init }); return new Response('{"MessageId":"m-1"}', { status: 200 }); } });
  assert.strictEqual(mail.provider, 'ses');
  assert.ok(mail.configured && mail.canSend);
  assert.deepStrictEqual(await mail.sendMail(msg), { ok: true, id: 'm-1' });
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].url, 'https://email.us-east-2.amazonaws.com/v2/email/outbound-emails');
  assert.match(calls[0].init.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKIATEST\/\d{8}\/us-east-2\/ses\/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=[0-9a-f]{64}$/);
  const b = JSON.parse(calls[0].init.body);
  assert.strictEqual(b.FromEmailAddress, 'Nell <nell@example.test>');
  assert.deepStrictEqual(b.ReplyToAddresses, ['hello@example.test']);
  assert.strictEqual(b.ConfigurationSetName, 'memorial');
  assert.deepStrictEqual(b.EmailTags, [{ Name: 'je_tag1', Value: 'memorial' }]);
  assert.strictEqual(b.Content.Simple.Body.Html.Data, '<p>Code 123456</p>');

  calls.length = 0;
  const no = createMail({ env: SES, prod: true, fetch: async url => { calls.push(url); return new Response('{"__type":"MessageRejected"}', { status: 400 }); } });
  assert.deepStrictEqual(await no.sendMail(msg), { ok: false, reason: 'rejected', status: 400 });
  assert.strictEqual(calls.length, 1, 'never retried');
});

test('only EMAIL_PROVIDER=ses selects SES; anything else stays on Mailgun', async () => {
  for (const v of [undefined, '', 'mailgun', 'sess', 'true']) {
    const calls = [];
    const mail = createMail({ env: { ...SES, ...MG, EMAIL_PROVIDER: v }, prod: true, fetch: async url => { calls.push(url); return new Response('{}', { status: 200 }); } });
    assert.strictEqual(mail.provider, 'mailgun', String(v));
    assert.deepStrictEqual(await mail.sendMail(msg), { ok: true });
    assert.strictEqual(calls[0], 'https://api.mailgun.net/v3/mg.example.test/messages');
  }
  const upper = createMail({ env: { ...SES, EMAIL_PROVIDER: ' SES ' }, prod: true });
  assert.strictEqual(upper.provider, 'ses');
});

test('ses with a setting missing sends nothing and never calls Mailgun', async () => {
  for (const missing of ['SES_REGION', 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY', 'MAIL_FROM']) {
    const calls = [];
    const mail = createMail({ env: { ...SES, ...MG, [missing]: '' }, prod: true, fetch: async url => { calls.push(url); return new Response('{}', { status: 200 }); } });
    assert.strictEqual(mail.configured, false, missing);
    assert.strictEqual(mail.canSend, false, missing);
    assert.deepStrictEqual(await mail.sendMail(msg), { ok: false, reason: 'not_configured' }, missing);
    assert.strictEqual(calls.length, 0, missing + ': no request at all');
  }
});

test('MAIL_HOURLY_MAX and MAIL_DAILY_MAX count SES sends too', async () => {
  let n = 0;
  const mail = createMail({ env: { ...SES, MAIL_HOURLY_MAX: '5' }, prod: true, fetch: async () => { n++; return new Response('{"MessageId":"x"}', { status: 200 }); } });
  for (let i = 0; i < 4; i++) assert.strictEqual((await mail.sendMail(msg, { essential: true })).ok, true);
  assert.deepStrictEqual(await mail.sendMail(msg), { ok: false, reason: 'ceiling' }, 'non-essential stops at 80% of 5');
  assert.strictEqual((await mail.sendMail(msg, { essential: true })).ok, true);
  assert.deepStrictEqual(await mail.sendMail(msg, { essential: true }), { ok: false, reason: 'ceiling' });
  assert.strictEqual(n, 5, 'held-back mail never reaches SES');
});
