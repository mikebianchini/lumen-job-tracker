import { json, fail, preflight, ready, authedUser } from '../../lib/cf.js';
import { normalizeUrl } from '../../lib/ical-url.js';

const MAX_BYTES = 2_000_000;
/* POST {"url": "webcal://p12-caldav.icloud.com/published/..."} returns {"text": "BEGIN:VCALENDAR..."} */
export async function onRequest({ request, env }) {
  if (request.method === 'OPTIONS') return preflight();
  if (request.method !== 'POST') return fail(405, 'Method not allowed');
  const notReady = ready(env);
  if (notReady) return notReady;
  if (!(await authedUser(env, request))) return fail(401, 'Please sign in again.');
  const b = await request.json().catch(() => ({}));
  let u = normalizeUrl(b.url);
  if (!u) return fail(422, 'Paste the public calendar link from Apple Calendar (it starts with webcal:// and is on icloud.com).');
  try {
    let res;
    for (let hop = 0; hop < 4; hop++) {
      res = await fetch(u.href, { redirect: 'manual', headers: { Accept: 'text/calendar' }, signal: AbortSignal.timeout(15000) });
      if (res.status >= 300 && res.status < 400 && res.headers.get('Location')) {
        u = normalizeUrl(new URL(res.headers.get('Location'), u).href);
        if (!u) return fail(422, 'That calendar link redirected somewhere Lumen will not follow.');
        continue;
      }
      break;
    }
    if (!res.ok) return fail(502, 'Apple would not share that calendar. Check that Public Calendar is still switched on.');
    const text = await res.text();
    if (text.length > MAX_BYTES) return fail(413, 'That calendar is too large to import.');
    if (!/BEGIN:VCALENDAR/i.test(text)) return fail(422, 'That link did not return a calendar.');
    return json({ text });
  } catch {
    return fail(502, 'Could not reach Apple Calendar. Please try again.');
  }
}
