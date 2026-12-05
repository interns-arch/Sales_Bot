#!/usr/bin/env node
'use strict';
// BACK IN STOCK, ASKED AND ANSWERED (founder, 4 Dec). Portal, stock and the reply reader are stubbed; nothing is sent.
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-restock-'));
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'RESTOCK_LOOK_BACK_DAYS']) process.env[k] = '';

const store = require('../src/store');
const inq = require('../src/core/inquiries');
const rw = require('../src/core/restockWatch');
const customers = require('../src/core/customers');
customers.resolve = async (p) => ({ found: true, buyerId: 77, name: 'Test Motors ' + String(p).slice(-3) });

let fails = 0;
const check = (n, ok, d) => { console.log((ok ? '  PASS ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(d).slice(0, 500))); if (!ok) fails++; };
const sent = [];
const bot = { transport: { sendToChat: async (to, text) => { sent.push({ to, text }); return 'w' + sent.length; } } };
const DAY = 864e5;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
const add = (o) => { const r = inq.record(o); const all = store.load().inquiries; all[all.length - 1].at = o.at || ago(3); return r; };
const stock = (map) => async (lines) => lines.map((l) => (map[l.item] != null ? { source: 'portal', available: map[l.item], partName: 'Clutch Plate | Eeco | #' + l.item } : { source: 'unavailable', available: 0 }));
const noPortalOrders = async () => [];

(async () => {
  // 1. Asked 15 on 1 Dec, 9 there now.
  const A = '919811000001';
  add({ item: 'P15', partNo: 'P15', qty: 15, customer: A, chatId: 'sim-' + A, outcome: 'na', available: 0, at: ago(3) });
  await rw.run(bot, { resolve: stock({ P15: 9 }), portalOrders: noPortalOrders });
  const m = (sent.find((x) => x.to === 'sim-' + A) || {}).text || '';
  console.log(m.split('\n').map((l) => '      | ' + l).join('\n'));
  check('date, "not available then, available now"', /ko is part ki inquiry ki thi/.test(m) && /available nahi tha, lekin abhi ye available ho gaya hai/.test(m), m);
  check('part no. and name', /Part No\.: P15/.test(m) && /Part Name: Clutch Plate \| Eeco/.test(m) && !/#P15/.test(m), m);
  check('15 asked, 9 available, no "remaining" line', /Original Requested Qty: 15 Pcs/.test(m) && /Currently Available Qty: 9 Pcs/.test(m) && !/Remaining/.test(m), m);
  check('asks to punch the 9', /Kya hum aapke liye available 9 Pcs ka order punch kar dein\? \(haan \/ nahi\)/.test(m), m);
  const off = rw.offerFor('sim-' + A);
  check('the question is kept for their answer', off && off.parts[0].partNo === 'P15' && off.parts[0].qty === 9 && off.parts[0].asked === 15, off);
  sent.length = 0;
  await rw.run(bot, { resolve: stock({ P15: 9 }), portalOrders: noPortalOrders });
  check('no answer: not told again for the same stock', !sent.some((x) => x.to === 'sim-' + A), sent);

  // 2. All of it there: the asked quantity, nothing about the rest, no "remaining" line.
  const B = '919811000002';
  add({ item: 'PFULL', partNo: 'PFULL', qty: 4, customer: B, chatId: 'sim-' + B, outcome: 'na', available: 0 });
  sent.length = 0;
  await rw.run(bot, { resolve: stock({ PFULL: 50 }), portalOrders: noPortalOrders });
  const mb = (sent.find((x) => x.to === 'sim-' + B) || {}).text || '';
  check('all there: 4 of 4, no remaining line, our 50 never shown', /Currently Available Qty: 4 Pcs/.test(mb) && !/Remaining/.test(mb) && !/\b50\b/.test(mb), mb);

  // 3. Ordered on the portal since (an advance or a normal order): not told, and never asked later.
  const C = '919811000003';
  add({ item: 'PORD', partNo: 'PORD', qty: 2, customer: C, chatId: 'sim-' + C, outcome: 'na', available: 0, at: ago(5) });
  sent.length = 0;
  const ordered = async (name) => [{ customer_name: name, status: 'Unallocated', order_date: ago(2).replace('Z', ''), lines: [{ part_no: 'PORD' }] }];
  await rw.run(bot, { resolve: stock({ PORD: 3 }), portalOrders: ordered });
  check('ordered on the portal after the enquiry: not told', !sent.some((x) => x.to === 'sim-' + C), sent);
  await rw.run(bot, { resolve: stock({ PORD: 3 }), portalOrders: noPortalOrders });
  check('...and not later either', !sent.some((x) => x.to === 'sim-' + C), sent);
  // An order from BEFORE the enquiry does not count.
  const D = '919811000004';
  add({ item: 'POLD', partNo: 'POLD', qty: 2, customer: D, chatId: 'sim-' + D, outcome: 'na', available: 0, at: ago(2) });
  sent.length = 0;
  await rw.run(bot, { resolve: stock({ POLD: 3 }), portalOrders: async (name) => [{ customer_name: name, status: 'confirmed', order_date: ago(6).replace('Z', ''), lines: [{ part_no: 'POLD' }] }] });
  check('an order from before the enquiry: still told', sent.some((x) => x.to === 'sim-' + D), sent);

  // 4. Older than 20 days: not told.
  const E = '919811000005';
  add({ item: 'POLD25', partNo: 'POLD25', qty: 1, customer: E, chatId: 'sim-' + E, outcome: 'na', available: 0, at: ago(25) });
  sent.length = 0;
  await rw.run(bot, { resolve: stock({ POLD25: 3 }), portalOrders: noPortalOrders });
  check('an enquiry 25 days old: not told', !sent.some((x) => x.to === 'sim-' + E), sent);

  // 5. Their answer (agent tool): yes fills the cart with the 9 and sends the draft; a photo / "2pc" does nothing; no closes.
  const rr = require('../src/core/replyReader');
  rr.readFormReply = async ({ reply }) => ({ haan: { intent: 'answer', value: 'yes' }, nahi: { intent: 'answer', value: 'no' } }[reply] || { intent: 'new' });
  const ordersTools = require('../src/agent/tools/orders');
  const calls = [];
  ordersTools.addToOrder.invoke = async (args) => { calls.push(['add', args]); return JSON.stringify({ addedToCart: true }); };
  ordersTools.confirmOrder.invoke = async (args) => { calls.push(['draft', args]); return JSON.stringify({ draftSent: true }); };
  const { restockOffer } = require('../src/agent/tools/restock');
  const say = (body, extra = {}) => restockOffer.invoke({ action: extra.action || 'accept' }, { configurable: { chatId: 'sim-' + A, phone: A, message: { chatId: 'sim-' + A, from: A, body, ...extra.m } } }).then(JSON.parse);
  let r = await say('2pc', { m: { hasMedia: true, mediaType: 'image' } });
  check('a photo with "2pc": nothing added, question still open', r.notAYes && !calls.length && rw.offerFor('sim-' + A), r);
  r = await say('2pc');
  check('"2pc" typed: nothing added', r.notAYes && !calls.length, r);
  r = await say('haan');
  check('"haan": the 9 go in the cart, the Draft SO is sent', r.added && calls[0][0] === 'add' && calls[0][1].items[0].partNumber === 'P15' && calls[0][1].items[0].qty === 9 && calls[1][0] === 'draft', { r, calls });
  check('...and the question is closed', !rw.offerFor('sim-' + A));
  rw.offers.set('sim-' + B, { at: Date.now(), parts: [{ partNo: 'PFULL', name: 'x', asked: 4, qty: 4 }] });
  r = await restockOffer.invoke({ action: 'decline' }, { configurable: { chatId: 'sim-' + B, phone: B, message: { body: 'nahi' } } }).then(JSON.parse);
  check('"nahi": declined, nothing added, question closed', r.declined && calls.length === 2 && !rw.offerFor('sim-' + B), r);
  // NO DRAFT WENT (founder, 5 Dec; live, Nagender Kundu): the answer says so and passes on what confirm_order said.
  const NODRAFT = '919811000099';
  rw.offers.set('sim-' + NODRAFT, { at: Date.now(), parts: [{ partNo: 'PDUE', name: 'x', asked: 1, qty: 1 }] });
  ordersTools.confirmOrder.invoke = async () => JSON.stringify({ placed: false, paymentDue: true, why: 'balance pending' });
  r = await restockOffer.invoke({ action: 'accept' }, { configurable: { chatId: 'sim-' + NODRAFT, phone: NODRAFT, message: { chatId: 'sim-' + NODRAFT, from: NODRAFT, body: 'haan' } } }).then(JSON.parse);
  check('no Draft SO went: said as not sent, confirm_order\'s answer passed on', r.added && r.draftSent === false && r.draft.paymentDue && /NO Draft SO went/.test(r.note), r);

  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(SCRATCH, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
