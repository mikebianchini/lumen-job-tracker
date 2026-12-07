import { json, fail, preflight, ready, authedUser, nowSec } from '../../../lib/cf.js';

const MAX_PAYLOAD = 1_900_000;

export async function onRequest({ request, env, params }) {
  if (request.method === 'OPTIONS') return preflight();
  const notReady = ready(env);
  if (notReady) return notReady;
  if ((params.path || []).join('/') !== 'lumen_state') return fail(404, 'Not found');
  const who = await authedUser(env, request);
  if (!who) return fail(401, 'Please sign in again.');
  const url = new URL(request.url);
  try {
    if (request.method === 'GET') {
      const id = (url.searchParams.get('id') || '').replace(/^eq\./, '');
      if (id !== who.id) return json([]);
      const row = await env.DB.prepare('SELECT payload, updated_at FROM lumen_state WHERE id = ?').bind(who.id).first();
      return json(row ? [{ payload: JSON.parse(row.payload), updated_at: row.updated_at }] : []);
    }
    if (request.method === 'POST') {
      const text = await request.text();
      if (text.length > MAX_PAYLOAD) return fail(413, 'Your data is too large to sync (limit about 1.9 MB).');
      let b; try { b = JSON.parse(text); } catch { return fail(400, 'Bad request'); }
      if (!b || b.id !== who.id || typeof b.payload !== 'object') return fail(403, 'permission denied');
      const stamp = typeof b.updated_at === 'string' && b.updated_at ? b.updated_at : new Date().toISOString();
      await env.DB.prepare('INSERT INTO lumen_state (id, payload, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at')
        .bind(who.id, JSON.stringify(b.payload), stamp).run();
      return json(null, 201);
    }
    return fail(405, 'Method not allowed');
  } catch (e) {
    return fail(500, 'Something went wrong on the server. Please try again.');
  }
}
