// Run with: node --test tests/mail.test.mjs
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { sendMail } from '../lib/cf.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

// Stands in for the network only; returns whatever response the test supplies.
function capture(response) {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return response(); };
  return calls;
}
const GMAIL = { GMAIL_SCRIPT_URL: 'https://script.example/exec', GMAIL_SCRIPT_KEY: 'k' };

test('sends through the Gmail script when it is configured', async () => {
  const calls = capture(() => new Response('{"ok":true}'));
  const r = await sendMail(GMAIL, 'a@example.com', 'S', '<p>h</p>', 't');
  assert.deepEqual(r, { ok: true });
  assert.equal(calls[0].url, GMAIL.GMAIL_SCRIPT_URL);
  assert.deepEqual(JSON.parse(calls[0].init.body), { key: 'k', to: 'a@example.com', subject: 'S', html: '<p>h</p>', text: 't' });
});

test('reports failure when the script answers 200 with ok false', async () => {
  capture(() => new Response('{"ok":false}'));
  assert.equal((await sendMail(GMAIL, 'a@example.com', 'S', 'h', 't')).ok, false);
});

test('reports failure when the script answers with an HTML error page', async () => {
  capture(() => new Response('<html>Sign in</html>'));
  assert.equal((await sendMail(GMAIL, 'a@example.com', 'S', 'h', 't')).ok, false);
});

test('still uses Resend when only Resend is configured', async () => {
  const calls = capture(() => new Response('{}'));
  const r = await sendMail({ RESEND_API_KEY: 'r', MAIL_FROM: 'L <x@example.com>' }, 'a@example.com', 'S', 'h', 't');
  assert.deepEqual(r, { ok: true });
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
});

// Runs the real Apps Script file with stand-ins for Google's services.
function runScript(body, props = { KEY: 'k', ALLOWED: 'Me@Example.com, two@example.com' }) {
  const sent = [];
  const ctx = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: (n) => props[n] ?? null }) },
    MailApp: { sendEmail: (m) => sent.push(m) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ setMimeType: () => s }) }
  };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL('../scripts/gmail-mailer.gs', import.meta.url), 'utf8'), ctx);
  const out = JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(body) } }));
  return { out, sent };
}
const msg = { key: 'k', to: 'me@example.com', subject: 'S', html: '<p>h</p>', text: 't' };

test('script sends to an allowed address', () => {
  const { out, sent } = runScript(msg);
  assert.equal(out.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'me@example.com');
  assert.equal(sent[0].htmlBody, '<p>h</p>');
});

test('script refuses a wrong key', () => {
  const { out, sent } = runScript({ ...msg, key: 'nope' });
  assert.equal(out.ok, false);
  assert.equal(sent.length, 0);
});

test('script refuses an address that is not on the list', () => {
  const { out, sent } = runScript({ ...msg, to: 'stranger@example.com' });
  assert.equal(out.ok, false);
  assert.equal(sent.length, 0);
});

test('script refuses everything until a key is set', () => {
  const { out, sent } = runScript({ ...msg, key: undefined }, { ALLOWED: 'me@example.com' });
  assert.equal(out.ok, false);
  assert.equal(sent.length, 0);
});

test('a network error is reported as a failure instead of throwing (Gmail)', async () => {
  globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
  const r = await sendMail(GMAIL, 'a@example.com', 'S', 'h', 't');
  assert.equal(r.ok, false);
  assert.match(r.reason, /Could not reach/);
});

test('a network error is reported as a failure instead of throwing (Resend)', async () => {
  globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
  const r = await sendMail({ RESEND_API_KEY: 'r', MAIL_FROM: 'L <x@example.com>' }, 'a@example.com', 'S', 'h', 't');
  assert.equal(r.ok, false);
});

import { isAllowed } from '../lib/cf.js';
test('invite list: empty means open, otherwise only listed addresses (case-insensitive)', () => {
  assert.equal(isAllowed({}, 'x@example.com'), true);
  assert.equal(isAllowed({ ALLOWED_EMAILS: ' ' }, 'x@example.com'), true);
  assert.equal(isAllowed({ ALLOWED_EMAILS: 'Me@Example.com, two@example.com' }, 'me@example.com'), true);
  assert.equal(isAllowed({ ALLOWED_EMAILS: 'me@example.com' }, 'stranger@example.com'), false);
});
