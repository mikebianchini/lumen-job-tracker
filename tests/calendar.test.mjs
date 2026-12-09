// Run with: node --test tests/calendar.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildFeed, fold } from '../lib/ics.js';
import { normalizeUrl } from '../lib/ical-url.js';
import { checkCalToken, calSignature } from '../lib/cf.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const body = html.split('/* @ical:start */')[1].split('/* @ical:end */')[0];
const { parseIcal, mergeImportedEvents } = new Function(`${body}; return { parseIcal, mergeImportedEvents };`)();
const day = (s) => new Date(`${s}T00:00:00`);

test('feed has timed and all-day events, escapes text, skips imported events', () => {
  const feed = buildFeed({
    jobs: [{ id: 'j1', company: 'Stripe', role: 'PM' }], people: [{ id: 'p1', name: 'Sam' }],
    events: [
      { id: 'ev_1', title: 'Screen, with Sam', type: 'Screening', date: '2026-12-10', time: '09:30', jobId: 'j1', personId: 'p1', notes: 'Zoom https://zoom.us/j/1' },
      { id: 'ev_2', title: 'Deadline', type: 'Deadline', date: '2026-12-11', time: '' },
      { id: 'ical_x', src: 'ical', title: 'From Apple', date: '2026-12-12', time: '10:00' }
    ]
  }, new Date('2026-12-09T12:00:00Z'));
  assert.match(feed, /DTSTART:20261210T093000\r\n/);
  assert.match(feed, /DTEND:20261210T103000\r\n/);
  assert.match(feed, /DTSTART;VALUE=DATE:20261211\r\nDTEND;VALUE=DATE:20261212/);
  assert.match(feed, /SUMMARY:Screen\\, with Sam/);
  assert.match(feed, /UID:ev_1@lumen/);
  assert.match(feed, /URL:https:\/\/zoom.us\/j\/1/);
  assert.doesNotMatch(feed, /From Apple/);
});

test('long lines are folded under 75 bytes', () => {
  for (const l of fold('DESCRIPTION:' + 'é'.repeat(100)).split('\r\n')) assert.ok(new TextEncoder().encode(l).length <= 75);
});

test('only Apple calendar hosts are fetched', () => {
  assert.ok(normalizeUrl('webcal://p12-caldav.icloud.com/published/2/abc'));
  assert.equal(normalizeUrl('https://evil.example/x.ics'), null);
  assert.equal(normalizeUrl('https://icloud.com.evil.example/x'), null);
  assert.equal(normalizeUrl('http://p12-caldav.icloud.com/x'), null);
  assert.equal(normalizeUrl('https://user:pw@p12-caldav.icloud.com/x'), null);
});

const ics = (...v) => `BEGIN:VCALENDAR\r\n${v.join('\r\n')}\r\nEND:VCALENDAR`;
const vev = (...l) => `BEGIN:VEVENT\r\n${l.join('\r\n')}\r\nEND:VEVENT`;

test('imports a floating event, unescapes text, skips Lumen and cancelled events', () => {
  const out = parseIcal(ics(
    vev('UID:a', 'DTSTART:20261210T143000', 'SUMMARY:Interview\\, round 1', 'LOCATION:HQ'),
    vev('UID:ev_1@lumen', 'DTSTART:20261210T100000', 'SUMMARY:Mine'),
    vev('UID:c', 'DTSTART:20261211T100000', 'SUMMARY:Gone', 'STATUS:CANCELLED')
  ), day('2026-12-09'), day('2027-03-01'));
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].title, out[0].date, out[0].time, out[0].type, out[0].notes], ['Interview, round 1', '2026-12-10', '14:30', 'Interview', 'HQ']);
});

test('all-day events have no time; UTC times convert to the local clock', () => {
  const out = parseIcal(ics(vev('UID:d', 'DTSTART;VALUE=DATE:20261215', 'SUMMARY:Due'), vev('UID:u', 'DTSTART:20261216T150000Z', 'SUMMARY:Call')), day('2026-12-09'), day('2027-03-01'));
  assert.equal(out[0].time, '');
  const local = new Date(Date.UTC(2026, 11, 16, 15, 0));
  assert.equal(out[1].time, `${String(local.getHours()).padStart(2, '0')}:${String(local.getMinutes()).padStart(2, '0')}`);
});

test('weekly rule with BYDAY, EXDATE and a moved occurrence', () => {
  const out = parseIcal(ics(
    vev('UID:w', 'DTSTART:20261207T100000', 'SUMMARY:Standup', 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=6', 'EXDATE:20261209T100000'),
    vev('UID:w', 'RECURRENCE-ID:20261214T100000', 'DTSTART:20261214T160000', 'SUMMARY:Standup moved')
  ), day('2026-12-07'), day('2027-03-01'));
  const dates = out.map((e) => `${e.date} ${e.time} ${e.title}`).sort();
  // 12/07, (12/09 excluded), 12/14 replaced by override, 12/16, 12/21, 12/23 = 5 regular-or-moved
  assert.deepEqual(dates, ['2026-12-07 10:00 Standup', '2026-12-14 16:00 Standup moved', '2026-12-16 10:00 Standup', '2026-12-21 10:00 Standup', '2026-12-23 10:00 Standup']);
});

test('monthly nth weekday and window limit', () => {
  const out = parseIcal(ics(vev('UID:m', 'DTSTART:20261203T090000', 'SUMMARY:Sync', 'RRULE:FREQ=MONTHLY;BYDAY=1TH')), day('2026-12-09'), day('2027-03-01'));
  assert.deepEqual(out.map((e) => e.date), ['2027-01-07', '2027-02-04']);
});

test('merge adds, updates and removes upcoming imports but keeps user links and other events', () => {
  const mine = { id: 'ev_9', title: 'Mine', date: '2026-12-10' };
  const oldKeep = { id: 'ical_1', src: 'ical', title: 'Old name', date: '2026-12-12', time: '', notes: '', jobId: 'j1' };
  const gone = { id: 'ical_2', src: 'ical', title: 'Deleted in Apple', date: '2026-12-13', time: '', notes: '' };
  const past = { id: 'ical_3', src: 'ical', title: 'Past', date: '2026-12-01', time: '', notes: '' };
  const r = mergeImportedEvents([mine, oldKeep, gone, past], [
    { id: 'ical_1', src: 'ical', title: 'New name', date: '2026-12-12', time: '', notes: '' },
    { id: 'ical_4', src: 'ical', title: 'New', date: '2026-12-14', time: '', notes: '' }
  ], '2026-12-09', '2027-04-01');
  assert.deepEqual([r.added, r.updated, r.removed], [1, 1, 1]);
  assert.equal(r.events.find((e) => e.id === 'ical_1').jobId, 'j1');
  assert.ok(r.events.find((e) => e.id === 'ev_9') && r.events.find((e) => e.id === 'ical_3'));
  assert.equal(r.events.find((e) => e.id === 'ical_2'), undefined);
});

test('feed token accepts its own link and rejects tampering or a rotated link', async () => {
  const users = { 'user-1234567': { id: 'user-1234567', meta: '{}' } };
  const env = { JWT_SECRET: 's3cret', DB: { prepare: () => ({ bind: (id) => ({ first: async () => users[id] || null }) }) } };
  const sig = await calSignature(env, users['user-1234567']);
  assert.ok(await checkCalToken(env, `user-1234567.${sig}.ics`));
  assert.equal(await checkCalToken(env, `user-1234567.${'a'.repeat(32)}.ics`), null);
  users['user-1234567'].meta = '{"calRev":1}';
  assert.equal(await checkCalToken(env, `user-1234567.${sig}.ics`), null);
});
