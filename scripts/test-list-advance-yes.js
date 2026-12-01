#!/usr/bin/env node
'use strict';
// NOTHING IN STOCK -> ONE CARD, AND ITS "Advance order book kar dun?" IS A REAL QUESTION (live, 1 Dec, Ronak, BALAJI
// EXTRUSION MACHINES: his "haan" went to the model and the account card came back; nothing was booked. Founder's
// sample, 1 Dec: no empty "Order punch" card, the ETA on "Advance order", 👉 haan / nahi).
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-list-adv-'));
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN']) process.env[k] = '';
const orders = require('../src/core/orders');
const listJob = require('../src/core/listJob');
const ei = require('../src/core/etaInquiry');

let fails = 0;
const check = (n, ok, d) => { console.log((ok ? '  PASS ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(d).slice(0, 400))); if (!ok) fails++; };
const sent = [];
const bot = { key: 'customer', transport: { sendToChat: async (c, x) => { sent.push(x); return 'id' + sent.length; } }, bookAdvanceNow: async () => ({ booked: true, orderNo: 'ADV-1' }) };
const customer = { buyerId: 5001, name: 'BALAJI EXTRUSION MACHINES', phone: '918851955907' };
const P = (partNo, available) => ({ partNo, item: partNo, qty: 1, qtyKnown: true, available, source: available ? 'portal' : 'unavailable', mrp: 100 });
const show = (x) => console.log(x.split('\n').map((l) => '      | ' + l).join('\n'));

(async () => {
  const A = '919289015770@cloud';
  const o = orders.getOrCreateDraft(A, { customer });
  orders.addLines(o, [P('C1090737F', 0), P('415069710', 0), P('6244093090', 0)]);
  await listJob._sendList(bot, { chatId: A, phone: '919289015770', customer, list: [] });
  sent.forEach(show);
  check('one card, no empty "Order punch"', sent.length === 1 && !/Order punch/.test(sent[0]), sent);
  const c = sent[0] || '';
  check('heading with the customer', c.startsWith('❌ *Stock mein nahi* — BALAJI EXTRUSION MACHINES'), c);
  check('ETA on "Advance order", numbers in bold', c.includes('📦 *Advance order* — ETA ~') && c.includes('1. *C1090737F* × 1'), c);
  check('asks, then 👉 haan / nahi', c.includes('Advance order book kar dun?') && c.endsWith('👉 *haan* / *nahi*'), c);
  const rec = ei.get(A);
  check('the question is open for the "haan"', rec && rec.lines.length === 3, rec);

  // Something in stock: the order card, then the advance card, as before; no advance question opened yet.
  const B = '919000000111@cloud';
  sent.length = 0;
  const o2 = orders.getOrCreateDraft(B, { customer });
  orders.addLines(o2, [P('42431M55R00', 5), P('17871M67L00', 0)]);
  await listJob._sendList(bot, { chatId: B, phone: '919000000111', customer, list: [] });
  check('part in stock: order card then advance card', sent.length === 2 && sent[0].includes('Order punch'), sent);
  check('part in stock: no advance question opened yet', !ei.get(B), ei.get(B));

  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(SCRATCH, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
