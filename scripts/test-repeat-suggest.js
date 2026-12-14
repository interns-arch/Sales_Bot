#!/usr/bin/env node
'use strict';
process.env.REPEAT_SOURCE = 'files'; // the sales-report file + Odoo, as before 14 Dec (scripts/test-portal-purchases tests the portal source)
// "AAP YE PART AKSAR LETE HAIN — BHEJ DUN?" (founder, 7 Dec). Portal, Odoo, the model and WhatsApp are stubbed;
// nothing is sent.   node scripts/test-repeat-suggest.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-repeat-'));
fs.writeFileSync(path.join(D, 'state.json'), '{}');
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN', 'ODOO_URL', 'REPEAT_SUGGEST_SKIP', 'REPEAT_SUGGEST_HOURS', 'REPEAT_SUGGEST_DAYS', 'REPEAT_SUGGEST_MAX', 'REPEAT_SUGGEST_MIN', 'REPEAT_SUGGEST_FRESH_DAYS']) process.env[k] = '';
process.env.DATA_DIR = D;
process.env.SHARED_DIR = D;
require('dotenv').config = () => ({});

let fails = 0;
const check = (n, ok, d) => { console.log((ok ? '  PASS ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(d).slice(0, 600))); if (!ok) fails++; };
const DAY = 86400000;
const noon = Date.parse('2026-12-08T06:30:00Z'); // 12:00 IST
const ago = (days) => new Date(noon - days * DAY).toISOString().slice(0, 10);

// History: Kalra Motors bought 10 parts (P01 most often); the file writes the name differently from the portal.
const parts = {};
for (let i = 1; i <= 10; i++) parts['P' + String(i).padStart(2, '0')] = { name: 'PART ' + i + ' | SWIFT | #P' + i, bills: 30 - i, qty: (30 - i) * 2, last: ago(40) };
parts.P04.qty = 260; // usually 10 a bill, only 4 in stock
parts.P02.last = ago(10); // bought 10 days ago: not pitched (2 weeks)
fs.writeFileSync(path.join(D, 'purchase-history.json'), JSON.stringify({ upTo: '2026-12-07', customers: { 'M/S. KALRA MOTORS': { name: 'M/S. KALRA MOTORS', parts }, 'Twin A': { name: 'Twin & Co', parts: { X1: { bills: 1, qty: 1, last: '2026-01-01' } } }, 'Twin B': { name: 'TWIN AND CO.', parts: { X2: { bills: 1, qty: 1, last: '2026-01-01' } } } } }));
fs.writeFileSync(path.join(D, 'purchase-history-odoo.json'), JSON.stringify({ upTo: '2026-12-07', partners: { 501: { name: 'Kalra Motors', parts: { P15: { name: 'Odoo Part', bills: 40, qty: 120, last: ago(30) } } } } }));

// Stock at branch 23: P03 none, P04 has 4, the rest plenty.
const stock = (no) => (no === 'P03' ? 0 : no === 'P04' ? 4 : 50);
const portal = require('../src/integrations/dealerPortal');
portal.searchByName = async (q) => ({ total: 1, top: [{ partNo: q, name: 'Name of ' + q + '| Front | Swift', dealers: [{ dealerId: 23, qty: stock(q) }, { dealerId: 4587, qty: 99 }] }] });
portal.account = async (id) => (Number(id) === 102 ? { name: 'Kalra Motors', odoo_partner_id: 501 } : { name: 'Nobody Traders' });

(async () => {
  const rs = require('../src/core/repeatSuggest');
  const store = require('../src/store');
  const orders = require('../src/core/orders');
  orders.findDraft = () => null;
  check('names: M/S, Pvt Ltd and dots do not matter', rs.normName('M/S. Kalra Motors Pvt. Ltd.') === rs.normName('KALRA MOTORS'));
  const both = rs.partsOf({ name: 'Kalra Motors', odooPartnerId: 501 });
  check('history from the file (by name) and Odoo (by partner) together, most bought first', both.matched.csv && both.matched.odoo && both.parts[0].partNo === 'P15' && both.parts.length === 11, both.parts.slice(0, 3));
  check('a name two shops share is nobody\'s', rs.partsOf({ name: 'Twin and Co' }).parts.length === 0);

  const kalra = { buyerId: 102, branchId: 23, name: 'Kalra Motors' };
  const s1 = await rs.nextSet(kalra, { odooPartnerId: 501, now: noon });
  check('two parts at once, the most bought, in stock at their branch', s1.lines.map((l) => l.partNo).join() === 'P15,P01', s1.lines);
  check('the usual quantity: pieces per bill, rounded up', s1.lines[0].usual === 3 && s1.lines[1].usual === 2, s1.lines);

  const one = rs.messageFor(kalra, [{ partNo: 'P04', name: 'Door Latch', qty: 4, usual: 2 }]);
  check('one part, the founder\'s words: aksar lete hain, bhej dun; 10 or fewer: the count', /aap \*Door Latch\* \(P04\) aksar humse lete hain — abhi stock mein sirf 4 pcs hain\.\nKya main aapke liye \*2 pcs\* bhej dun\? \(haan \/ nahi\)/.test(one), one);
  const two = rs.messageFor(kalra, s1.lines);
  console.log(two.split('\n').map((l) => '      | ' + l).join('\n'));
  check('more than 10: "available", no count; no price, no backend words', /abhi stock mein available hai/.test(two) && !/50/.test(two) && !/₹|MRP|portal|http/i.test(two), two);

  // The round: a customer group, dry first.
  store.load().groupCustomers = { 'wag-111@whapi': { customer: { found: true, buyerId: 102, branchId: 23, name: 'Kalra Motors' } }, 'wag-222@whapi': { customer: { found: true, buyerId: 7, branchId: 23, name: 'Nobody Traders' } } };
  require('../src/core/chatLog')._tail = () => [];
  const sent = [];
  const bot = { transport: { sendToChat: async (to, t) => (sent.push({ to, t }), 'm' + sent.length) }, recordOutgoing: () => {} };
  process.env.REPEAT_SUGGEST = 'off';
  check('off: nothing at all', (await rs.tick(bot, noon)) === 0 && sent.length === 0);
  process.env.REPEAT_SUGGEST = 'dry';
  await rs.tick(bot, noon);
  const pv = rs.previews();
  check('dry: worked out for the dashboard, nothing sent, no pitch open', sent.length === 0 && !rs.offerFor('wag-111@whapi') && pv.find((p) => p.chatId === 'wag-111@whapi' && p.lines.length === 2 && p.text) && pv.find((p) => p.chatId === 'wag-222@whapi' && !p.text && /not found/.test(p.why)), pv);
  process.env.REPEAT_SUGGEST = 'on';
  check('outside the hours (9 pm IST): nothing', (await rs.tick(bot, Date.parse('2026-12-08T15:30:00Z'))) === 0 && sent.length === 0);
  await rs.tick(bot, noon);
  check('on: the group gets one pitch, and it is open for their answer', sent.length === 1 && sent[0].to === 'wag-111@whapi' && rs.offerFor('wag-111@whapi') && rs.offerFor('wag-111@whapi').parts.map((p) => p.partNo + 'x' + p.qty).join() === 'P15x3,P01x2', rs.offerFor('wag-111@whapi'));

  // Their "haan": the parts at the usual quantity go in the cart and the Draft SO goes.
  const advance = require('../src/agent/tools/advance');
  let yes = true;
  advance.saidYes = async () => yes;
  const ordersTool = require('../src/agent/tools/orders');
  let added = null;
  let drafted = 0;
  ordersTool.addToOrder.invoke = async (input) => ((added = input), JSON.stringify({ addedToCart: true }));
  ordersTool.confirmOrder.invoke = async () => (drafted++, JSON.stringify({ draftSent: true }));
  const tool = require('../src/agent/tools/repeatOffer').repeatOffer;
  const cfg = { configurable: { chatId: 'wag-111@whapi', message: { body: 'haan bhej do', from: '919910561996' }, customer: kalra } };
  yes = false;
  let r = JSON.parse(await tool.invoke({ action: 'accept' }, cfg));
  check('not a yes ("5 pcs chahiye"): nothing added, pitch still open', r.notAYes && !added && rs.offerFor('wag-111@whapi'), r);
  yes = true;
  r = JSON.parse(await tool.invoke({ action: 'accept' }, cfg));
  check('haan: exactly the pitched parts at the usual quantity in the cart, Draft SO sent, pitch closed', r.added && r.draftSent && drafted === 1 && added && added.confirmed === true && added.items.map((i) => i.partNumber + 'x' + i.qty).join() === 'P15x3,P01x2' && !rs.offerFor('wag-111@whapi'), { r, added });

  await rs.tick(bot, noon + DAY);
  check('not again before 3 days', sent.length === 1, sent.length);
  await rs.tick(bot, noon + 3 * DAY + 1000);
  check('after 3 days: different parts (P02 bought 10 days ago is skipped, P03 out of stock); P04 at their full 10 though only 4 in stock', sent.length === 2 && /\(P04\)/.test(sent[1].t) && /P04 × 10/.test(sent[1].t) && /\(P05\)/.test(sent[1].t) && !/P15|P01\)|P02|P03/.test(sent[1].t), sent[1] && sent[1].t);
  // A no: those parts rest 30 days.
  r = JSON.parse(await tool.invoke({ action: 'decline' }, cfg));
  check('nahi: pitch closed, nothing added', r.declined && !rs.offerFor('wag-111@whapi'));

  // An order the bot placed for them in the last 2 weeks (before Odoo has the bill): not pitched.
  store.orders().push({ id: 'ORD-T1', status: 'confirmed', confirmedAt: new Date(noon + 5 * DAY).toISOString(), portalCustomer: { buyerId: 102 }, lines: [{ partNo: 'P06' }] });
  await rs.tick(bot, noon + 6 * DAY + 2000);
  check('own knowledge: P06 ordered through the bot 1 day ago is skipped; P04/P05 said no to are skipped; P02, now 16 days since bought, comes back', sent.length === 3 && /\(P02\)/.test(sent[2].t) && /\(P07\)/.test(sent[2].t) && !/P06|P04|P05/.test(sent[2].t), sent[2] && sent[2].t);

  // Taken over or talking now: left alone.
  require('../src/core/takeover').active = (id) => id === 'wag-111@whapi';
  await rs.tick(bot, noon + 9 * DAY + 3000);
  check('a taken-over group is left alone', sent.length === 3, sent.length);
  require('../src/core/takeover').active = () => false;
  require('../src/core/chatLog')._tail = () => [{ chatId: 'wag-111@whapi', dir: 'in', at: new Date(noon + 9 * DAY).toISOString(), group: true }];
  await rs.tick(bot, noon + 9 * DAY + 5 * 60000);
  check('a group talking right now is left alone', sent.length === 3, sent.length);

  // A customer's own chat: only when they wrote in the last 23 hours, and never staff.
  store.load().groupCustomers = {};
  const t0 = noon + 20 * DAY;
  require('../src/core/customers').resolve = async (p) => (p === '919999000001' ? { found: true, buyerId: 102, branchId: 23, name: 'Kalra Motors' } : { found: false });
  require('../src/core/groupCustomer').isStaffNumber = (p) => String(p).endsWith('0002');
  require('../src/core/chatLog')._tail = () => [
    { chatId: '919999000001@cloud', phone: '919999000001', dir: 'in', at: new Date(t0 - 2 * 3600000).toISOString() },
    { chatId: '919999000002@cloud', phone: '919999000002', dir: 'in', at: new Date(t0 - 3600000).toISOString() },
  ];
  await rs.tick(bot, t0);
  check('own chat, wrote 2 h ago: sent there; the staff number never', sent.length === 4 && sent[3].to === '919999000001@cloud', sent.slice(3).map((x) => x.to));
  require('../src/core/chatLog')._tail = () => [{ chatId: '919999000001@cloud', phone: '919999000001', dir: 'in', at: new Date(t0 + 3 * DAY - 25 * 3600000).toISOString() }];
  await rs.tick(bot, t0 + 3 * DAY + 1000);
  check('own chat, last wrote 25 h ago: nothing (it would only be held)', sent.length === 4, sent.length);

  fs.rmSync(D, { recursive: true, force: true });
  console.log(fails ? `${fails} failed` : 'all passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('CRASH', e.stack); process.exit(1); });
