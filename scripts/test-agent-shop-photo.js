#!/usr/bin/env node
'use strict';
// A SALES AGENT OPENING AN ACCOUNT: THE SHOP BOARD (founder, 8 Dec, like no GST). A photo with the board is "With Shop
// Board"; "board nahi hai" is "Without Shop Board" and the rest of the form is asked — one approval at the end.
// NO_BOARD_EARLY_APPROVAL=true restores 5 Dec's approver-first OK / NO.
// A customer registering themselves is asked for the board as before. Offline: the photo and reply readers are stubbed.
//   node scripts/test-agent-shop-photo.js
const os = require('os');
const path = require('path');
const fs = require('fs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentshop-'));
Object.assign(process.env, { DATA_DIR: tmp, SHARED_DIR: tmp, WA_CLOUD_TOKEN: '', DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHAPI_TOKEN: '' });
const R = path.join(__dirname, '..', 'src') + '/';
const config = require(R + 'config');
const AGENT = '919000000777';
config.creation.team = { ...(config.creation.team || {}), [AGENT]: 'Test Agent' };
const ai = require(R + 'core/ai');
ai.readShopPhoto = async (b64) => (b64.startsWith('NOBOARD') ? { isShop: true, hasBanner: false } : b64.startsWith('SELFIE') ? { isShop: false, hasBanner: false } : { isShop: true, hasBanner: true, bannerText: 'Shop' });
// The reply reader: "board nahi hai" (any words) is NO_BOARD — the model's job; stubbed here.
const rr = require(R + 'core/replyReader');
let lastStep = '';
rr.readFormReply = async ({ reply, step }) => {
  lastStep = step;
  return /board/i.test(reply) && /nahi|nhi|no\b/i.test(reply) && /NO_BOARD/.test(step) ? { intent: 'answer', value: 'NO_BOARD' } : /photo nahi/i.test(reply) ? { intent: 'skip' } : null;
};
const cc = require(R + 'core/customerCreate');

let fails = 0;
const ok = (c, name, extra) => { console.log((c ? '  PASS ' : '  FAIL ') + name + (c ? '' : '  ' + JSON.stringify(extra || '').slice(0, 300))); if (!c) fails++; };
const t = (en, hi) => hi;

function openAtPhoto(chatId, phone) {
  cc.start(chatId, phone, t);
  const f = cc.pending(chatId);
  Object.assign(f.answers, { phone: '919811000123', gstNo: '07AAAAA0000A1Z5', gstVerified: true, name: 'TEST MOTORS', address: 'Karol Bagh', city: 'Delhi', state: 'Delhi', pin: '110005' });
  f.idx = cc.FIELDS.findIndex((x) => x.key === 'shopPhoto');
  return f;
}
const photo = (chatId, b64) => ({ chatId, from: chatId.replace(/@.*/, ''), body: '', hasMedia: true, mediaType: 'image', mediaBase64: b64, mediaMime: 'image/jpeg' });
const text = (chatId, body) => ({ chatId, from: chatId.replace(/@.*/, ''), body, mediaType: 'text' });

(async () => {
  const A = AGENT + '@cloud';
  let f = openAtPhoto(A, AGENT);
  ok(Boolean(f.answers.createdByPhone), 'the form knows a sales agent opened it');
  ok(cc.boardRequired(f), 'an agent owes a board');
  const q = cc.FIELDS.find((x) => x.key === 'shopPhoto');
  ok(/board/i.test(q.askAgent[1]) && /board nahi hai to bata/i.test(q.askAgent[1]), 'the agent is asked for the board, and told to say if there is none', q.askAgent);

  // 1. A shop photo with no board: kept, asked again — never taken.
  let r = await cc.answer(A, photo(A, 'NOBOARD1'), '', t);
  ok(/board nahi dikh/i.test(r.reply || '') && cc.pending(A) && !cc.pending(A).answers.shopPhoto, 'agent: no board in the photo — asked again, not taken', r.reply);
  r = await cc.answer(A, photo(A, 'NOBOARD2'), '', t);
  ok(/board nahi dikh/i.test(r.reply || '') && !cc.pending(A).answers.shopPhoto, '...every time, not let through after two tries', r.reply);

  // 2. "board nahi hai" (founder, 8 Dec — like no GST): marked Without Shop Board, NOT sent for approval; the form
  //    carries on with the last photo taken as the shop photo.
  r = await cc.answer(A, text(A, 'sir board nhi hai shop pe'), 'sir board nhi hai shop pe', t);
  ok(/NO_BOARD/.test(lastStep), 'the reader is told what a "no board" answer means');
  f = cc.pending(A);
  ok(r && !r.review && !r.done && f && f.answers.shopBoard === 'Without Shop Board', 'agent says no board — Without Shop Board, no approval yet', r && r.reply);
  ok(/Without Shop Board/.test(r.reply) && /Baaki form/.test(r.reply), '...told the rest of the form follows', r.reply);
  ok(f.answers.shopPhoto && f.answers.shopPhoto.bytes === 'NOBOARD2'.length && cc.FIELDS[f.idx].key !== 'shopPhoto', '...the last photo taken, on to the next question', f.answers);
  ok(f.boardOk && !cc.boardRequired(f) && !f.answers.kind && !f.answers.requestId, '...the board not asked again, no request made', f.answers);
  f.answers.requestId = 'WA-TEST1';
  let sum = cc.summary(f, t);
  ok(/WITHOUT SHOP BOARD/.test(sum) && /Shop board: Without Shop Board/.test(sum) && /New customer/.test(sum), 'the one approval at the end says Without Shop Board', sum);
  delete f.answers.requestId;
  cc.cancel ? cc.cancel(A) : null;

  // 3. "board nahi hai" with no photo sent yet: the shop photo is asked, without the board, then taken.
  f = openAtPhoto(A, AGENT);
  r = await cc.answer(A, text(A, 'board nahi hai'), 'board nahi hai', t);
  ok(r && !r.review && /board ki zarurat nahi/i.test(r.reply || ''), 'no board, no photo: the shop photo asked, no board needed', r && r.reply);
  r = await cc.answer(A, photo(A, 'NOBOARD3'), '', t);
  f = cc.pending(A);
  ok(f && f.answers.shopPhoto && f.answers.shopBoard === 'Without Shop Board', '...and a photo without a board is taken, still Without Shop Board', f && f.answers);
  cc.cancel ? cc.cancel(A) : null;

  // 3b. NO_BOARD_EARLY_APPROVAL=true restores the approver first (5 Dec).
  process.env.NO_BOARD_EARLY_APPROVAL = 'true';
  f = openAtPhoto(A, AGENT);
  r = await cc.answer(A, text(A, 'board nahi hai'), 'board nahi hai', t);
  ok(r && r.review && r.form.answers.kind === 'board-review', 'switch on: sent for the approver first, as before', r && r.reply);
  cc.park(r.form);
  const ask = cc.resumeAfterBoard(cc.parked(r.form.answers.requestId), 'Arun Sir', t);
  ok(/board ki zarurat nahi/i.test(ask || ''), '...OK: the shop photo is asked, no board', ask);
  delete process.env.NO_BOARD_EARLY_APPROVAL;
  cc.cancel ? cc.cancel(A) : null;

  // 4. A board in the photo: taken at once, as ever.
  f = openAtPhoto(A, AGENT);
  r = await cc.answer(A, photo(A, 'BOARD1'), '', t);
  ok(cc.pending(A) && cc.pending(A).answers.shopPhoto && cc.pending(A).answers.shopBoard === 'With Shop Board', 'agent: a photo with the board is taken at once, With Shop Board', r && r.reply);
  cc.cancel ? cc.cancel(A) : null;

  // 5. Not a shop: asked again.
  f = openAtPhoto(A, AGENT);
  r = await cc.answer(A, photo(A, 'SELFIE1'), '', t);
  ok(/shop ki photo nahi lag rahi/i.test(r.reply), 'agent: not a shop at all — asked again', r.reply);
  cc.cancel ? cc.cancel(A) : null;

  // 6. A customer registering themselves: as before.
  const C = '919811000555@cloud';
  openAtPhoto(C, '919811000555');
  ok(!cc.boardRequired(cc.pending(C)), 'a customer is not on the agent rule');
  r = await cc.answer(C, photo(C, 'NOBOARD4'), '', t);
  ok(/Board nahi dikh/.test(r.reply || ''), 'customer: no board — asked once more, as before', r.reply);

  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
