/* Only Apple's calendar hosts may be fetched on a user's behalf, so the import proxy cannot be pointed at anything else. */
export const allowedHost = (h) => /(^|\.)icloud\.com$/i.test(h);

export function normalizeUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim().replace(/^webcal:/i, 'https:'));
    if (u.protocol !== 'https:' || u.username || u.password || u.port || !allowedHost(u.hostname)) return null;
    return u;
  } catch { return null; }
}
