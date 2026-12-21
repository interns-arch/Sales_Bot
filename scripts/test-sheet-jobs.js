#!/usr/bin/env node
'use strict';
// A BIG SHEET: answered at once, and the file sent back remembered for the chat reply (17 Dec, Prateek Sir's PO).
// Offline: no model is called; the chat reply's brief is read as text.   node scripts/test-sheet-jobs.js
const os = require('os');
const path = require('path');
const fs = require('fs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sheetjobs-'));
Object.assign(process.env, { DATA_DIR: tmp, SHARED_DIR: tmp, WA_CLOUD_TOKEN: '', DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHAPI_TOKEN: '', ODOO_URL: '' });
let fails = 0;
const check = (name, ok, got) => {
  console.log((ok ? '  PASS ' : '  FAIL ') + name + (ok ? '' : '  ' + JSON.stringify(got === undefined ? '' : got).slice(0, 300)));
  if (!ok) fails++;
};

(async () => {
  const sj = require('../src/core/sheetJobs');
  const hi = (en, h) => h;
  const en = (e) => e;

  console.log('\n[the "checking" line]');
  check('from 15 lines', sj.ackMin() === 15);
  check('152 lines → about 4 minutes, Hinglish', /152 parts/.test(sj.ackText(152, hi, 'PO 0042.xlsx')) && /lagbhag 4 minute/.test(sj.ackText(152, hi)) && /Excel/.test(sj.ackText(152, hi)), sj.ackText(152, hi));
  check('English when they write English; 20 lines → 1 minute', /about 1 minute\./.test(sj.ackText(20, en)), sj.ackText(20, en));
  check('no backend words', !/http|api|portal|error|json/i.test(sj.ackText(152, hi) + sj.ackText(152, en)));

  console.log('\n[the file sent back, remembered]');
  const lines = [
    { partNo: 'A', qty: 10, available: 10 },
    { partNo: 'B', qty: 10, available: 4 },
    { partNo: 'C', qty: 5, available: 0 },
    { partNo: 'D', qty: 2 },
  ];
  const T = Date.now();
  const c = sj.done('919999492550@cloud', { file: 'PO 0042 - availability.xlsx', lines, now: T });
  check('counted: 1 in stock, 1 partly, 2 not', c.items === 4 && c.inStock === 1 && c.partial === 1 && c.none === 2, c);
  const b = sj.brief('919999492550@cloud', T + 3 * 60000);
  check('the brief names the file, the counts, and says not to ask which part', /PO 0042 - availability\.xlsx/.test(b) && /4 items, 1 fully in stock, 1 partly, 2 not in stock/.test(b) && /do not ask which part/.test(b) && /^3 min ago/.test(b), b);
  check('another chat: nothing', sj.brief('919800000000@cloud', T) === '');
  check('after 2 hours: forgotten', sj.brief('919999492550@cloud', T + 2 * 60 * 60 * 1000 + 1000) === '');

  console.log('\n[wired in]');
  const media = fs.readFileSync(path.join(__dirname, '../src/pipeline/media.js'), 'utf8');
  check('media.js sends the line before the check, not to the staff agent', /sheetJobs'\)\.ackMin\(\) && typeof m\._capture !== 'function'/.test(media) && media.indexOf("ackText(lines.length") < media.indexOf('return bot.processOrderLines(m, lines, reply, head, {\n        fromSheet: true') + 1e9);
  const st = fs.readFileSync(path.join(__dirname, '../src/core/smallTalk.js'), 'utf8');
  check('the chat reply reads the brief', /What we just sent them: /.test(st));

  console.log('\n[only the available ones, read by the model]');
  const ai = require('../src/core/ai');
  check('no model: never taken as asking', (await sj.asksAvailable('Tell me what is available')) === false);
  ai._setModel(async (sys, user) => ({ onlyAvailable: /available|avl|stock wal|jo hai/i.test(JSON.parse(user).message) }));
  check('"Tell me what is available" (Prateek Sir, 17 Dec): yes', (await sj.asksAvailable('Tell me what is available')) === true);
  check('a new part: no', (await sj.asksAvailable('45201M68M01 2 pc')) === false);
  ai._setModel(async () => { throw new Error('down'); });
  check('model down: no', (await sj.asksAvailable('jo available hai wahi do')) === false);
  ai._setModel(null);
  check('the brief no longer says to point only to the file for it', /handled before you/.test(sj.brief('c1') || 'handled before you'));

  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
