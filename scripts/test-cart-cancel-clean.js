#!/usr/bin/env node
'use strict';
// CANCEL CLEANS EVERYTHING, "YE HATA DO" TAKES OUT ONE PART, THE SUMMARY PDF IN SECTIONS (founder, 18 Dec). Portal and
// stock are stubbed; nothing is sent.   node scripts/test-cart-cancel-clean.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-cancel-'));
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'ENQUIRY_FLOW']) process.env[k] = '';
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
require('dotenv').config = () => ({});

let fails = 0;
const check = (n, ok, d) => { console.log((ok ? '  PASS ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(d).slice(0, 700))); if (!ok) fails++; };
const MIN = 60000;
const stock = { 'CT001 GREEN': 9, 'CT001 RED': 9, 'P1-AAA11': 5, 'P2-BBB22': 0, 'P3-CCC33': 4 };
const line = (l) => ({ item: l.item, partNo: l.item, qty: l.qty, partName: 'Part ' + l.item, mrp: 100, rate: 90, pricedForCustomer: true, discountPercent: 10, available: Math.min(l.qty, stock[l.item] || 0), source: stock[l.item] > 0 ? 'portal' : 'unavailable' });

(async () => {
  let gate = null;
  require('../src/core/availability').resolve = async (lines) => { if (gate) await gate; return lines.map(line); };
  const store = require('../src/store');
  const es = require('../src/core/enquirySession');
  const orders = require('../src/core/orders');
  const askQty = require('../src/core/askQty');
  const lj = require('../src/core/listJob');
  const tools = require('../src/agent/tools/orders');
  const customer = { buyerId: 77, name: 'Test Motors' };
  const t0 = Date.now();
  const sent = [];
  const bot = { transport: { sendToChat: async (to, text) => { sent.push(text); return 'w' + sent.length; } } };
  const cfg = (chatId) => ({ configurable: { chatId, phone: chatId.split('@')[0], customer } });
  const call = async (tool, input, chatId) => JSON.parse(await tool.invoke(input, cfg(chatId)));
  const fill = (chatId, items) => {
    const o = orders.getOrCreateDraft(chatId, customer);
    o.portalCustomer = customer;
    for (const item of items) o.lines.push(line({ item, qty: 2 }));
    es.record({ chatId, customer, lines: items.map((item) => line({ item, qty: 2 })) }, t0);
    store.save();
    return o;
  };

  // 1. Cancel: cart, enquiry and the open quantity question all go; the next part starts clean.
  const A = '919811000101@cloud';
  const first = fill(A, ['P1-AAA11', 'P2-BBB22', 'P3-CCC33']);
  askQty.ask(A, [{ item: 'CT001 RED' }]);
  let r = await call(tools.cancelOrder, {}, A);
  check('cancel: cancelled, cart empty, told a new cart starts', r.cancelled && r.cart === 'empty' && /NEW cart/.test(r.newCart), r);
  check('cancel: enquiry and quantity question cleared', !es.openFor(A) && !askQty.get(A), es.openFor(A));
  await es.tick(bot, t0 + 30 * MIN);
  check('cancel: no summary of the old parts afterwards', !sent.length, sent);
  const second = fill(A, ['CT001 GREEN']);
  check('next part: a new cart with only it, serial 1', second.id !== first.id && second.lines.length === 1 && es.sessionFor(A, customer).lines.length === 1 && es.sessionFor(A, customer).lines[0].n === 1, es.sessionFor(A, customer));

  // 2. One part out: only that part, from the cart and the list.
  const B = '919811000102@cloud';
  fill(B, ['CT001 GREEN', 'CT001 RED', 'P1-AAA11']);
  r = await call(tools.removeFromOrder, { partNumber: 'CT001' }, B);
  check('"CT001" fits two parts: nothing removed, asked which', r.removed === false && r.askWhich.length === 2 && orders.findDraft(B).lines.length === 3, r);
  r = await call(tools.removeFromOrder, { partNumber: 'CT001 RED' }, B);
  check('"CT001 RED": only that one out', r.removed.join() === 'CT001 RED' && orders.findDraft(B).lines.map((l) => l.partNo).join() === 'CT001 GREEN,P1-AAA11', r);
  check('...off the list too, the others keep their serials', es.openFor(B).lines.filter((l) => l.state === 'open').map((l) => l.n).join() === '1,3', es.openFor(B).lines);
  r = await call(tools.removeFromOrder, { partNumber: 'ZZ999' }, B);
  check('a part not there: says nothing was removed', r.removed === false && r.notInCart && orders.findDraft(B).lines.length === 2, r);
  r = await call(tools.changeQuantity, { partNumber: 'P1-AAA11', qty: 0 }, B);
  check('quantity 0: out of cart and list', r.removed.join() === 'P1-AAA11' && es.openFor(B).lines.filter((l) => l.state === 'open').length === 1, r);

  // 3. No cart yet, only parts asked about.
  const C = '919811000103@cloud';
  es.record({ chatId: C, customer, lines: [line({ item: 'P1-AAA11', qty: 1 }), line({ item: 'P3-CCC33', qty: 1 })] }, t0);
  r = await call(tools.removeFromOrder, { partNumber: 'P3-CCC33' }, C);
  check('no cart: the part comes off the list', r.removed.join() === 'P3-CCC33', r);
  r = await call(tools.cancelOrder, {}, C);
  check('no cart: cancel clears the list', r.cancelled && !es.openFor(C), r);
  r = await call(tools.cancelOrder, {}, C);
  check('cancel again: nothing to cancel', r.cancelled === false && r.nothingToCancel, r);

  // 4. An agent's chat: another customer's list stays.
  const D = '919811000104@cloud';
  es.record({ chatId: D, customer, staff: true, lines: [line({ item: 'P1-AAA11', qty: 1 })] }, t0);
  es.record({ chatId: D, customer: { buyerId: 88, name: 'Other' }, staff: true, lines: [line({ item: 'P3-CCC33', qty: 1 })] }, t0);
  const od = orders.getOrCreateDraft(D, customer);
  od.portalCustomer = customer;
  od.lines.push(line({ item: 'P1-AAA11', qty: 1 }));
  orders.cancel(od);
  check('agent: only this customer\'s list goes', !es.sessionFor(D, customer) && es.sessionFor(D, { buyerId: 88 }).lines.length === 1, es.openFor(D));

  // 5. An order waiting for approval is cancelled: only its own parts leave the list.
  const E = '919811000105@cloud';
  const oe = fill(E, ['P1-AAA11']);
  oe.status = 'lossApproval';
  es.record({ chatId: E, customer, lines: [line({ item: 'P3-CCC33', qty: 1 })] }, t0);
  orders.cancel(oe);
  check('held order: the parts asked since stay', es.openFor(E) && es.openFor(E).lines.filter((l) => l.state === 'open').map((l) => l.partNo).join() === 'P3-CCC33', es.openFor(E));
  // ...and a cart that makes way for another customer's clears nothing.
  const G = '919811000106@cloud';
  orders.cancel(fill(G, ['P1-AAA11']), { switching: true });
  check('switching customers is not a cancel', Boolean(es.openFor(G)), es.openFor(G));

  // 6. Cancelled while a long list is being checked: nothing of it lands in a cart.
  const F = '919811000107@cloud';
  sent.length = 0;
  let open;
  gate = new Promise((ok) => { open = ok; });
  lj.start(bot, { chatId: F, phone: F.split('@')[0], customer, list: [{ text: 'P1AAA11', qty: 1 }, { text: 'P3CCC33', qty: 1 }] });
  await new Promise((ok) => setImmediate(ok));
  check('list is being checked', lj.checking(F));
  r = await call(tools.cancelOrder, {}, F);
  open();
  gate = null;
  for (let i = 0; i < 50; i++) await new Promise((ok) => setTimeout(ok, 10));
  check('list cancelled: no cart, nothing sent', r.cancelled && !lj.checking(F) && !((orders.findDraft(F) || {}).lines || []).length && !sent.length, { r, d: orders.findDraft(F), sent });
  await lj.finish({ bot, chatId: F, phone: F.split('@')[0], items: ['wiper'], answers: { wiper: 'P1-AAA11' }, part: 'prateek' });
  check('...a late answer starts no cart', !((orders.findDraft(F) || {}).lines || []).length && !sent.length, sent);

  // 7. The PDF: sections, in order, each part once.
  const PDFDocument = require('pdfkit');
  const words = [];
  const real = PDFDocument.prototype.text;
  PDFDocument.prototype.text = function (t, ...a) { words.push(String(t)); return real.call(this, t, ...a); };
  const mixed = Array.from({ length: 60 }, (_, i) => i + 1);
  const data = {
    customer, title: 'Stock enquiry',
    available: mixed.filter((n) => n % 2).map((n) => ({ n, partNo: 'IN' + n, name: 'Part ' + n, asked: 4, available: n === 5 ? 1 : 4 })),
    notAvailable: [{ n: 5, partNo: 'IN5', name: 'Part 5', short: 3 }, ...mixed.filter((n) => n % 2 === 0).map((n) => ({ n, partNo: 'OUT' + n, name: 'Part ' + n, short: 2 }))],
    notFound: [{ n: 61, text: 'XX99', qty: 1 }],
  };
  const buf = await require('../src/core/pdf').enquiryPdf(data);
  PDFDocument.prototype.text = real;
  const at = (w) => words.findIndex((x) => x.startsWith(w));
  const a = at('AVAILABLE ('), n = at('NOT AVAILABLE ('), f = at('NOT FOUND');
  check('PDF: three sections in order with counts', a > 0 && n > a && f > n && words[a] === 'AVAILABLE (30)' && words[n] === 'NOT AVAILABLE (30)', [words[a], words[n], words[f]]);
  check('PDF: every available part above, every other below', words.every((w, i) => (/^IN\d/.test(w) ? i > a && i < n : /^OUT\d/.test(w) ? i > n && i < f : true)), 0);
  check('PDF: each part once', new Set(words.filter((w) => /^(IN|OUT)\d/.test(w))).size === 60 && words.filter((w) => w === 'IN5').length === 1, 0);
  if (process.argv[2]) fs.writeFileSync(process.argv[2], buf);

  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(SCRATCH, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
