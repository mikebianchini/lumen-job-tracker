import { fail, ready, checkCalToken } from '../../lib/cf.js';
import { buildFeed } from '../../lib/ics.js';

export async function onRequestGet({ request, env, params }) {
  const notReady = ready(env);
  if (notReady) return notReady;
  const user = await checkCalToken(env, params.token);
  if (!user) return fail(404, 'Not found');
  const row = await env.DB.prepare('SELECT payload FROM lumen_state WHERE id = ?').bind(user.id).first();
  let payload = {};
  try { payload = row ? JSON.parse(row.payload) : {}; } catch { /* empty feed */ }
  return new Response(buildFeed(payload), {
    headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'private, max-age=300', 'Content-Disposition': 'inline; filename="lumen.ics"' }
  });
}
