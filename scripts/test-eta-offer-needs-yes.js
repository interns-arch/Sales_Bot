#!/usr/bin/env node
'use strict';
// AN ADVANCE ORDER IS BOOKED ONLY ON THEIR YES (4 Dec, live: Kalra Motors' part photo with "2pc" booked advance
// order 4898 through the agent's eta_offer "accept"). The reply reader is stubbed; nothing is sent, nothing booked.
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-eta-yes-'));
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN']) process.env[k] = '';

const advanceOrders = require('../src/core/advanceOrders');
const rr = require('../src/core/replyReader');
const reads = { 'haan book kar do': 'yes', '2pc': 'new', 'nahi': 'no' };
rr.readFormReply = async ({ reply }) => (reads[reply] === 'new' ? { intent: 'new' } : { intent: 'answer', value: reads[reply] || 'new' });
const { etaOffer } = require('../src/agent/tools/advance');

let fails = 0;
const check = (n, ok, d) => { console.log((ok ? '  PASS ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(d).slice(0, 300))); if (!ok) fails++; };
const chat = 'wag-1@whapi';
let booked = 0;
const bot = { etaOfferAnswered: async (c, yes) => { if (yes) booked++; return yes ? { booked: true, orderNo: '4898', offer: offer() } : { declined: true }; } };
const offer = () => ({ orderId: 'ORD-1', etaDate: '2026-12-10', lines: [{ partNo: '11620M55RA0', qty: 4, etaDate: '2026-12-10' }], askedAt: Date.now(), to: chat });
const run = (message) => { advanceOrders._offers.set(chat, offer()); return etaOffer.invoke({ action: 'accept' }, { configurable: { chatId: chat, phone: '919910561996', bot, message } }).then(JSON.parse); };

(async () => {
  let r = await run({ chatId: chat, from: '919910561996', body: '2pc', hasMedia: true, mediaType: 'image' });
  check('a part photo with "2pc": nothing booked', r.booked === false && r.notAYes && booked === 0, r);
  r = await run({ chatId: chat, from: '919910561996', body: '2pc' });
  check('"2pc" typed: nothing booked', r.booked === false && booked === 0, r);
  r = await run(null);
  check('no message: nothing booked', r.booked === false && booked === 0, r);
  r = await run({ chatId: chat, from: '919910561996', body: 'haan book kar do' });
  check('a clear yes: booked', r.booked === true && booked === 1, r);
  r = await run({ chatId: chat, from: '919910561996', body: '', buttonId: 'yes' });
  check('the yes button: booked', r.booked === true && booked === 2, r);
  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(SCRATCH, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
