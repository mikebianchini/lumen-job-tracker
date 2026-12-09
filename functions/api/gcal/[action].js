import { json, fail, preflight, ready, authedUser } from '../../../lib/cf.js';
import { gcalConfigured, makeState, readState, authUrl, exchangeCode, refreshAccess, revokeToken, encryptToken, decryptToken,
  createCalendar, listWindow, gapi } from '../../../lib/gcal.js';
import { reconcile, hashEvent, toGoogleTimes, durationMin, validTz } from '../../../lib/gcal-sync.js';

const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const back = (request, flag) => Response.redirect(`${new URL(request.url).origin}/?gcal=${flag}`, 302);
const getRow = (env, userId) => env.DB.prepare('SELECT * FROM google_calendar WHERE user_id = ?').bind(userId).first();

/* Returns a fresh access token, or null when Google no longer honours the grant. The row stays so a reconnect reuses the same calendar. */
async function accessFor(env, row) {
  let refresh;
  try { refresh = await decryptToken(env, row.refresh_token_enc); } catch { refresh = null; }
  const r = refresh ? await refreshAccess(env, refresh) : { ok: false, status: 400, body: { error: 'invalid_grant' } };
  return r.ok ? r.body.access_token : null;
}

async function callback({ request, env }) {
  const url = new URL(request.url);
  const userId = await readState(env, url.searchParams.get('state'));
  if (!userId) return back(request, 'error');
  const code = url.searchParams.get('code');
  if (url.searchParams.get('error') || !code) return back(request, 'denied');
  const tok = await exchangeCode(env, request, code);
  if (!tok.ok || !tok.body.refresh_token || !tok.body.access_token) return back(request, 'error');
  try {
    const old = await getRow(env, userId);
    const stillThere = old && (await gapi(tok.body.access_token, 'GET', `/calendars/${encodeURIComponent(old.calendar_id)}`)).ok;
    const calendarId = stillThere ? old.calendar_id : await createCalendar(tok.body.access_token, 'UTC');
    await env.DB.prepare('INSERT INTO google_calendar (user_id, refresh_token_enc, calendar_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET refresh_token_enc = excluded.refresh_token_enc, calendar_id = excluded.calendar_id, created_at = excluded.created_at')
      .bind(userId, await encryptToken(env, tok.body.refresh_token), calendarId, new Date().toISOString()).run();
    return back(request, 'connected');
  } catch { return back(request, 'error'); }
}

async function sync({ request, env }, who) {
  const row = await getRow(env, who.id);
  if (!row) return json({ connected: false });
  const b = await request.json().catch(() => ({}));
  const tz = validTz(b.tz) ? b.tz : 'UTC';
  const accessToken = await accessFor(env, row);
  if (!accessToken) return json({ connected: false, expired: true });
  const minDate = day(-30);
  const maxDate = day(365);
  const events = (Array.isArray(b.events) ? b.events : []).slice(0, 3000)
    .filter((e) => e && typeof e.id === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.date || '') && e.title)
    .map((e) => ({ id: e.id, title: String(e.title).slice(0, 300), date: e.date, time: /^\d{2}:\d{2}$/.test(e.time || '') ? e.time : '', notes: String(e.notes || '').slice(0, 2000), gId: String(e.gId || ''), gEtag: String(e.gEtag || ''), gHash: String(e.gHash || '') }));
  const resetLinks = Boolean(b.calendarId) && b.calendarId !== row.calendar_id;
  let remote;
  try {
    remote = await listWindow(accessToken, row.calendar_id, day(-31), day(366));
  } catch (e) {
    if (e.status === 404 || e.status === 403) return json({ connected: false, expired: true });
    throw e;
  }
  const plan = reconcile({ local: events, remote, known: Array.isArray(b.known) ? b.known.map(String) : [], minDate, maxDate, tz, resetLinks });
  const cal = encodeURIComponent(row.calendar_id);
  const updates = plan.updateLocal.map((u) => ({ id: u.id, set: u.set }));
  const adds = plan.addLocal.slice();
  const deletes = plan.deleteLocal.slice();
  const failures = [];

  for (const e of plan.insert) {
    const t = toGoogleTimes(e, tz);
    const r = await gapi(accessToken, 'POST', `/calendars/${cal}/events`, {
      summary: e.title, description: e.notes || undefined, start: t.start, end: t.end, extendedProperties: { private: { lumenId: e.id } }
    });
    if (r.ok) updates.push({ id: e.id, set: { gId: r.body.id, gEtag: r.body.updated, gHash: hashEvent(e) } });
    else failures.push(e.id);
  }
  for (const { e, g } of plan.patch) {
    const t = toGoogleTimes(e, tz, durationMin(g));
    const r = await gapi(accessToken, 'PATCH', `/calendars/${cal}/events/${encodeURIComponent(g.id)}`, { summary: e.title, description: e.notes || '', start: t.start, end: t.end });
    if (r.ok) updates.push({ id: e.id, set: { gEtag: r.body.updated, gHash: hashEvent(e) } });
    else failures.push(e.id);
  }
  for (const gId of plan.deleteRemote) {
    const r = await gapi(accessToken, 'DELETE', `/calendars/${cal}/events/${encodeURIComponent(gId)}`);
    if (!r.ok && r.status !== 404 && r.status !== 410) failures.push(gId);
  }

  // Ids Lumen now has links for, so a later local delete can be told apart from a new Google event
  const gone = new Set(plan.deleteRemote.filter((id) => !failures.includes(id)));
  const nowKnown = new Set([...events.filter((e) => e.gId && !resetLinks && !deletes.includes(e.id)).map((e) => e.gId), ...updates.map((u) => u.set.gId).filter(Boolean), ...adds.map((a) => a.gId)]);
  const failedDeletes = plan.deleteRemote.filter((id) => failures.includes(id));
  failedDeletes.forEach((id) => nowKnown.add(id));
  gone.forEach((id) => nowKnown.delete(id));
  return json({ connected: true, calendarId: row.calendar_id, updates, adds, deletes, known: [...nowKnown], failed: failures.length });
}

export async function onRequest(ctx) {
  const { request, env, params } = ctx;
  if (request.method === 'OPTIONS') return preflight();
  const notReady = ready(env);
  if (notReady) return notReady;
  const action = params.action;
  if (action === 'callback' && request.method === 'GET') return callback(ctx);
  if (!gcalConfigured(env)) return fail(503, 'Google Calendar is not set up yet.');
  const who = await authedUser(env, request);
  if (!who) return fail(401, 'Please sign in again.');
  try {
    if (action === 'start' && request.method === 'POST') return json({ url: authUrl(env, request, await makeState(env, who.id)) });
    if (action === 'status' && request.method === 'GET') return json({ connected: Boolean(await getRow(env, who.id)) });
    if (action === 'sync' && request.method === 'POST') return await sync(ctx, who);
    if (action === 'disconnect' && request.method === 'POST') {
      const row = await getRow(env, who.id);
      if (row) {
        try { await revokeToken(await decryptToken(env, row.refresh_token_enc)); } catch { /* token already unusable */ }
        await env.DB.prepare('DELETE FROM google_calendar WHERE user_id = ?').bind(who.id).run();
      }
      return json({ connected: false });
    }
    return fail(404, 'Not found');
  } catch {
    return fail(500, 'Something went wrong talking to Google. Please try again.');
  }
}
