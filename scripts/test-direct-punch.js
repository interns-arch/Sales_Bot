#!/usr/bin/env node
'use strict';
// KALRA MOTORS: THEIR "OK" PUNCHES, NO DRAFT SO (founder, 5 Dec; core/cartDraft.directPunch). Only that group.
//   node scripts/test-direct-punch.js
const os = require('os');
const path = require('path');
const fs = require('fs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'directpunch-'));
Object.assign(process.env, { DATA_DIR: tmp, SHARED_DIR: tmp, WA_CLOUD_TOKEN: '', DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHAPI_TOKEN: '', CONVERSATION_LIVE: 'decide' });
delete process.env.DIRECT_PUNCH_GROUPS;
let fails = 0;
const check = (name, ok, got) => { console.log((ok ? '  PASS ' : '  FAIL ') + name + (ok ? '' : '  ' + JSON.stringify(got || '').slice(0, 200))); if (!ok) fails++; };

(async () => {
  const cartDraft = require('../src/core/cartDraft');
  const KALRA = 'wag-120363022034790269@whapi';
  const OTHER = 'wag-120363425838938126@whapi';
  const order = { id: 'ORD-T1', lines: [{ partNo: '55210M79G10', qty: 8, available: 8, rate: 216 }] };
  check('Kalra group is a direct-punch group', cartDraft.directPunch(KALRA));
  check('...by its id in any form', cartDraft.directPunch('120363022034790269@g.us'));
  check('another group is not', !cartDraft.directPunch(OTHER));
  check('a customer number is not', !cartDraft.directPunch('919910561996@cloud'));
  check('Kalra: the cart counts as seen, no draft first', cartDraft.seen(KALRA, order));
  check('another group: draft first, as before', !cartDraft.seen(OTHER, order));
  check('Kalra: their message answers it', cartDraft.answeredAfter(KALRA, { receivedAt: 1 }));
  const src = fs.readFileSync(path.join(__dirname, '../src/agent/tools/orders.js'), 'utf8');
  check('confirm_order skips the draft in a direct-punch group', /!cartDraft\.directPunch\(ctxNow\.chatId\) && \(answer !== 'yes'/.test(src));
  check('...and still runs the punch check', /punchCheck'\)\.check/.test(src));

  // The swipe hold: Kalra's short "Ok" onto our person's message, with a cart open, goes to the bot.
  const live = require('../src/core/convo/live');
  const gc = require('../src/core/groupCustomer');
  Object.assign(gc, { get: () => ({ buyerId: 265, name: 'Kalra Motors' }), isInternal: () => false, isStaffNumber: () => false, addressedToBot: () => false });
  const orders = require('../src/core/orders');
  const realFind = orders.findDraft;
  const held = [];
  const repo = { holdMessage: async (x) => (held.push(x), true), messageById: async () => ({ dir: 'in', sender_kind: 'staff', sender_name: 'Cartrend', at: new Date() }) };
  const msg = (chatId, body, id) => ({ chatId, whapiGroup: chatId.replace(/\D/g, ''), contextId: 'q1', id, from: '919910561996', body });
  if (!live.isLive('decide')) console.log('  (Step 9 off here: hold checks skipped)');
  else {
    orders.findDraft = (c) => (c === KALRA || c === OTHER ? order : null);
    check('Kalra: "Ok" swiped on our person, cart open -> the bot answers', (await live.holdForDecision(msg(KALRA, 'Ok', 'a1'), { repo })) === false && !held.length, held);
    check('another group: still held for our person', (await live.holdForDecision(msg(OTHER, 'Ok', 'a2'), { repo })) === true);
    orders.findDraft = () => null;
    check('Kalra with no cart open: held, as before', (await live.holdForDecision(msg(KALRA, 'Ok', 'a3'), { repo })) === true);
    orders.findDraft = realFind;
  }
  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
