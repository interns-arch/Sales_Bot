#!/usr/bin/env node
'use strict';
// PARTS THEY BOUGHT BEFORE, NOW IN STOCK (founder, 7 Dec). Portal, Odoo and WhatsApp are stubbed; nothing is sent.
//   node scripts/test-repeat-suggest.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-repeat-'));
fs.writeFileSync(path.join(D, 'state.json'), '{}');
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN', 'ODOO_URL', 'REPEAT_SUGGEST_SKIP', 'REPEAT_SUGGEST_HOURS', 'REPEAT_SUGGEST_DAYS']) process.env[k] = '';
process.env.DATA_DIR = D;
process.env.SHARED_DIR = D;
require('dotenv').config = () => ({});

let fails = 0;
const check = (n, ok, d) => { console.log((ok ? '  PASS ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(d).slice(0, 600))); if (!ok) fails++; };
const DAY = 86400000;

// History: Kalra Motors bought 25 parts; the name in the file is written differently from the portal's.
const parts = {};
for (let i = 1; i <= 25; i++) parts['P' + String(i).padStart(2, '0')] = { name: 'PART ' + i + ' | SWIFT | #P' + i, bills: 30 - i, qty: 5, last: '2026-10-01' };
parts.P14.last = new Date(Date.now() - 2 * DAY).toISOString().slice(0, 10); // bought 2 days ago: not suggested
fs.writeFileSync(path.join(D, 'purchase-history.json'), JSON.stringify({ upTo: '2026-12-07', customers: { 'M/S. KALRA MOTORS': { name: 'M/S. KALRA MOTORS', parts }, 'Twin A': { name: 'Twin & Co', parts: { X1: { bills: 1, qty: 1, last: '2026-01-01' } } }, 'Twin B': { name: 'TWIN AND CO.', parts: { X2: { bills: 1, qty: 1, last: '2026-01-01' } } } } }));
fs.writeFileSync(path.join(D, 'purchase-history-odoo.json'), JSON.stringify({ upTo: '2026-12-07', partners: { 501: { name: 'Kalra Motors', parts: { P15: { name: 'Odoo Part', bills: 30, qty: 9, last: '2026-11-20' } } } } }));

// Stock at branch 23: P03 and P07 out of stock, P05 has 4, the rest plenty; P99 unknown.
const stock = (no) => (['P03', 'P07'].includes(no) ? 0 : no === 'P05' ? 4 : 50);
const portal = require('../src/integrations/dealerPortal');
let searches = 0;
portal.searchByName = async (q) => (searches++, { total: 1, top: [{ partNo: q, name: 'Name of ' + q + '| Front | Swift', dealers: [{ dealerId: 23, qty: stock(q) }, { dealerId: 4587, qty: 99 }] }] });
portal.account = async (id) => (Number(id) === 102 ? { name: 'Kalra Motors', odoo_partner_id: 501 } : { name: 'Nobody Traders' });

(async () => {
  const rs = require('../src/core/repeatSuggest');
  const store = require('../src/store');
  check('names: M/S, Pvt Ltd and dots do not matter', rs.normName('M/S. Kalra Motors Pvt. Ltd.') === rs.normName('KALRA MOTORS'));
  const both = rs.partsOf({ name: 'Kalra Motors', odooPartnerId: 501 });
  check('history from the file (by name) and Odoo (by partner) together, most bought first', both.matched.csv && both.matched.odoo && both.parts[0].partNo === 'P15' && both.parts.length === 25, both.parts.slice(0, 3));
  check('a name two shops share is nobody\'s', rs.partsOf({ name: 'Twin and Co' }).parts.length === 0);

  const kalra = { buyerId: 102, branchId: 23, name: 'Kalra Motors' };
  const s1 = await rs.nextSet(kalra, { odooPartnerId: 501 });
  const nos = s1.lines.map((l) => l.partNo);
  check('a set of 10, in stock only, at their own branch', nos.length === 10 && !nos.includes('P03') && !nos.includes('P07'), nos);
  check('bought in the last 7 days: not suggested', !nos.includes('P14'), nos);
  const text = rs.messageFor(kalra, s1.lines);
  console.log(text.split('\n').map((l) => '      | ' + l).join('\n'));
  check('more than 10 in stock: only "available", no count', /P01\*[^\n]*\n\s+✅ Stock mein available/.test(text) && !/50/.test(text), text);
  check('10 or fewer: the exact count', /P05\*[^\n]*\n\s+✅ Sirf 4 pcs available/.test(text), text);
  check('asks how many to bill; no price, no backend words', /kitne pcs ka bill kar dein\?/.test(text) && !/₹|MRP|portal|http/i.test(text), text);
  check('one part: the founder\'s own sentence', /aap \*.+\* \(P01\) pehle humse purchase kar chuke hain\. Abhi hamare stock mein ye item available hai\. Batayein, aapke liye kitne pcs ka bill kar dein\?/.test(rs.messageFor(kalra, [{ partNo: 'P01', name: 'Motul 4100 3.5L', qty: 50 }])));

  // The round: a customer group, dry run first.
  store.load().groupCustomers = { 'wag-111@whapi': { customer: { found: true, buyerId: 102, branchId: 23, name: 'Kalra Motors' } }, 'wag-222@whapi': { customer: { found: true, buyerId: 7, branchId: 23, name: 'Nobody Traders' } } };
  require('../src/core/chatLog')._tail = () => [];
  const sent = [];
  const bot = { transport: { sendToChat: async (to, t) => (sent.push({ to, t }), 'm' + sent.length) }, recordOutgoing: () => {} };
  const noon = Date.parse('2026-12-08T06:30:00Z'); // 12:00 IST
  process.env.REPEAT_SUGGEST = 'off';
  check('off: nothing at all', (await rs.tick(bot, noon)) === 0 && sent.length === 0);
  process.env.REPEAT_SUGGEST = 'dry';
  await rs.tick(bot, noon);
  const pv = rs.previews();
  check('dry: worked out and kept for the dashboard, nothing sent', sent.length === 0 && pv.find((p) => p.chatId === 'wag-111@whapi' && p.lines.length === 10 && p.text) && pv.find((p) => p.chatId === 'wag-222@whapi' && !p.text && /not found/.test(p.why)), pv);
  process.env.REPEAT_SUGGEST = 'on';
  check('outside the hours (9 pm IST): nothing', (await rs.tick(bot, Date.parse('2026-12-08T15:30:00Z'))) === 0 && sent.length === 0);
  await rs.tick(bot, noon);
  check('on: the group gets one message', sent.length === 1 && sent[0].to === 'wag-111@whapi', sent.map((x) => x.to));
  await rs.tick(bot, noon + DAY);
  check('not again before 3 days', sent.length === 1, sent.length);
  await rs.tick(bot, noon + 3 * DAY + 1000);
  const second = (sent[1] || {}).t || '';
  const firstNos = s1.lines.map((l) => l.partNo);
  check('after 3 days: different parts (the ones not shown yet)', sent.length === 2 && !firstNos.some((n) => new RegExp('\\*' + n + '\\*').test(second)), second);
  await rs.tick(bot, noon + 6 * DAY + 2000);
  check('the last two not shown, then a new round fills the set, without the last set', sent.length === 3 && /\*P24\*/.test(sent[2].t) && /\*P25\*/.test(sent[2].t) && /\*P15\*/.test(sent[2].t) && !/\*P13\*/.test(sent[2].t), sent[2] && sent[2].t);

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
