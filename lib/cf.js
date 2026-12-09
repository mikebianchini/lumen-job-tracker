/* Lumen backend on Cloudflare Pages Functions + D1.
   Speaks the small slice of the Supabase REST/Auth shape that the app already uses, so the front end barely changes.
   Bindings: DB (D1), JWT_SECRET (secret). Optional for emailed links and codes: GMAIL_SCRIPT_URL + GMAIL_SCRIPT_KEY, or RESEND_API_KEY + MAIL_FROM. */

const enc = new TextEncoder();
const ACCESS_TTL = 3600;
const REFRESH_TTL = 60 * 60 * 24 * 60;
const LINK_TTL = 60 * 15;

export const json = (body, status = 200, extra = {}) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json;charset=UTF-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', ...extra }
  });
export const fail = (status, message, extra = {}) => json({ code: status, msg: message, message, error_description: message, ...extra }, status);
export const preflight = () => new Response(null, { status: 204, headers: {
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
  'Access-Control-Allow-Headers': 'apikey, authorization, content-type, prefer', 'Access-Control-Max-Age': '86400' } });

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uToBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
export const randomToken = (bytes = 32) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
export const randomCode = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
export const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
export const nowSec = () => Math.floor(Date.now() / 1000);
export const normEmail = (e) => String(e || '').trim().toLowerCase();
/* Optional invite list: when ALLOWED_EMAILS (comma-separated) is set, only those addresses can create an account or ask for a link. Empty means open. */
export const isAllowed = (env, email) => {
  const list = String(env.ALLOWED_EMAILS || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
  return !list.length || list.includes(email);
};
export const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254;

export function ready(env) {
  if (!env.DB || !env.JWT_SECRET) return fail(503, 'Cloud sync is not set up yet.');
  return null;
}

/* ---- passwords: PBKDF2-SHA256 (100k is the Workers maximum) ---- */
async function pbkdf2(password, saltBytes) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: 100000 }, key, 256));
}
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { hash: await pbkdf2(password, salt), salt: hex(salt) };
}
export async function checkPassword(password, hashHex, saltHex) {
  const salt = Uint8Array.from(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  const got = await pbkdf2(password, salt);
  let diff = got.length ^ hashHex.length;
  for (let i = 0; i < got.length && i < hashHex.length; i++) diff |= got.charCodeAt(i) ^ hashHex.charCodeAt(i);
  return diff === 0;
}

/* ---- signed access tokens (HS256) ---- */
const hmacKey = (secret) => crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
export async function signJWT(env, payload) {
  const head = b64u(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = b64u(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(env.JWT_SECRET), enc.encode(`${head}.${body}`));
  return `${head}.${body}.${b64u(sig)}`;
}
export async function verifyJWT(env, token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(env.JWT_SECRET), b64uToBytes(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
    if (!ok) return null;
    const p = JSON.parse(new TextDecoder().decode(b64uToBytes(parts[1])));
    return p.exp && p.exp > nowSec() ? p : null;
  } catch { return null; }
}
export async function authedUser(env, request) {
  const h = request.headers.get('Authorization') || '';
  const m = /^Bearer (.+)$/.exec(h);
  const p = m ? await verifyJWT(env, m[1]) : null;
  return p ? { id: p.sub, email: p.email } : null;
}

/* ---- users and sessions ---- */
export const publicUser = (u) => ({ id: u.id, email: u.email, aud: 'authenticated', role: 'authenticated', user_metadata: JSON.parse(u.meta || '{}'), created_at: u.created_at });
export const findUserByEmail = (env, email) => env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
export const findUserById = (env, id) => env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
export async function createUser(env, email, password, meta = {}) {
  const id = crypto.randomUUID();
  let pw = { hash: null, salt: null };
  if (password) pw = await hashPassword(password);
  await env.DB.prepare('INSERT INTO users (id, email, pw_hash, pw_salt, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, email, pw.hash, pw.salt, JSON.stringify(meta), new Date().toISOString()).run();
  return findUserById(env, id);
}
export async function issueSession(env, user) {
  const refresh = randomToken(32);
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(await sha256(refresh), user.id, nowSec() + REFRESH_TTL).run();
  const exp = nowSec() + ACCESS_TTL;
  const access = await signJWT(env, { sub: user.id, email: user.email, aud: 'authenticated', role: 'authenticated', iat: nowSec(), exp });
  return { access_token: access, refresh_token: refresh, token_type: 'bearer', expires_in: ACCESS_TTL, expires_at: exp, user: publicUser(user) };
}
export async function rotateSession(env, refreshToken) {
  const h = await sha256(String(refreshToken || ''));
  const row = await env.DB.prepare('SELECT * FROM sessions WHERE token_hash = ?').bind(h).first();
  if (!row || row.expires_at < nowSec()) return null;
  await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(h).run();
  const user = await findUserById(env, row.user_id);
  return user ? issueSession(env, user) : null;
}

/* ---- sign-in links and codes ---- */
export async function makeLoginTokens(env, user, kind) {
  const link = randomToken(24);
  const code = kind === 'link-magic' ? randomCode() : null;
  const exp = nowSec() + LINK_TTL;
  await env.DB.prepare('DELETE FROM login_tokens WHERE user_id = ?').bind(user.id).run();
  await env.DB.prepare('INSERT INTO login_tokens (token_hash, user_id, kind, expires_at) VALUES (?, ?, ?, ?)').bind(await sha256(link), user.id, kind, exp).run();
  if (code) await env.DB.prepare('INSERT INTO login_tokens (token_hash, user_id, kind, expires_at) VALUES (?, ?, ?, ?)').bind(await sha256(`code:${user.id}:${code}`), user.id, 'code', exp).run();
  return { link, code };
}

/* The Apps Script in scripts/gmail-mailer.gs answers 200 even when it refuses, so read the body. */
async function sendViaGmail(env, message) {
  try {
    const res = await fetch(env.GMAIL_SCRIPT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: env.GMAIL_SCRIPT_KEY, ...message }),
      signal: AbortSignal.timeout(15000)
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body || body.ok !== true) return { ok: false, reason: 'The email service refused the message.' };
    return { ok: true };
  } catch {
    return { ok: false, reason: 'Could not reach the email service. Please try again.' };
  }
}

export async function sendMail(env, to, subject, html, text) {
  if (env.GMAIL_SCRIPT_URL && env.GMAIL_SCRIPT_KEY) return sendViaGmail(env, { to, subject, html, text });
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) return { ok: false, reason: 'Email sending is not set up yet.' };
  try {
    const res = await fetch(env.MAIL_API_URL || 'https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, html, text }),
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) return { ok: false, reason: 'The email service refused the message.' };
    return { ok: true };
  } catch {
    return { ok: false, reason: 'Could not reach the email service. Please try again.' };
  }
}

/* ---- calendar feed link: <user id>.<signature>; changing calRev in the user's meta revokes old links ---- */
export async function calSignature(env, user) {
  const rev = JSON.parse(user.meta || '{}').calRev || 0;
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(env.JWT_SECRET), enc.encode(`cal:${user.id}:${rev}`));
  return b64u(sig).slice(0, 32);
}
export async function calUrl(env, request, user) {
  return `${new URL(request.url).origin}/cal/${user.id}.${await calSignature(env, user)}.ics`;
}
export async function checkCalToken(env, token) {
  const m = /^([\w-]{8,64})\.([\w-]{32})$/.exec(String(token || '').replace(/\.ics$/i, ''));
  if (!m) return null;
  const user = await findUserById(env, m[1]);
  if (!user) return null;
  const want = await calSignature(env, user);
  let diff = 0;
  for (let i = 0; i < 32; i++) diff |= want.charCodeAt(i) ^ m[2].charCodeAt(i);
  return diff === 0 ? user : null;
}
