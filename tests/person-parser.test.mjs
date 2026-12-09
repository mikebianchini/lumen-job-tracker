// Run with: node --test tests/person-parser.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const body = html.split('/* @person-parser:start */')[1].split('/* @person-parser:end */')[0];
const ROLES = ['Recruiter', 'Hiring Manager', 'Referral', 'Peer / Coffee Chat'];
// Date parsing lives elsewhere in the app; stub it so this tests only the person parsing.
const dates = (t) => ({ due: /next tuesday/i.test(t) ? '2026-12-15' : /next week/i.test(t) ? '2026-12-14' : '', time: /at 9\b/i.test(t) ? '09:00' : '' });
const { parsePersonText, looksLikePerson } = new Function('PEOPLE_ROLES', 'parseQuickTask', `${body}; return { parsePersonText, looksLikePerson };`)(ROLES, dates);

test('parses name, title, company and follow-up', () => {
  const p = parsePersonText('Met Sarah Chen, recruiter at Stripe, follow up next week');
  assert.equal(p.name, 'Sarah Chen');
  assert.equal(p.title, 'Recruiter');
  assert.equal(p.company, 'Stripe');
  assert.equal(p.roleType, 'Recruiter');
  assert.equal(p.followUp, '2026-12-14');
});
test('handles lowercase input', () => {
  const p = parsePersonText('met sarah chen recruiter at stripe');
  assert.deepEqual([p.name, p.title, p.company], ['Sarah Chen', 'Recruiter', 'Stripe']);
});
test('keeps "of" inside the title and picks up email and phone', () => {
  const p = parsePersonText('Maria Gonzalez - Director of Engineering at Notion, maria@notion.so, 415-555-0123');
  assert.equal(p.title, 'Director of Engineering');
  assert.equal(p.company, 'Notion');
  assert.equal(p.email, 'maria@notion.so');
  assert.equal(p.phone, '415-555-0123');
});
test('only treats person-style sentences as people', () => {
  assert.equal(looksLikePerson('Met Sarah Chen at Stripe'), true);
  assert.equal(looksLikePerson('Call Maya tomorrow'), false);
  assert.equal(looksLikePerson('Meeting with Stripe Friday at 10am'), false);
  assert.equal(looksLikePerson('Email Sam sam@x.com'), false);
});

test('handles a lowercase, multi-sentence note', () => {
  const p = parsePersonText("Met the edge at the rock conference. I'm going to have coffee with him next tuesday at 9 at rock cafe");
  assert.equal(p.name, 'The Edge');
  assert.equal(p.company, '', 'a conference is where you met, not an employer');
  assert.equal(p.title, '');
  assert.equal(p.followUp, '2026-12-15');
  assert.equal(p.followUpTime, '09:00');
  assert.match(p.note, /Met at the rock conference/);
  assert.match(p.note, /coffee with him/);
});
test('keeps a long sentence out of the company', () => {
  const p = parsePersonText('Met Sam Lee at Acme. He wants to talk about the design role.');
  assert.equal(p.company, 'Acme');
  assert.equal(p.note, 'He wants to talk about the design role');
});
test('picks up a LinkedIn link, with or without https', () => {
  assert.equal(parsePersonText('Met Ana Cruz at Figma linkedin.com/in/anacruz').linkedin, 'https://linkedin.com/in/anacruz');
  assert.equal(parsePersonText('Met Ana Cruz https://www.linkedin.com/in/anacruz/').linkedin, 'https://www.linkedin.com/in/anacruz/');
});
