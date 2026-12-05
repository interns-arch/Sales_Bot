#!/usr/bin/env node
'use strict';
// A SALES AGENT OPENING AN ACCOUNT: A SHOP PHOTO IS ENOUGH, THE BOARD IS NOT ASKED FOR (founder, 5 Dec). A customer
// registering themselves is still asked for the board. Offline: the shop-photo reader is stubbed.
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

(async () => {
  // Agent.
  const A = AGENT + '@cloud';
  let f = openAtPhoto(A, AGENT);
  ok(Boolean(f.answers.createdByPhone), 'the form knows a sales agent opened it');
  const q = cc.FIELDS.find((x) => x.key === 'shopPhoto');
  ok(!/board/i.test(q.askAgent[1]), 'the agent is asked for a shop photo, no board in the question', q.askAgent);
  let r = await cc.answer(A, photo(A, 'NOBOARD1'), '', t);
  ok(!/Board nahi dikh/.test(r.reply || '') && cc.pending(A) && cc.pending(A).answers.shopPhoto, 'agent: a shop photo with no board is taken at once', r.reply);
  ok(!(cc.pending(A) && cc.pending(A).answers.photoNote), '...and not marked "no signboard"', cc.pending(A) && cc.pending(A).answers.photoNote);
  f = openAtPhoto(A, AGENT);
  r = await cc.answer(A, photo(A, 'SELFIE1'), '', t);
  ok(/shop ki photo nahi lag rahi/i.test(r.reply) && !/board/i.test(r.reply), 'agent: not a shop at all — still asked again, without the board', r.reply);
  r = await cc.answer(A, { chatId: A, from: AGENT, body: 'photo nahi hai' }, 'photo nahi hai', t);
  ok(/zaroori/.test(r.reply || '') && !/board/i.test(r.reply || ''), 'agent: "photo nahi hai" — the photo is still required, no board asked', r.reply);
  cc.cancel ? cc.cancel(A) : null;

  // Customer registering themselves.
  const C = '919811000555@cloud';
  openAtPhoto(C, '919811000555');
  r = await cc.answer(C, photo(C, 'NOBOARD2'), '', t);
  ok(/Board nahi dikh/.test(r.reply || ''), 'customer: no board — asked once more, as before', r.reply);

  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
