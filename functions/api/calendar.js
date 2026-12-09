import { json, fail, preflight, ready, authedUser, findUserById, calUrl } from '../../lib/cf.js';

/* GET returns this account's calendar feed link. POST {"action":"rotate"} replaces it, which stops the old link working. */
export async function onRequest({ request, env }) {
  if (request.method === 'OPTIONS') return preflight();
  const notReady = ready(env);
  if (notReady) return notReady;
  const who = await authedUser(env, request);
  if (!who) return fail(401, 'Please sign in again.');
  try {
    let user = await findUserById(env, who.id);
    if (!user) return fail(401, 'Please sign in again.');
    if (request.method === 'POST') {
      const b = await request.json().catch(() => ({}));
      if (b.action !== 'rotate') return fail(400, 'Bad request');
      const meta = JSON.parse(user.meta || '{}');
      meta.calRev = (meta.calRev || 0) + 1;
      await env.DB.prepare('UPDATE users SET meta = ? WHERE id = ?').bind(JSON.stringify(meta), user.id).run();
      user = await findUserById(env, user.id);
    } else if (request.method !== 'GET') return fail(405, 'Method not allowed');
    return json({ url: await calUrl(env, request, user) });
  } catch {
    return fail(500, 'Something went wrong on the server. Please try again.');
  }
}
