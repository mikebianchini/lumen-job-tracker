#!/usr/bin/env node
// Fails if the three version sources disagree. A mismatch makes the app show a
// permanent (false) "update available" notice. Run before every release:
//   node scripts/check-version.js
const fs = require('fs');
const html = fs.readFileSync('index.html', 'utf8');
const sw = fs.readFileSync('sw.js', 'utf8');
const cl = JSON.parse(fs.readFileSync('changelog.json', 'utf8'));
const num = (v) => parseInt(String(v).replace(/\D/g, ''), 10) || 0;

const app = (html.match(/const APP_VERSION = '(v\d+)'/) || [])[1];
const appDate = (html.match(/const APP_VERSION_DATE = '([\d-]+)'/) || [])[1];
const cache = (sw.match(/CACHE_NAME = 'lumen-(v\d+)'/) || [])[1];
const top = [...cl.releases].sort((a, b) => num(b.version) - num(a.version))[0];

const problems = [];
if (!app) problems.push('APP_VERSION not found in index.html');
if (!cache) problems.push('CACHE_NAME not found in sw.js');
if (app && cache && app !== cache) problems.push(`index.html ${app} != sw.js ${cache}`);
if (app && top.version !== app) problems.push(`index.html ${app} != changelog.json newest ${top.version}`);
if (cl.latest && cl.latest !== top.version) problems.push(`changelog.json "latest" ${cl.latest} != newest release ${top.version}`);
if (appDate && top.date !== appDate) problems.push(`APP_VERSION_DATE ${appDate} != changelog.json date ${top.date}`);
if (problems.length) { console.error('Version check FAILED:\n - ' + problems.join('\n - ')); process.exit(1); }
console.log(`Version check OK: ${app} (${appDate})`);
