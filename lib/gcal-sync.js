/* Two-way reconcile between Lumen events and one Google calendar. Pure functions, so they can be tested without Google.
   A Lumen event that has been synced carries gId (Google event id), gEtag (Google's "updated" at last sync) and gHash (its own fields at last sync). */

export const hashEvent = (e) => {
  const s = `${e.title || ''}|${e.date || ''}|${e.time || ''}|${e.notes || ''}`;
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
};

const pad = (n) => String(n).padStart(2, '0');
export const validTz = (tz) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };

/* The fields Lumen keeps from a Google event, on the wall clock of tz. */
export function fromGoogle(g, tz) {
  if (!g || !g.start) return null;
  const title = (g.summary || '').trim() || 'Untitled event';
  const notes = String(g.description || '').slice(0, 2000);
  if (g.start.date) return { title, date: g.start.date, time: '', notes };
  if (!g.start.dateTime) return null;
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(g.start.dateTime)).forEach((x) => { p[x.type] = x.value; });
  return { title, date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, notes };
}

const addDays = (d, n) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

/* Google start and end for a Lumen event. An existing event keeps its length; a new one gets an hour. */
export function toGoogleTimes(e, tz, durationMin = 60) {
  if (!e.time) return { start: { date: e.date, dateTime: null }, end: { date: addDays(e.date, 1), dateTime: null } };
  const [hh, mm] = e.time.split(':').map(Number);
  const t = new Date(Date.UTC(+e.date.slice(0, 4), +e.date.slice(5, 7) - 1, +e.date.slice(8, 10), hh, mm + durationMin));
  const end = `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}T${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:00`;
  return { start: { dateTime: `${e.date}T${pad(hh)}:${pad(mm)}:00`, timeZone: tz, date: null }, end: { dateTime: end, timeZone: tz, date: null } };
}
export function durationMin(g) {
  if (g && g.start && g.end && g.start.dateTime && g.end.dateTime) {
    const m = Math.round((new Date(g.end.dateTime) - new Date(g.start.dateTime)) / 60000);
    if (m > 0 && m < 24 * 60) return m;
  }
  return 60;
}

/* local: Lumen events (without ones imported from Apple). remote: non-cancelled Google events in the window.
   known: Google ids Lumen has synced before; one that is gone locally was deleted in Lumen.
   resetLinks: the Google calendar was replaced, so every old link is void. */
export function reconcile({ local, remote, known, minDate, maxDate, tz, resetLinks = false }) {
  const plan = { insert: [], patch: [], deleteRemote: [], updateLocal: [], deleteLocal: [], addLocal: [] };
  const knownSet = new Set(known || []);
  const remoteById = new Map(remote.map((g) => [g.id, g]));
  const inWindow = (e) => e.date >= minDate && e.date <= maxDate;
  const events = local.map((e) => (resetLinks ? { ...e, gId: '', gEtag: '', gHash: '' } : e));
  const linked = new Set(events.filter((e) => e.gId).map((e) => e.gId));
  const byLumenId = new Map(events.filter((e) => !e.gId).map((e) => [e.id, e]));
  const claimed = new Set();

  // Google events nobody here is linked to: a lost-response link, a local delete, or something new from Google
  for (const g of remote) {
    if (linked.has(g.id)) continue;
    const lid = g.extendedProperties && g.extendedProperties.private && g.extendedProperties.private.lumenId;
    const mate = lid && byLumenId.get(lid);
    if (mate) {
      claimed.add(mate.id);
      plan.updateLocal.push({ id: mate.id, set: { gId: g.id, gEtag: g.updated, gHash: hashEvent(mate) } });
    } else if (knownSet.has(g.id) && !resetLinks) plan.deleteRemote.push(g.id);
    else {
      const f = fromGoogle(g, tz);
      if (f) plan.addLocal.push({ ...f, gId: g.id, gEtag: g.updated, gHash: hashEvent(f) });
    }
  }
  for (const e of events) {
    if (!inWindow(e) || claimed.has(e.id)) continue;
    if (!e.gId) { plan.insert.push(e); continue; }
    const g = remoteById.get(e.gId);
    if (!g) { plan.deleteLocal.push(e.id); continue; }
    const remoteChanged = g.updated !== e.gEtag;
    const localChanged = hashEvent(e) !== e.gHash;
    if (remoteChanged) {
      const f = fromGoogle(g, tz);
      if (f) plan.updateLocal.push({ id: e.id, set: { ...f, gEtag: g.updated, gHash: hashEvent(f) } });
    } else if (localChanged) plan.patch.push({ e, g });
  }
  return plan;
}
