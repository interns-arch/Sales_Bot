#!/usr/bin/env node
'use strict';
// A PART PUNCHED OUTSIDE THE ENQUIRY'S YES LEAVES THE OPEN LIST (founder, 7 Dec; live, Kalra Motors: 82202M74LA3
// punched as order 5051, then the 12- and 14-part enquiry PDFs listed it as available again and asked to punch it).
// Nothing is sent.   node scripts/test-enquiry-ordered.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-enq-ord-'));
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'ENQUIRY_FLOW']) process.env[k] = '';
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
require('dotenv').config = () => ({});

let fails = 0;
const check = (n, ok, d) => { console.log((ok ? '  PASS ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(d).slice(0, 500))); if (!ok) fails++; };
const line = (partNo, available, qty = 1) => ({ item: partNo, partNo, qty, partName: 'Door Latch', mrp: 1650, rate: 1452, pricedForCustomer: true, available, source: available > 0 ? 'portal' : 'unavailable' });

(async () => {
  const es = require('../src/core/enquirySession');
  const G = 'wag-120363022034790269@whapi';
  const kalra = { buyerId: 102, name: 'Kalra Motors' };
  const other = { buyerId: 7, name: 'Other' };
  es.record({ chatId: G, customer: kalra, lines: [line('11910M69R00', 0, 2), line('82202M74LA3', 1), line('82201M74LA3', 0), line('71821M69R00', 3, 3)] });
  es.record({ chatId: G, customer: other, lines: [line('82202M74LA3', 1)] });

  const done = es.ordered(G, 102, ['82202m74la3']);
  check('the punched part is closed as ordered', done.length === 1 && done[0].state === 'ordered', done);
  const s = es.sessionFor(G, kalra);
  const open = s.lines.filter((l) => l.state === 'open').map((l) => l.partNo);
  check('the others stay open', open.join() === '11910M69R00,82201M74LA3,71821M69R00', open);
  check('PDF no longer lists it', !JSON.stringify(es.pdfData(s).data).includes('82202M74LA3'), es.pdfData(s).data);
  check('a yes orders only what is still open', !es.orderItems(s).some((i) => i.partNumber === '82202M74LA3'), es.orderItems(s));
  check('another customer in the chat keeps theirs', es.sessionFor(G, other).lines[0].state === 'open', es.sessionFor(G, other).lines);
  check('nothing to close: empty', es.ordered(G, 102, ['82202M74LA3']).length === 0 && es.ordered(null, 1, ['X']).length === 0);

  console.log(fails ? `${fails} failed` : 'all passed');
  fs.rmSync(SCRATCH, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})();
