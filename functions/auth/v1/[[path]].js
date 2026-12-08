import { json, fail, preflight, ready, normEmail, validEmail, isAllowed, nowSec, sha256, randomToken, findUserByEmail, findUserById, createUser,
  hashPassword, checkPassword, issueSession, rotateSession, makeLoginTokens, sendMail, authedUser, publicUser } from '../../../lib/cf.js';

const MAX_FAILS = 10;
const LOCK_SECONDS = 15 * 60;

const readBody = async (request) => { try { return await request.json(); } catch { return {}; } };
const safeRedirect = (request, wanted) => {
  const base = new URL(request.url).origin;
  try { const u = new URL(wanted); return u.origin === base ? u.href : base + '/'; } catch { return base + '/'; }
};
const hashFragment = (s, type) => `#access_token=${encodeURIComponent(s.access_token)}&refresh_token=${encodeURIComponent(s.refresh_token)}&expires_in=${s.expires_in}&token_type=bearer&type=${type}`;

async function recentlySent(env, user) {
  const row = await env.DB.prepare('SELECT 1 AS x FROM login_tokens WHERE user_id = ? AND expires_at > ?').bind(user.id, nowSec() + 15 * 60 - 45).first();
  return !!row;
}

async function emailLink(env, request, user, kind, redirectTo) {
  const { link, code } = await makeLoginTokens(env, user, kind);
  const url = `${new URL(request.url).origin}/auth/v1/verify?token=${link}&redirect_to=${encodeURIComponent(redirectTo)}`;
  const magic = kind === 'link-magic';
  const subject = magic ? 'Your Lumen sign-in link' : 'Reset your Lumen password';
  const lead = magic ? 'Tap the button to sign in to Lumen.' : 'Tap the button to choose a new password.';
  const codeLine = code ? `<p style="margin:16px 0 0;color:#555">Or enter this code in the app: <strong style="font-size:20px;letter-spacing:2px">${code}</strong></p>` : '';
  const html = `<div style="font-family:system-ui,sans-serif;max-width:420px;margin:auto;padding:24px"><h2 style="margin:0 0 12px">Lumen</h2><p>${lead}</p><p><a href="${url}" style="display:inline-block;background:#e00b41;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">${magic ? 'Sign in' : 'Reset password'}</a></p>${codeLine}<p style="color:#777;font-size:13px;margin-top:20px">This expires in 15 minutes. If you didn't ask for it, you can ignore this email.</p></div>`;
  const text = `${lead}\n${url}\n${code ? `Code: ${code}\n` : ''}Expires in 15 minutes.`;
  const sent = await sendMail(env, user.email, subject, html, text);
  // A failed send must not leave a live token behind, or the retry throttle blocks the next attempt
  if (!sent.ok) await env.DB.prepare('DELETE FROM login_tokens WHERE user_id = ?').bind(user.id).run();
  return sent;
}

export async function onRequest({ request, env, params }) {
  if (request.method === 'OPTIONS') return preflight();
  const notReady = ready(env);
  if (notReady) return notReady;
  const path = (params.path || []).join('/');
  const url = new URL(request.url);

  try {
    if (path === 'signup' && request.method === 'POST') {
      const b = await readBody(request);
      const email = normEmail(b.email);
      if (!validEmail(email)) return fail(422, 'Enter a valid email address.');
      if (!isAllowed(env, email)) return fail(403, 'Sign-up is limited to invited users.');
      if (!b.password || String(b.password).length < 6) return fail(422, 'Password must be at least 6 characters.');
      if (await findUserByEmail(env, email)) return fail(422, 'User already registered');
      const user = await createUser(env, email, String(b.password), b.data && typeof b.data === 'object' ? b.data : {});
      return json(await issueSession(env, user));
    }

    if (path === 'token' && request.method === 'POST') {
      const grant = url.searchParams.get('grant_type');
      const b = await readBody(request);
      if (grant === 'refresh_token') {
        const s = await rotateSession(env, b.refresh_token);
        return s ? json(s) : fail(401, 'Session expired. Please sign in again.');
      }
      if (grant === 'password') {
        const email = normEmail(b.email);
        const user = await findUserByEmail(env, email);
        const bad = () => fail(400, 'Invalid login credentials');
        if (!user || !user.pw_hash) { await hashPassword('x'); return bad(); }
        if (user.locked_until > nowSec()) return fail(429, 'Too many attempts. Please wait a few minutes and try again.');
        if (!(await checkPassword(String(b.password || ''), user.pw_hash, user.pw_salt))) {
          const fails = user.failed_count + 1;
          await env.DB.prepare('UPDATE users SET failed_count = ?, locked_until = ? WHERE id = ?').bind(fails >= MAX_FAILS ? 0 : fails, fails >= MAX_FAILS ? nowSec() + LOCK_SECONDS : 0, user.id).run();
          return bad();
        }
        if (user.failed_count) await env.DB.prepare('UPDATE users SET failed_count = 0, locked_until = 0 WHERE id = ?').bind(user.id).run();
        return json(await issueSession(env, user));
      }
      return fail(400, 'Unsupported grant type');
    }

    if (path === 'otp' && request.method === 'POST') {
      const b = await readBody(request);
      const email = normEmail(b.email);
      if (!validEmail(email)) return fail(422, 'Enter a valid email address.');
      let user = await findUserByEmail(env, email);
      if (!user && !isAllowed(env, email)) return fail(403, 'Sign-in links are limited to invited users.');
      if (!user) {
        if (b.create_user === false) return fail(422, 'Signups not allowed for otp');
        user = await createUser(env, email, null, {});
      }
      if (await recentlySent(env, user)) return fail(429, 'A link was just sent. Please wait a minute and try again.');
      const sent = await emailLink(env, request, user, 'link-magic', safeRedirect(request, url.searchParams.get('redirect_to')));
      return sent.ok ? json({}) : fail(503, sent.reason);
    }

    if (path === 'recover' && request.method === 'POST') {
      const b = await readBody(request);
      const user = await findUserByEmail(env, normEmail(b.email));
      if (user && !(await recentlySent(env, user))) {
        const sent = await emailLink(env, request, user, 'link-recovery', safeRedirect(request, url.searchParams.get('redirect_to')));
        if (!sent.ok) return fail(503, sent.reason);
      }
      return json({});
    }

    if (path === 'verify' && request.method === 'GET') {
      const redirect = safeRedirect(request, url.searchParams.get('redirect_to'));
      const row = await env.DB.prepare('SELECT * FROM login_tokens WHERE token_hash = ? AND kind LIKE ?').bind(await sha256(url.searchParams.get('token') || ''), 'link-%').first();
      if (!row || row.expires_at < nowSec()) return Response.redirect(`${redirect}#error=access_denied&error_description=${encodeURIComponent('That link has expired. Request a new one.')}`, 302);
      await env.DB.prepare('DELETE FROM login_tokens WHERE user_id = ?').bind(row.user_id).run();
      const user = await findUserById(env, row.user_id);
      const s = await issueSession(env, user);
      return Response.redirect(redirect + hashFragment(s, row.kind === 'link-recovery' ? 'recovery' : 'magiclink'), 302);
    }

    if (path === 'verify' && request.method === 'POST') {
      const b = await readBody(request);
      const user = await findUserByEmail(env, normEmail(b.email));
      const code = String(b.token || '').trim();
      const bad = () => fail(400, 'Invalid or expired code');
      if (!user || !/^\d{6}$/.test(code)) return bad();
      const rows = (await env.DB.prepare("SELECT * FROM login_tokens WHERE user_id = ? AND kind = 'code'").bind(user.id).all()).results || [];
      const row = rows[0];
      if (!row || row.expires_at < nowSec() || row.attempts >= 5) return bad();
      if (row.token_hash !== (await sha256(`code:${user.id}:${code}`))) {
        await env.DB.prepare('UPDATE login_tokens SET attempts = attempts + 1 WHERE token_hash = ?').bind(row.token_hash).run();
        return bad();
      }
      await env.DB.prepare('DELETE FROM login_tokens WHERE user_id = ?').bind(user.id).run();
      return json(await issueSession(env, user));
    }

    if (path === 'user') {
      const who = await authedUser(env, request);
      if (!who) return fail(401, 'Please sign in again.');
      const user = await findUserById(env, who.id);
      if (!user) return fail(401, 'Please sign in again.');
      if (request.method === 'GET') return json(publicUser(user));
      if (request.method === 'PUT') {
        const b = await readBody(request);
        if (b.password !== undefined) {
          if (String(b.password).length < 6) return fail(422, 'Password must be at least 6 characters.');
          const pw = await hashPassword(String(b.password));
          await env.DB.prepare('UPDATE users SET pw_hash = ?, pw_salt = ?, failed_count = 0, locked_until = 0 WHERE id = ?').bind(pw.hash, pw.salt, user.id).run();
        }
        if (b.data && typeof b.data === 'object') {
          const meta = { ...JSON.parse(user.meta || '{}'), ...b.data };
          await env.DB.prepare('UPDATE users SET meta = ? WHERE id = ?').bind(JSON.stringify(meta).slice(0, 4000), user.id).run();
        }
        return json(publicUser(await findUserById(env, user.id)));
      }
    }

    if (path === 'logout' && request.method === 'POST') {
      const who = await authedUser(env, request);
      if (who) await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(who.id).run();
      return json(null, 204);
    }

    return fail(404, 'Not found');
  } catch (e) {
    return fail(500, 'Something went wrong on the server. Please try again.');
  }
}
