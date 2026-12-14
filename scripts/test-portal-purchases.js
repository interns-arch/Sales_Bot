#!/usr/bin/env node
'use strict';
// THE PORTAL'S PURCHASE HISTORY AND THE PITCH THAT PUNCHES (founder, 14 Dec: "create a post api for dealer portal where
// they give information what usually customer bought from us and using that data bot nudge to customer like i give you
// data of customer stop that from now" + "if send nudge customer reply bot should proceed and punch on their yes").
// Offline: the AI model, the portal and the punch are stubbed.   node scripts/test-portal-purchases.js
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'portalbuys-'));
Object.assign(process.env, { DATA_DIR: tmp, SHARED_DIR: tmp, WA_CLOUD_TOKEN: '', DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHAPI_TOKEN: '', ODOO_URL: '', PORTAL_STATUS_API_KEY: 'test-key-123' });
delete process.env.REPEAT_SOURCE;
let fails = 0;
const check = (name, ok, got) => { console.log((ok ? '  PASS ' : '  FAIL ') + name + (ok ? '' : '  ' + JSON.stringify(got === undefined ? '' : got).slice(0, 300))); if (!ok) fails++; };

(async () => {
  const config = require('../src/config');
  config.portalStatus = { ...(config.portalStatus || {}), apiKey: 'test-key-123' };
  const store = require('../src/store');
  const pp = require('../src/core/portalPurchases');
  const repeat = require('../src/core/repeatSuggest');

  console.log('\n[the API]');
  const express = require('express');
  const app = express();
  require('../src/console/server')._mountNotify(app, {});
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const port = srv.address().port;
  const post = (body, key = 'test-key-123') => new Promise((resolve) => {
    const data = typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: '/api/portal/purchase-history', method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { 'x-api-key': key } : {}) } }, (res) => {
      let t = ''; res.on('data', (c) => (t += c)); res.on('end', () => { let j; try { j = JSON.parse(t); } catch (_) { j = t; } resolve({ status: res.statusCode, body: j }); });
    });
    req.end(data);
  });
  const good = { customers: [{ buyer_id: 7741, customer_name: 'Vinod Automobile Reg', parts: [
    { part_no: '42420M69R00', part_name: 'Link Rod', times_bought: 12, total_qty: 30, last_bought: '2026-11-20' },
    { part_no: '16510-M68K00', times_bought: 5, total_qty: 10, last_bought: '2026-10-01' },
  ] }] };
  let r = await post(good, null);
  check('no key → 401', r.status === 401, r);
  r = await post(good, 'wrong');
  check('wrong key → 401', r.status === 401, r);
  r = await post(good);
  check('good call → 200, kept, 2 parts', r.status === 200 && r.body.ok && r.body.results[0].accepted && r.body.results[0].parts === 2, r);
  check('...the answer says what is stored', r.body.stored && r.body.stored.customers === 1 && r.body.stored.parts === 2, r.body.stored);
  r = await post({ customers: [] });
  check('empty list → 400', r.status === 400, r);
  r = await post({ customers: [{ parts: [] }] });
  check('no buyer_id → 400 with the reason', r.status === 400 && /buyer_id/.test(r.body.error), r);
  r = await post({ customers: [{ buyer_id: 1, parts: 'x' }] });
  check('parts not a list → 400', r.status === 400, r);
  r = await post('{not json');
  check('broken JSON → 400 with a plain reason, nothing kept', r.status === 400 && r.body.error === 'the body is not valid JSON' && pp.stats().customers === 1, r);
  r = await post({ customers: [{ buyer_id: 'abc', parts: [] }, { buyer_id: 9001, parts: [{ part_no: 'A1', times_bought: 2 }] }] });
  check('one bad customer in many → the good one kept, the bad one said why', r.status === 200 && !r.body.results[0].accepted && r.body.results[1].accepted, r.body);
  r = await post({ customers: [{ buyer_id: 9002, parts: [{ part_no: '', times_bought: 1 }, { part_no: 'B1', times_bought: -3 }, { part_no: 'B2', last_bought: '20/11/2026' }, { part_no: 'B3', times_bought: 2, total_qty: 4 }] }] });
  check('bad part rows skipped with reasons, the good one kept', r.body.results[0].parts === 1 && r.body.results[0].skipped.length === 3, r.body);
  r = await post({ customers: [{ buyer_id: 9003, parts: [{ part_no: 'C1', times_bought: 2, total_qty: 4, last_bought: '2026-01-01' }, { part_no: 'c-1', times_bought: 3, total_qty: 6, last_bought: '2026-05-01' }] }] });
  const c1 = pp.partsFor(9003).parts[0];
  check('the same part twice (any spelling) → added together, latest date', c1 && c1.bills === 5 && c1.qty === 10 && c1.last === '2026-05-01', c1);
  await post({ customers: [{ buyer_id: 9003, parts: [{ part_no: 'D9', times_bought: 1 }] }] });
  check('a new list for a customer replaces the old one', pp.partsFor(9003).parts.map((p) => p.partNo).join() === 'D9', pp.partsFor(9003));
  await post({ customers: [{ buyer_id: 9003, parts: [] }] });
  check('an empty list clears them', pp.partsFor(9003).found && !pp.partsFor(9003).parts.length);
  r = await post({ customers: Array.from({ length: 501 }, (_, i) => ({ buyer_id: i + 1, parts: [] })) });
  check('more than 500 customers in one call → 400', r.status === 400, r.body);
  r = await post({ buyer_id: 9004, parts: [{ part_no: 'E1', times_bought: 1 }] });
  check('a single customer without "customers" around it → kept', r.status === 200 && pp.partsFor(9004).found, r.body);
  pp._reset();
  check('kept on disk: read back after a restart', pp.partsFor(7741).parts.length === 2);
  delete config.portalStatus.apiKey;
  r = await post(good);
  check('API key not set on the server → 503 (off)', r.status === 503, r);
  config.portalStatus.apiKey = 'test-key-123';

  console.log('\n[MRP and brand in the body]');
  r = await post({ customers: [{ buyer_id: 9010, parts: [
    { part_no: 'M1', times_bought: 3, total_qty: 6, mrp: 2210, brand: 'MARUTI' },
    { part_no: 'M2', times_bought: 1, mrp: '950.50' },
    { part_no: 'M3', times_bought: 1, mrp: 0 },
    { part_no: 'M4', times_bought: 1, mrp: 'abc' },
    { part_no: 'M5', times_bought: 1 },
  ] }] });
  const m9010 = Object.fromEntries(pp.partsFor(9010).parts.map((p) => [p.partNo, p]));
  check('mrp and brand kept', m9010.M1 && m9010.M1.mrp === 2210 && m9010.M1.brand === 'MARUTI', m9010.M1);
  check('mrp as text "950.50" read as 950.5', m9010.M2 && m9010.M2.mrp === 950.5, m9010.M2);
  check('mrp 0 or not a number → that row skipped, with the reason', !m9010.M3 && !m9010.M4 && r.body.results[0].skipped.filter((x) => /mrp/.test(x.why)).length === 2, r.body);
  check('no mrp → kept, mrp empty', m9010.M5 && m9010.M5.mrp === null, m9010.M5);

  srv.close();

  console.log('\n[their discount on the part]');
  {
    const dp = require('../src/integrations/dealerPortal');
    const realD = dp.dealerIdForAccount, realA = dp.activeDiscounts;
    const far = new Date(Date.now() + 864e5 * 30).toISOString();
    dp.dealerIdForAccount = async () => ({ dealerId: 55 });
    dp.activeDiscounts = async () => [
      { rule_id: 1, dealer_id: 55, rule_type: 'BRAND', brand: 'MARUTI', discount_value: 15, approval_status: 'APPROVED', valid_to: far },
      { rule_id: 2, dealer_id: 55, rule_type: 'ITEM', part_no: 'X-9', discount_value: 22, approval_status: 'APPROVED', valid_to: far },
    ];
    const lines = [
      { partNo: 'A1', mrp: 2210, brand: 'Maruti', usual: 2 },
      { partNo: 'X9', mrp: 1000, brand: 'MARUTI', usual: 1 },
      { partNo: 'B1', mrp: 500, brand: 'BOSCH', usual: 1 },
      { partNo: 'C1', mrp: null, brand: 'MARUTI', usual: 1 },
    ];
    await repeat.priced(7741, lines);
    check('brand rule: MARUTI 15% → MRP 2210 = ₹1,878.50', lines[0].pct === 15 && lines[0].rate === 1878.5, lines[0]);
    check('the part\'s own rule beats the brand one: 22%', lines[1].pct === 22 && lines[1].rate === 780, lines[1]);
    check('a part no rule covers: 0%, rate = MRP', lines[2].pct === 0 && lines[2].rate === 500, lines[2]);
    check('no MRP sent: no price worked out', lines[3].priceKnown === undefined && lines[3].rate === undefined, lines[3]);
    check('the pitch line: "MRP ₹2,210 · Discount 15% → ₹1,878.50/pc"', repeat.priceLine(lines[0]) === 'MRP ₹2,210 · Discount 15% → ₹1,878.50/pc', repeat.priceLine(lines[0]));
    check('no discount: "MRP ₹500/pc"', repeat.priceLine(lines[2]) === 'MRP ₹500/pc', repeat.priceLine(lines[2]));
    const one1 = repeat.messageFor({ name: 'X' }, [{ ...lines[0], name: 'Shocker', qty: 4 }]);
    check('one-part pitch carries the price line', /\nMRP ₹2,210 · Discount 15% → ₹1,878.50\/pc\nKya main/.test(one1), one1);
    const two = repeat.messageFor({ name: 'X' }, [{ ...lines[0], name: 'Shocker', qty: 40 }, { ...lines[3], name: 'Mat', qty: 3 }]);
    check('two-part pitch: price under the part that has one, none under the other', /Shocker\* \(A1\) — abhi stock mein available hai\n    MRP ₹2,210/.test(two) && !/Mat\* \(C1\)[^\n]*\n    MRP/.test(two), two);
    dp.activeDiscounts = async () => { throw new Error('portal down'); };
    const l2 = [{ partNo: 'A1', mrp: 2210, brand: 'MARUTI', usual: 1 }];
    await repeat.priced(7741, l2);
    check('rules cannot be read → no price shown at all (never MRP as if no discount)', repeat.priceLine(l2[0]) === null && l2[0].priceKnown === false, l2[0]);
    dp.dealerIdForAccount = async () => ({ dealerId: null });
    const l3 = [{ partNo: 'A1', mrp: 2210, brand: 'MARUTI', usual: 1 }];
    await repeat.priced(7741, l3);
    check('customer with no dealer on the portal (no rules) → MRP only', repeat.priceLine(l3[0]) === 'MRP ₹2,210/pc', l3[0]);
    dp.dealerIdForAccount = realD; dp.activeDiscounts = realA;
  }

  console.log('\n[the pitch reads only the portal]');
  fs.writeFileSync(path.join(tmp, 'purchase-history.json'), JSON.stringify({ customers: { x: { name: 'Vinod Automobile Reg', parts: { ZZ999: { bills: 99, qty: 99, last: '2026-01-01' } } } } }));
  repeat._reset();
  let pr = repeat.partsOf({ name: 'Vinod Automobile Reg', buyerId: 7741 });
  check('source is the portal by default', repeat.source() === 'portal');
  check('their parts come from the portal, most bought first', pr.parts.map((p) => p.partNo).join() === '42420M69R00,16510-M68K00' && pr.matched.portal, pr);
  check('...your sales-report file is no longer read', !pr.parts.some((p) => p.partNo === 'ZZ999'));
  pr = repeat.partsOf({ name: 'Somebody', buyerId: 123456 });
  check('a customer the portal sent nothing for → no parts', !pr.parts.length && !pr.matched.portal);
  const ns = await repeat.nextSet({ buyerId: 123456, name: 'Somebody', branchId: 1 });
  check('...and the reason says the portal sent nothing', /portal has sent no purchase data/.test(ns.why), ns);
  process.env.REPEAT_SOURCE = 'files';
  repeat._reset();
  pr = repeat.partsOf({ name: 'Vinod Automobile Reg', buyerId: 7741 });
  check('REPEAT_SOURCE=files → the old files again (the way back)', pr.parts.some((p) => p.partNo === 'ZZ999'), pr);
  delete process.env.REPEAT_SOURCE;

  console.log('\n[new data clears the wait — Customer Testing, 14 Dec]');
  {
    const slot = require('../src/core/chatState').slot('repeatSuggest', { maxAgeMs: 120 * 864e5 });
    const day = 864e5;
    const t0 = Date.parse('2026-12-14T06:30:00Z'); // 12:00 IST
    slot.set('8366', { shown: [], sets: 0, previewAt: t0 - day, lastAt: t0 - day }); // checked yesterday, nothing to send
    slot.set('8367', { shown: ['P1'], sets: 1, lastAt: t0 - day, sentAt: t0 - day }); // really pitched yesterday
    const pp2 = require('../src/core/portalPurchases');
    pp2.receive({ customers: [
      { buyer_id: 8366, parts: [{ part_no: '71791M85S005PK', brand: 'MARUTI', mrp: 705, times_bought: 8, total_qty: 16, last_bought: '2026-11-10' }] },
      { buyer_id: 8367, parts: [{ part_no: 'P2', times_bought: 2 }] },
    ] }, { now: t0 });
    check('never pitched, checked yesterday with no data → the wait is cleared', slot.get('8366').lastAt === 0 && slot.get('8366').previewAt === 0, slot.get('8366'));
    check('pitched yesterday → the 3 days stand', slot.get('8367').lastAt === t0 - day, slot.get('8367'));
    // The next round: Customer Testing's group gets the pitch; a group with no portal data uses no turn.
    const gc2 = require('../src/core/groupCustomer');
    const TEST = 'wag-120363413512342173@whapi';
    for (let i = 0; i < 14; i++) gc2.set('wag-1203630000000000' + String(i).padStart(2, '0') + '@whapi', { buyerId: 50000 + i, name: 'No Data ' + i, branchId: 23 }, 'test');
    gc2.set(TEST, { buyerId: 8366, name: 'Customer Testing', branchId: 23 }, 'test');
    const dp = require('../src/integrations/dealerPortal');
    const realS = dp.searchByName, realD = dp.dealerIdForAccount, realA = dp.activeDiscounts;
    dp.searchByName = async (q) => ({ top: [{ partNo: q, name: 'BUMPER | ERTIGA/SWIFT | FRONT LOWER', dealers: [{ dealerId: 23, qty: 17 }] }] });
    dp.dealerIdForAccount = async () => ({ dealerId: 55 });
    dp.activeDiscounts = async () => [{ rule_id: 1, dealer_id: 55, rule_type: 'BRAND', brand: 'MARUTI', discount_value: 15, approval_status: 'APPROVED' }];
    process.env.REPEAT_SUGGEST = 'on';
    const out = [];
    const bot2 = { transport: { sendToChat: async (c, x) => (out.push({ c, x }), 'id' + out.length) }, recordOutgoing() {} };
    const done = await repeat.tick(bot2, t0 + 60000, { perTick: 12 });
    const toTest = out.find((o) => o.c === TEST);
    check('next round: Customer Testing gets the pitch, 14 groups with no data before it used no turn', toTest && done === 1, { done, out: out.map((o) => o.c) });
    check('...with the MRP and their 15% rate', toTest && /MRP ₹705 · Discount 15% → ₹599.25\/pc/.test(toTest.x), toTest && toTest.x);
    check('...and after it the 3 days stand', slot.get('8366').sentAt === t0 + 60000 && slot.get('8366').sets === 1, slot.get('8366'));
    pp2.receive({ customers: [{ buyer_id: 8366, parts: [{ part_no: 'X1', times_bought: 1 }] }] }, { now: t0 + 120000 });
    check('new data after a real pitch does not clear the wait', slot.get('8366').lastAt === t0 + 60000, slot.get('8366'));
    dp.searchByName = realS; dp.dealerIdForAccount = realD; dp.activeDiscounts = realA;
    delete process.env.REPEAT_SUGGEST;
    require('../src/core/chatState').slot('repeatSuggest.offer', { maxAgeMs: 3 * 864e5 }).delete(TEST);
  }

  console.log('\n[their yes to the pitch punches]');
  const ai = require('../src/core/ai');
  const yesish = (u) => /haan|han\b|bhej do|ok|yes|kar do/i.test(u.split('\n').slice(-3).join(' ')) && !/nahi|rate/i.test(u.split('\n').slice(-3).join(' '));
  ai._setModel(async (sys, user) => (yesish(String(user)) ? { intent: 'answer', value: 'yes', decision: 'yes', why: 'yes' } : { intent: 'answer', value: 'no', decision: 'no', why: 'no' }));
  const orders = require('../src/core/orders');
  const availability = require('../src/core/availability');
  const punched = [];
  orders.confirm = async (o) => { punched.push(o.lines.map((l) => l.partNo + 'x' + l.qty).join(',')); o.status = 'confirmed'; o.soNumber = 'SO-P' + punched.length; store.save(); return { soNumber: o.soNumber, placed: [{ soNumber: o.soNumber }], backordered: [], skipped: [], short: [], punchedLines: [] }; };
  // add_to_order's portal lookup, stubbed: every part found, in stock.
  const realResolve = availability.resolve;
  availability.resolve = async (items) => items.map((it) => ({ source: 'portal', item: it.partNumber || it.item, partNo: it.partNumber || it.item, requested: it.partNumber, qty: it.qty, available: 10, rate: 400, mrp: 500, discountPercent: 15, name: 'Part' }));
  const { repeatOffer } = require('../src/agent/tools/repeatOffer');
  const CUST = { buyerId: 7741, name: 'Vinod Automobile Reg', phone: '919205806808', found: true, branchId: 1 };
  const sent = [];
  const bot = { key: 'customer', transport: { sendToChat: async (c, x) => (sent.push(String(x)), 'id'), sendDocument: async () => (sent.push('[doc]'), 'd') }, recordOutgoing() {} };
  let n = 0;
  const pitch = (chatId, parts) => {
    const slot = require('../src/core/chatState').slot('repeatSuggest.offer', { maxAgeMs: 3 * 864e5 });
    slot.set(chatId, { buyerId: 7741, customer: CUST.name, at: Date.now(), parts: parts.map((p) => ({ partNo: p[0], name: 'Part', qty: p[1], stock: 10 })) });
  };
  const say = async (chatId, body, extra = {}) => {
    punched.length = 0; sent.length = 0;
    const m = { id: 'p' + ++n, chatId, from: '919205806808', body, receivedAt: Date.now(), ...extra };
    const out = await repeatOffer.invoke({ action: 'accept' }, { configurable: { chatId, thread_id: chatId, phone: m.from, customer: CUST, bot, message: m } });
    try { return JSON.parse(out); } catch (_) { return { raw: out }; }
  };
  const DM = '919205806808@cloud';
  pitch(DM, [['PA0001', 2], ['PA0002', 1]]);
  let res = await say(DM, 'haan bhej do');
  check('own chat: "haan bhej do" to the pitch → punched at once, no Draft SO', res.placed === true && punched.length === 1 && punched[0] === 'PA0001x2,PA0002x1' && !sent.some((x) => /Draft SO/.test(x)), { res, punched, sent });
  const GROUP = 'wag-120363412070802334@whapi';
  require('../src/core/groupCustomer').set(GROUP, CUST, 'test');
  pitch(GROUP, [['PA0003', 3]]);
  res = await say(GROUP, 'Han ji', { whapiGroup: '120363412070802334' });
  check('customer group: "Han ji" → punched at once', res.placed === true && punched.length === 1, { res, punched });
  pitch(DM, [['PA0004', 1]]);
  res = await say(DM, '', { hasMedia: true, mediaType: 'ptt', mediaBase64: 'AAAA', _transcript: 'haan bhai bhej do' });
  check('voice note "haan bhai bhej do" → punched', res.placed === true && punched.length === 1, { res, punched });
  pitch(DM, [['PA0005', 1]]);
  res = await say(DM, 'nahi abhi nahi');
  check('"nahi abhi nahi" → nothing added, nothing punched', !res.placed && punched.length === 0, res);
  pitch(DM, [['PA0006', 1]]);
  res = await say(DM, 'haan', { _resumed: true });
  check('a message that waited for our person → nothing punched', !res.placed && punched.length === 0 && res.waitedMessage, res);
  // A cart that already had other parts: the Draft SO first — their yes was only to the two pitched parts.
  const other = orders.getOrCreateDraft(DM, CUST);
  other.portalCustomer = CUST;
  other.lines = [{ source: 'portal', item: 'OTHER1', partNo: 'OTHER1', qty: 4, available: 4, rate: 100, mrp: 120 }];
  other.quotedAt = new Date().toISOString();
  store.save();
  pitch(DM, [['PA0007', 1]]);
  res = await say(DM, 'haan');
  check('cart already had another part → Draft SO first, nothing punched', !res.placed && punched.length === 0 && (res.draftSent || /draft/i.test(JSON.stringify(res))), { res, punched });
  availability.resolve = realResolve;

  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
