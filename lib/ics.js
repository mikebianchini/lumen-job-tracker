/* Builds the iCalendar feed that Apple Calendar subscribes to. Lumen events use floating local times, the same way the app stores them. */

const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/* Lines may not exceed 75 octets; continuation lines start with a space. */
export function fold(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out = [];
  let cur = '';
  let len = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (len + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; len = 0; }
    cur += ch; len += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

const ymd = (d) => d.replaceAll('-', '');
const addDays = (d, n) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const stamp = (iso) => iso.replace(/[-:]/g, '').replace(/\.\d+/, '');

export function eventToVevent(ev, ctx) {
  if (!ev || !/^\d{4}-\d{2}-\d{2}$/.test(ev.date || '') || !ev.title) return null;
  const lines = ['BEGIN:VEVENT', `UID:${String(ev.id).replace(/[^\w.-]/g, '')}@lumen`, `DTSTAMP:${ctx.stamp}`];
  const t = /^(\d{1,2}):(\d{2})$/.exec(ev.time || '');
  if (t) {
    const start = `${ymd(ev.date)}T${t[1].padStart(2, '0')}${t[2]}00`;
    const endMin = Math.min(Number(t[1]) * 60 + Number(t[2]) + 60, 24 * 60 - 1);
    const end = `${ymd(ev.date)}T${String(Math.floor(endMin / 60)).padStart(2, '0')}${String(endMin % 60).padStart(2, '0')}00`;
    lines.push(`DTSTART:${start}`, `DTEND:${end}`);
  } else {
    lines.push(`DTSTART;VALUE=DATE:${ymd(ev.date)}`, `DTEND;VALUE=DATE:${ymd(addDays(ev.date, 1))}`);
  }
  lines.push(`SUMMARY:${esc(ev.title)}`);
  const job = ev.jobId && ctx.jobs.find((j) => j.id === ev.jobId);
  const person = ev.personId && ctx.people.find((p) => p.id === ev.personId);
  const desc = [
    [ev.type, ev.round].filter(Boolean).join(' · '),
    job ? `${job.company} — ${job.role}` : '',
    person ? `With ${person.name}` : '',
    ev.notes
  ].filter(Boolean).join('\n');
  if (desc) lines.push(`DESCRIPTION:${esc(desc)}`);
  const link = /https?:\/\/[^\s<>"]+/.exec(ev.notes || '');
  if (link) lines.push(`URL:${link[0]}`);
  if (ev.completed) lines.push('STATUS:CONFIRMED', 'TRANSP:TRANSPARENT');
  lines.push('END:VEVENT');
  return lines.map(fold).join('\r\n');
}

/* payload is the account's saved data. Events imported from a calendar are left out so nothing loops back. */
export function buildFeed(payload, now = new Date()) {
  const ctx = { stamp: stamp(now.toISOString()), jobs: payload.jobs || [], people: payload.people || [] };
  const from = addDays(now.toISOString().slice(0, 10), -60);
  const events = (payload.events || []).filter((e) => e && e.src !== 'ical' && e.date >= from);
  const body = events.map((e) => eventToVevent(e, ctx)).filter(Boolean);
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Lumen//Job Tracker//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:Lumen', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H',
    ...body, 'END:VCALENDAR'
  ].join('\r\n') + '\r\n';
}
