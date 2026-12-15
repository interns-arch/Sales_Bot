#!/usr/bin/env node
'use strict';
// ONE STOCK ENQUIRY, PART BY PART, THEN SUMMED UP (founder, 4 Dec). Portal, stock and the reply reader are stubbed;
// nothing is sent.   node scripts/test-enquiry-flow.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-enquiry-'));
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'ENQUIRY_FLOW', 'ENQUIRY_QUIET_GROUP_MIN', 'ENQUIRY_QUIET_CHAT_MIN']) process.env[k] = '';
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
require('dotenv').config = () => ({});

let fails = 0;
const check = (n, ok, d) => { console.log((ok ? '  PASS ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(d).slice(0, 700))); if (!ok) fails++; };
const MIN = 60000;

// The catalogue: number -> stock.
const stock = { P15: 9, P2: 5, P3: 0, P5: 4 };
const portalLine = (l) => (l.item in stock ? { item: l.item, partNo: l.item, qty: l.qty, partName: 'Clutch Plate | Eeco | #' + l.item, mrp: 310, rate: 279, pricedForCustomer: true, discountPercent: 10, available: Math.min(l.qty, stock[l.item]), source: stock[l.item] > 0 ? 'portal' : 'unavailable' } : { item: l.item, source: 'unidentified' });

(async () => {
  require('../src/core/availability').resolve = async (lines) => lines.map(portalLine);
  const es = require('../src/core/enquirySession');
  const t = require('../src/core/lang').for('x');
  const customer = { buyerId: 77, name: 'Test Motors' };
  const A = '919811000001@cloud';
  const t0 = Date.now();

  // 1. Serial numbers, kept; the same part asked again is the same line.
  let r = es.record({ chatId: A, customer, lines: [{ ...portalLine({ item: 'P15', qty: 15 }), qtyKnown: true }] }, t0);
  check('first part is serial 1', r[0].n === 1 && r[0].status === 'partial' && r[0].available === 9, r);
  r = es.record({ chatId: A, customer, lines: [portalLine({ item: 'P2', qty: 2 }), portalLine({ item: 'P3', qty: 2 })], notFound: [{ item: 'XX99', qty: 1 }] }, t0 + MIN);
  check('next parts go on: 2, 3, and not-found 4', r.map((x) => x.n).join() === '2,3,4' && r[2].status === 'notfound', r);
  r = es.record({ chatId: A, customer, lines: [portalLine({ item: 'P2', qty: 3 })] }, t0 + 2 * MIN);
  check('asked again: same serial, no duplicate, new qty', r[0].n === 2 && r[0].asked === 3 && es.sessionFor(A, customer).lines.length === 4, es.sessionFor(A, customer).lines);

  // 2. The split line under a partial part.
  check('split line', es.splitLine(15, 9, t) === '  Requested: 15 Pcs · Available: 9 Pcs (Partially Available) · Remaining: 6 Pcs (Not Available)', es.splitLine(15, 9, t));

  // 3. Summaries after 5 quiet minutes in a personal chat; none before.
  const sent = [];
  const bot = { transport: { sendToChat: async (to, text) => { sent.push({ to, text }); return 'w' + sent.length; } } };
  await es.tick(bot, t0 + 4 * MIN);
  check('quiet 2 minutes: nothing yet', !sent.length, sent);
  await es.tick(bot, t0 + 8 * MIN);
  const [av, na, nf] = sent.map((x) => x.text);
  sent.forEach((x) => console.log(x.text.split('\n').map((l) => '      | ' + l).join('\n') + '\n      ---'));
  check('three summaries, in order', sent.length === 3 && /Available\*/.test(av) && /Not Available\*/.test(na) && /Part Not Found/.test(nf), sent);
  check('Available: serials kept, available qty, MRP, discount, punch question', /1\. \*P15\* — Clutch Plate/.test(av) && /Available: 9 Pcs · MRP: ₹310 · Discount: 10%/.test(av) && /2\. \*P2\*/.test(av) && /Available: 3 Pcs/.test(av) && !/P3/.test(av) && /order punch kar dein\? \(haan \/ nahi\)/.test(av), av);
  check('Not Available: the 6 short of P15 and P3', /1\. \*P15\*[^\n]*\n\s+Not available: 6 Pcs/.test(na) && /3\. \*P3\*[^\n]*\n\s+Not available: 2 Pcs/.test(na) && !/P2\b/.test(na), na);
  check('Part Not Found: asks to check and resend', /4\. \*XX99\*/.test(nf) && /dobara bhejiye|send them again/.test(nf), nf);
  sent.length = 0;
  await es.tick(bot, t0 + 20 * MIN);
  check('once per quiet spell', !sent.length, sent);

  // 4. A new enquiry: answered, numbered on, and the summary again after the quiet.
  r = es.record({ chatId: A, customer, lines: [portalLine({ item: 'P5', qty: 1 })] }, t0 + 21 * MIN);
  check('new part after the summary: serial 5', r[0].n === 5, r);
  await es.tick(bot, t0 + 23 * MIN);
  check('...nothing until quiet again', !sent.length, sent);
  es.touch(A, t0 + 24 * MIN);
  await es.tick(bot, t0 + 27 * MIN);
  check('...they wrote at 24: still waiting at 27', !sent.length, sent);
  await es.tick(bot, t0 + 30 * MIN);
  check('...then Available again with every available line, 1 to 5 (the question covers them all)', /5\. \*P5\*/.test(sent[0].text) && /1\. \*P15\*/.test(sent[0].text), sent);
  check('...Not Available and Not Found already told: not repeated (Kalra, 5 Dec)', sent.length === 1, sent.map((x) => x.text.slice(0, 30)));
  sent.length = 0;
  es.touch(A, t0 + 31 * MIN);
  await es.tick(bot, t0 + 40 * MIN);
  check('...they only wrote, no new part: no summary again', !sent.length, sent);
  // Kalra Motors, 5 Dec: parts all Not Available, asked one by one with quiet between: each summary only the new one.
  const K = 'wag-1203630220347902@whapi';
  stock.K1 = 0;
  stock.K2 = 0;
  es.record({ chatId: K, customer, lines: [portalLine({ item: 'K1', qty: 2 })] }, t0);
  await es.tick(bot, t0 + 11 * MIN);
  // One part, not available, already answered as it was asked: no card repeating it (founder, 7 Dec, "Fix 1–4").
  check('Kalra: K1 alone, already told not available: no summary repeating it', sent.length === 0, sent);
  sent.length = 0;
  es.record({ chatId: K, customer, lines: [portalLine({ item: 'K2', qty: 1 })] }, t0 + 20 * MIN);
  await es.tick(bot, t0 + 31 * MIN);
  check('Kalra: K2 alone the same: nothing, and K1 not repeated', sent.length === 0, sent);
  sent.length = 0;
  // Two new not-available parts in one quiet spell: still summed up together.
  const K3 = 'wag-1203630220347903@whapi';
  stock.K3 = 0;
  stock.K4 = 0;
  es.record({ chatId: K3, customer, lines: [portalLine({ item: 'K3', qty: 1 }), portalLine({ item: 'K4', qty: 1 })] }, t0);
  await es.tick(bot, t0 + 11 * MIN);
  check('two parts not available: one summary lists both', sent.length === 1 && /K3/.test(sent[0].text) && /K4/.test(sent[0].text), sent);
  sent.length = 0;
  stock.K1 = 5;
  es.record({ chatId: K, customer, lines: [portalLine({ item: 'K2', qty: 1 })] }, t0 + 40 * MIN);
  await es.tick(bot, t0 + 51 * MIN);
  check('Kalra: K1 came in stock: told as Available with the question', sent.some((x) => /Available\*/.test(x.text) && /1\. \*K1\*/.test(x.text) && /haan/.test(x.text)), sent);
  sent.length = 0;

  // 5. A group waits 10 minutes.
  const G = '120363000000000001@whapi';
  es.record({ chatId: G, customer, lines: [portalLine({ item: 'P2', qty: 1 })] }, t0);
  await es.tick(bot, t0 + 6 * MIN);
  check('group: nothing at 6 minutes', !sent.some((x) => x.to === G), sent);
  await es.tick(bot, t0 + 11 * MIN);
  check('group: summary at 11 minutes', sent.some((x) => x.to === G), sent);

  // 6. Their answer (agent tool).
  const rr = require('../src/core/replyReader');
  rr.readFormReply = async ({ reply }) => ({ haan: { intent: 'answer', value: 'yes' }, nahi: { intent: 'answer', value: 'no' } }[reply] || { intent: 'new' });
  const ordersTools = require('../src/agent/tools/orders');
  const calls = [];
  ordersTools.addToOrder.invoke = async (args) => { calls.push(['add', args]); return JSON.stringify({ addedToCart: true }); };
  ordersTools.confirmOrder.invoke = async (args) => { calls.push(['draft', args]); return JSON.stringify({ draftSent: true }); };
  const orders = require('../src/core/orders');
  const store = require('../src/store');
  const leftover = { id: 'ORD-T1', chatId: A, status: 'draft', lines: [{ partNo: 'OLD1', qty: 2 }] };
  orders.findDraft = (chatId) => (chatId === A ? leftover : null);
  store.save = () => {};
  const { enquiryOrder } = require('../src/agent/tools/enquiry');
  const say = (chatId, body, extra = {}) => enquiryOrder.invoke({ action: extra.action || 'accept' }, { configurable: { chatId, phone: chatId.split('@')[0], customer, message: { chatId, from: chatId.split('@')[0], body, ...extra.m } } }).then(JSON.parse);
  r = await say(A, '2pc', { m: { hasMedia: true, mediaType: 'image' } });
  check('a photo with "2pc": nothing added', r.notAYes && !calls.length, r);
  r = await say(A, 'P9 ka rate?');
  check('another question: nothing added', r.notAYes && !calls.length, r);
  r = await say(A, 'haan');
  const add = calls.find((c) => c[0] === 'add');
  check('"haan": cart emptied of what was there before', leftover.lines.length === 0, leftover);
  check('...the enquiry\'s parts, serial order, asked qty, never the not-found', add && add[1].items.map((i) => i.partNumber + 'x' + i.qty).join() === 'P15x15,P2x3,P3x2,P5x1' && add[1].confirmed === true, add);
  check('...and the Draft SO sent', r.added && calls[calls.length - 1][0] === 'draft', { r, calls });
  check('...the enquiry is closed: no more summaries', !es.openFor(A), es.sessionFor(A, customer));
  sent.length = 0;
  es.record({ chatId: A, customer, lines: [] }, t0 + 40 * MIN);
  await es.tick(bot, t0 + 60 * MIN);
  check('...nothing summed up after the order', !sent.some((x) => x.to === A), sent);

  r = await say(G, 'nahi', { action: 'decline' });
  check('"nahi": declined, nothing added, closed', r.declined && calls.length === 2 && !es.openFor(G), r);

  // 7. Nothing to order: none in stock.
  const C = '919811000003@cloud';
  es.record({ chatId: C, customer, lines: [portalLine({ item: 'P3', qty: 4 })] }, t0);
  r = await say(C, 'haan');
  check('only not-in-stock parts: nothing punched, advance offered in words', r.nothingInStock && calls.length === 2, r);

  // 8. Switched off: nothing kept.
  process.env.ENQUIRY_FLOW = 'off';
  r = es.record({ chatId: '919811000009@cloud', customer, lines: [portalLine({ item: 'P2', qty: 1 })] });
  check('ENQUIRY_FLOW=off: nothing kept', !r.length && !es.openFor('919811000009@cloud'), r);
  process.env.ENQUIRY_FLOW = '';

  // 9. The per-part reply: only the part just asked, with its serial; nothing put in the cart.
  require('../src/agent/tools/web').sendProductImages = async () => null;
  require('../src/core/partHunt').hunt = async () => ({ status: 'nothing', candidates: [], rounds: [], webCandidates: [] });
  require('../src/core/parts').family = async () => [];
  const { checkStockAndPrice } = require('../src/agent/tools/commerce');
  const D = '919811000004@cloud';
  const ask = async (partNumbers, quantities) => JSON.parse(await checkStockAndPrice.invoke({ partNumbers, quantities }, { configurable: { chatId: D, phone: D.split('@')[0], customer, message: { id: 'm' + Math.random(), body: partNumbers.join(' ') } } }));
  const n0 = calls.length;
  let a = await ask(['P15'], [15]);
  check('reply 1: P15 with serial, split line, no order question', /^1\. \*P15\*/.test(a.show) && /Requested: 15 Pcs · Available: 9 Pcs \(Partially Available\) · Remaining: 6 Pcs/.test(a.show) && !/punch|place kar/i.test(a.show) && a.enquiry, a);
  a = await ask(['P2'], [2]);
  check('reply 2: only P2, serial 2, P15 not repeated', /^2\. \*P2\*/.test(a.show) && !/P15/.test(a.show), a.show);
  a = await ask(['P3'], [1]);
  check('reply 3: not in stock, one line', /3\. \*P3\*.*Not Available/.test(a.show), a.show);
  check('nothing put in the cart by the replies', calls.length === n0, calls.slice(n0));

  // 10. 10+ parts: a PDF and one short message, not cards.
  const docs = [];
  const bot2 = { transport: { sendToChat: async (to, text) => { sent.push({ to, text }); return 'w'; }, sendDocument: async (to, buf, file, mime, caption) => { docs.push({ to, buf, file, caption }); return 'd'; } } };
  for (let i = 1; i <= 12; i++) stock['Q' + i] = i % 4 === 0 ? 0 : i % 3 === 0 ? 1 : 10;
  const E = '919811000005@cloud';
  const many = Array.from({ length: 12 }, (_, i) => portalLine({ item: 'Q' + (i + 1), qty: 2 }));
  es.record({ chatId: E, customer, lines: many, notFound: [{ item: 'ZZ1', qty: 1 }] }, t0);
  sent.length = 0;
  await es.tick(bot2, t0 + 6 * MIN);
  const pdf = docs.find((d) => d.to === E);
  const txt = (pdf && pdf.caption) || ''; // one message: the summary is the PDF's caption (founder, 7 Dec)
  console.log(txt.split('\n').map((l) => '      | ' + l).join('\n'));
  check('13 parts: one PDF', docs.length === 1 && pdf.buf.slice(0, 4).toString() === '%PDF' && /\.pdf$/.test(pdf.file), docs.map((d) => d.file));
  check('...in the same message (its caption): counts, total, not-found note, punch question, no cards', sent.filter((x) => x.to === E).length === 0 && /13 parts/.test(txt) && /✅ 9 available/.test(txt) && /❌ 6 not available/.test(txt) && /🔍 1 not found/.test(txt) && /total: ₹/i.test(txt) && /order punch kar dein\?/.test(txt) && !/MRP/.test(txt), txt);
  fs.writeFileSync(path.join(os.tmpdir(), 'enquiry-sample.pdf'), pdf.buf);

  // 11. 10+ asked in one go: the PDF goes at once.
  docs.length = 0;
  sent.length = 0;
  const F = '919811000006@cloud';
  const a2 = JSON.parse(await checkStockAndPrice.invoke({ partNumbers: Array.from({ length: 11 }, (_, i) => 'Q' + (i + 1)), quantities: Array(11).fill(2) }, { configurable: { bot: bot2, chatId: F, phone: F.split('@')[0], customer, message: { id: 'mm', body: 'list' } } }));
  check('11 parts in one ask: PDF now, the reply only points to it', docs.length === 1 && a2.sentAsPdf && /PDF/.test(a2.show) && !/Q1\b/.test(a2.show), { a2, docs: docs.length });
  await es.tick(bot2, t0 + 60 * MIN);
  check('...no second summary after the quiet', docs.length === 1, docs.length);

  // 12. The list job (take_list): 10+ lines as a PDF.
  const lj = require('../src/core/listJob');
  const G2 = '919811000007@cloud';
  orders.findDraft = (chatId) => (chatId === G2 ? { id: 'ORD-T2', lines: many.map((l) => ({ ...l, qty: 2 })) } : null);
  docs.length = 0;
  sent.length = 0;
  await lj._sendList(bot2, { chatId: G2, customer }, { title: 'Complete list', received: 12 });
  const lt = (docs[0] && docs[0].caption) || '';
  check('list job, 12 parts: one PDF, its caption the summary without cards, still asks to order', docs.length === 1 && !sent.some((x) => x.to === G2) && !/MRP/.test(lt) && /Order place kar dun\?/.test(lt), lt);
  orders.findDraft = (chatId) => (chatId === G2 ? { id: 'ORD-T3', lines: many.slice(0, 4).map((l) => ({ ...l, qty: 2 })) } : null);
  docs.length = 0;
  sent.length = 0;
  await lj._sendList(bot2, { chatId: G2, customer }, { title: 'Complete list' });
  check('list job, 4 parts: text cards as before', !docs.length && /MRP/.test((sent[0] || {}).text || ''), sent);

  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(SCRATCH, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
