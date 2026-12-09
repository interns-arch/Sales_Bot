#!/usr/bin/env node
'use strict';
// "SKIP" / "KUCH NAHI" AT THE AGENT'S SUMMARY SENDS IT (founder, 9 Dec; live, Anil, Kamla motors: "Skip" at "Approval ke
// liye bhej dun?" was read as no, and "kaunsi detail badalni hai?" had no way out but naming a detail).
// Offline: the reply reader (the model) is stubbed with what it is told to answer.
//   node scripts/test-summary-skip.js
const os = require('os');
const path = require('path');
const fs = require('fs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sumskip-'));
Object.assign(process.env, { DATA_DIR: tmp, SHARED_DIR: tmp, WA_CLOUD_TOKEN: '', DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHAPI_TOKEN: '', PHONE_OTP: 'off' });
const R = path.join(__dirname, '..', 'src') + '/';
const config = require(R + 'config');
const AGENT = '919000000777';
config.creation.team = { ...(config.creation.team || {}), [AGENT]: 'Test Agent' };
const rr = require(R + 'core/replyReader');
let next = null; // what the model says to the next reply
const steps = [];
rr.readFormReply = async ({ step }) => (steps.push(step), next);
const cc = require(R + 'core/customerCreate');

let fails = 0;
const ok = (c, name, extra) => { console.log((c ? '  PASS ' : '  FAIL ') + name + (c ? '' : '  ' + JSON.stringify(extra === undefined ? '' : extra).slice(0, 300))); if (!c) fails++; };
const t = (en, hi) => hi;
const A = AGENT + '@cloud';
const text = (body) => ({ chatId: A, from: AGENT, body, mediaType: 'text' });

function atSummary() {
  cc.start(A, AGENT, t);
  const f = cc.pending(A);
  Object.assign(f.answers, { phone: '919811727221', name: 'Kamla motors', businessType: 'mechanic', contactPerson: 'Dheeraj', contactPhone: '919811727221', email: 'd@example.test', address: 'Kishan Kunj', city: 'Delhi', state: 'Delhi', pin: '110094', shopPhoto: { mime: 'image/jpeg', bytes: 3 }, lat: 28.6, lng: 77.2, creditLimit: 100000, collectionDays: 30, gstVerified: false, gstProblem: 'no-gst', shopBoard: 'Without Shop Board' });
  f.gstWaived = true;
  f.boardOk = true;
  f.idx = cc.FIELDS.length;
  f.summaryAsk = true;
  return f;
}

(async () => {
  // 1. "kuch nahi" at the summary, read as skip -> sent.
  atSummary();
  next = { intent: 'skip' };
  let r = await cc.answer(A, text('kuch nahi'), 'kuch nahi', t);
  ok(r && r.done && r.form.answers.requestId, '"kuch nahi" at the summary sends it for approval', r && r.reply);
  ok(/skip/.test(steps[steps.length - 1]) && /kuch nahi/.test(steps[steps.length - 1]), 'the reader is told skip / kuch nahi mean send', steps[steps.length - 1]);

  // 2. No model: "skip" still sends.
  atSummary();
  next = null;
  r = await cc.answer(A, text('skip'), 'skip', t);
  ok(r && r.done && r.form.answers.requestId, 'no model: "skip" sends it', r && r.reply);

  // 2b. The live case: the model reads "Skip" as a no — it is sent all the same.
  atSummary();
  next = { intent: 'answer', value: 'no' };
  r = await cc.answer(A, text('Skip'), 'Skip', t);
  ok(r && r.done && r.form.answers.requestId, 'the model reads "Skip" as no: sent all the same', r && r.reply);

  // 3. Read as no -> which detail? -> "kuch nahi" (NONE) -> sent.
  atSummary();
  next = { intent: 'answer', value: 'no' };
  r = await cc.answer(A, text('nahi'), 'nahi', t);
  ok(/kaunsi detail badalni/i.test(r.reply || ''), 'a real no asks which detail', r && r.reply);
  next = { intent: 'answer', value: 'NONE' };
  r = await cc.answer(A, text('kuch nahi'), 'kuch nahi', t);
  ok(r && r.done && r.form.answers.requestId, '"kuch nahi" at which-detail sends it', r && r.reply);
  ok(/NONE/.test(steps[steps.length - 1]), 'the reader is told NONE is an answer there', steps[steps.length - 1]);

  // 4. "skip" at which-detail, read as skip -> sent.
  atSummary();
  next = { intent: 'answer', value: 'no' };
  await cc.answer(A, text('no'), 'no', t);
  next = { intent: 'skip' };
  r = await cc.answer(A, text('Skip'), 'Skip', t);
  ok(r && r.done && r.form.answers.requestId, '"Skip" at which-detail sends it', r && r.reply);

  // 5. A detail named still opens that question.
  atSummary();
  next = { intent: 'answer', value: 'no' };
  await cc.answer(A, text('no'), 'no', t);
  next = { intent: 'answer', value: 'email' };
  r = await cc.answer(A, text('email'), 'email', t);
  ok(r && !r.done && /email/i.test(r.reply || '') && cc.pending(A) && cc.FIELDS[cc.pending(A).idx].key === 'email', 'naming a detail still asks it again', r && r.reply);

  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
