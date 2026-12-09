/* Google Calendar access for the signed-in Lumen user. Scope is calendar.app.created only: Lumen can make and manage its own
   calendar and nothing else in the account. Refresh tokens are stored encrypted in D1. */
import { signJWT, verifyJWT, nowSec, randomToken } from './cf.js';

export const SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';
export const CAL_NAME = 'Lumen Job Search';
const enc = new TextEncoder();
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const gcalConfigured = (env) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
export const redirectUri = (env, request) => env.GOOGLE_REDIRECT_URI || `${new URL(request.url).origin}/api/gcal/callback`;

async function aesKey(env) {
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(`lumen-gcal-token:${env.JWT_SECRET}`));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function encryptToken(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env), enc.encode(text)));
  return `${b64(iv)}.${b64(ct)}`;
}
export async function decryptToken(env, stored) {
  const [iv, ct] = String(stored).split('.');
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await aesKey(env), unb64(ct)));
}

/* The state value that travels through Google and back is a short-lived signed token naming the user. */
export const makeState = (env, userId) => signJWT(env, { kind: 'gcal', sub: userId, n: randomToken(8), exp: nowSec() + 600 });
export async function readState(env, state) {
  const p = await verifyJWT(env, state);
  return p && p.kind === 'gcal' ? p.sub : null;
}
export function authUrl(env, request, state) {
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(env, request), response_type: 'code', scope: SCOPE,
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false', state
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}
async function tokenCall(env, params) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, ...params }), signal: AbortSignal.timeout(15000)
  });
  return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
}
export const exchangeCode = (env, request, code) => tokenCall(env, { grant_type: 'authorization_code', code, redirect_uri: redirectUri(env, request) });
export const refreshAccess = (env, refreshToken) => tokenCall(env, { grant_type: 'refresh_token', refresh_token: refreshToken });
export const revokeToken = (token) => fetch('https://oauth2.googleapis.com/revoke', {
  method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }), signal: AbortSignal.timeout(10000)
}).catch(() => null);

const API = 'https://www.googleapis.com/calendar/v3';
export async function gapi(accessToken, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method, headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000)
  });
  if (res.status === 204) return { ok: true, status: 204, body: null };
  return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) };
}
export async function createCalendar(accessToken, tz) {
  const r = await gapi(accessToken, 'POST', '/calendars', { summary: CAL_NAME, timeZone: tz || 'UTC', description: 'Created by Lumen. Events here sync with your Lumen job search.' });
  if (!r.ok) throw new Error('Google would not create the calendar.');
  return r.body.id;
}
export async function listWindow(accessToken, calendarId, minDate, maxDate) {
  const out = [];
  let pageToken = '';
  for (let i = 0; i < 10; i++) {
    const q = new URLSearchParams({ singleEvents: 'true', maxResults: '250', timeMin: `${minDate}T00:00:00Z`, timeMax: `${maxDate}T23:59:59Z`, showDeleted: 'false' });
    if (pageToken) q.set('pageToken', pageToken);
    const r = await gapi(accessToken, 'GET', `/calendars/${encodeURIComponent(calendarId)}/events?${q}`);
    if (!r.ok) { const e = new Error('list'); e.status = r.status; throw e; }
    out.push(...(r.body.items || []).filter((g) => g.status !== 'cancelled'));
    pageToken = r.body.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}
