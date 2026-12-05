#!/usr/bin/env node
'use strict';
// A SALES AGENT OPENING AN ACCOUNT: THE SHOP BOARD IS REQUIRED (founder, 5 Dec). "Board nahi hai" sends the agent's
// account approver an OK / NO: OK carries the form on where it stopped (the photo taken, no board asked), NO stops it.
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

  // 2. "board nahi hai": to the approver, the form waits.
  r = await cc.answer(A, text(A, 'sir board nhi hai shop pe'), 'sir board nhi hai shop pe', t);
  ok(/NO_BOARD/.test(lastStep), 'the reader is told what a "no board" answer means');
  ok(r && r.review && r.form.answers.kind === 'board-review' && /board nahi hai/i.test(r.reply), 'agent says no board — sent for the approver', r && r.reply);
  ok(r.photo && r.photo.b64 === 'NOBOARD2', '...with the last photo the agent sent', r.photo);
  const rid = r.form.answers.requestId;
  const sum = cc.summary(r.form, t);
  ok(/board nahi hai — OK chahiye/i.test(sum) && sum.includes(rid) && /Test Agent/.test(sum) && /OK|NO/.test(sum), 'the approver reads who, which shop, and OK / NO', sum);
  cc.park(r.form);
  ok(!cc.pending(A), 'the form waits (closed in the chat) until the decision');
  const req = cc.parked(rid);
  ok(req && req.snap && req.answers.kind === 'board-review', 'the whole form is kept with the request');

  // 3. OK: the form goes on where it stopped, the photo taken, no board asked.
  const next = cc.resumeAfterBoard(req, 'Arun Sir', t);
  f = cc.pending(A);
  ok(f && f.boardOk && f.answers.shopPhoto && /OK by Arun Sir/.test(f.answers.photoNote || ''), 'OK: the form is open again with the photo taken and the OK noted', f && f.answers);
  ok(f && cc.FIELDS[f.idx].key !== 'shopPhoto' && typeof next === 'string' && next.length > 0, '...at the next question', next);
  ok(f.answers.name === 'TEST MOTORS' && f.answers.gstNo === '07AAAAA0000A1Z5' && !f.answers.kind && !f.answers.requestId, '...with everything filled before kept', f.answers);
  cc.cancel ? cc.cancel(A) : null;

  // 3b. OK with no photo sent: the photo is asked, without the board.
  f = openAtPhoto(A, AGENT);
  r = await cc.answer(A, text(A, 'board nahi hai'), 'board nahi hai', t);
  ok(r && r.review && !r.photo, 'no board, no photo yet: sent for the approver all the same');
  cc.park(r.form);
  const ask = cc.resumeAfterBoard(cc.parked(r.form.answers.requestId), 'Arun Sir', t);
  ok(/board ki zarurat nahi/i.test(ask || ''), 'OK: the shop photo is asked, no board', ask);
  r = await cc.answer(A, photo(A, 'NOBOARD3'), '', t);
  ok(cc.pending(A) && cc.pending(A).answers.shopPhoto, '...and a photo without a board is taken now', r && r.reply);
  cc.cancel ? cc.cancel(A) : null;

  // 4. A board in the photo: taken at once, as ever.
  f = openAtPhoto(A, AGENT);
  r = await cc.answer(A, photo(A, 'BOARD1'), '', t);
  ok(cc.pending(A) && cc.pending(A).answers.shopPhoto, 'agent: a photo with the board is taken at once', r && r.reply);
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
