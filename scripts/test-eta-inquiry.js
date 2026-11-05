#!/usr/bin/env node
'use strict';
// AN INQUIRY FOR A PART NOT IN STOCK -> AN ADVANCE ORDER ON THE DEALER PORTAL,
// ON THEIR YES (founder, 31 Oct: never ProcureHub). Offline.
//   node scripts/test-eta-inquiry.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = path.join(os.tmpdir(), 'autoflow-etainq-' + process.pid);
fs.mkdirSync(scratch, { recursive: true });
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
Object.assign(process.env, { ADVANCE_ASK_FIRST: 'true', DATA_DIR: scratch, SHARED_DIR: scratch, DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '' });

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass++;
    console.log('  PASS ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail).slice(0, 300) : ''));
  }
};

const ei = require('../src/core/etaInquiry');
let asked = null;
const sent = [];
const queued = [];
const bot = { transport: { sendToChat: async (c, t) => (sent.push(t), 'w') }, recordOutgoing() {}, afterReply: (c, fn) => queued.push(fn), bookAdvanceNow: async (order, res, so, customerChat) => ((asked = { order, res, so, customerChat }), { booked: true, orderNo: 'ADV-77' }) };
const customer = { buyerId: 5, name: 'Test Motors' };
const lines = [
  { partNo: 'AA1', item: 'AA1', qty: 2, available: 2, source: 'portal' },
  { partNo: 'BB2', item: 'BB2', qty: 3, available: 1, source: 'partial' },
  { partNo: 'CC3', item: 'CC3', qty: 1, available: 0, source: 'unavailable' },
  { partNo: 'X', source: 'unidentified' },
];

(async () => {
  const r = ei.offer(bot, { chatId: 'c1', customer, lines });
  check('only the parts not in stock (or short) are asked about, at what is missing', r && JSON.stringify(r.lines.map((l) => l.partNo + 'x' + l.qty)) === '["BB2x2","CC3x1"]', r && r.lines);
  check('...the question waits until after the reply', sent.length === 0 && queued.length === 1);
  await queued.shift()();
  check('...then goes as its own message: book them as an advance order? — never purchase, a vendor or a rate', /advance order mein book|book them as an advance order/i.test(sent[0] || '') && !/purchase|vendor|rate/i.test(sent[0] || ''), sent[0]);
  check('the same parts are not asked about twice in a day', ei.offer(bot, { chatId: 'c1', customer, lines }) === null);
  const a = await ei.accept(bot, 'c1');
  check('their yes books the advance order on the portal, for that customer', a && a.booked && a.orderNo === 'ADV-77' && asked.order.portalCustomer.buyerId === 5 && JSON.stringify(asked.res.skipped.map((x) => x.partNo + 'x' + x.qty)) === '["BB2x2","CC3x1"]' && !ei.get('c1'), asked);
  const adv = require('../src/core/advanceOrders');
  check('...in the shape the booking reads', adv.notPunched(asked.order, asked.res).length === 2);
  check('no portal account: nothing asked', ei.offer(bot, { chatId: 'c2', customer: null, lines }) === null);
  require('../src/core/etaConsent').open('c3', { order: { id: 'ORD-9' }, res: {}, lines: [{ partNo: 'CC3', qty: 1 }] });
  check("an order's own advance-order question comes first", ei.offer(bot, { chatId: 'c3', customer, lines }) === null);

  console.log(`\n${pass} passed, ${fail} failed`);
  try {
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
