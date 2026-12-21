#!/usr/bin/env node
'use strict';
// CHANGE, THEN BILL (founder, 21 Dec; Vinod Automobile Reg, ORD-2778): "2pcs bill kar dijiye" for the part just shown
// adds it and punches, with no second "sahi hai?"; naming one line never drops the other.
//   node scripts/test-change-and-bill.js
const os = require('os');
const path = require('path');
const fs = require('fs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'changebill-'));
Object.assign(process.env, { DATA_DIR: tmp, SHARED_DIR: tmp, WA_CLOUD_TOKEN: '', DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHAPI_TOKEN: '' });
let fails = 0;
const check = (name, ok, got) => { console.log((ok ? '  PASS ' : '  FAIL ') + name + (ok ? '' : '  ' + JSON.stringify(got || '').slice(0, 200))); if (!ok) fails++; };
(async () => {
  const ai = require('../src/core/ai');
  const pc = require('../src/core/punchCheck');
  let asked = 0;
  let answer = 'change_and_yes';
  ai._setModel(async (sys, user) => { asked++; return { decision: answer, why: 'test' }; });
  const order = { id: 'ORD-T9', lines: [{ partNo: '45201M65M01', qty: 1, rate: 1360 }] };
  const msg = { id: 'm1', text: '2pcs bill kar dijiye' };
  const r1 = await pc.check({ message: msg, order, chatId: 'wag-1@whapi' });
  check('first reading: change named, nothing punched yet', !r1.go && r1.decision === 'change_and_yes', r1);
  const note = JSON.parse(pc.notGoNote(r1, 'confirm_order')).note;
  check('agent told: make the change, then yes again, never drop a line', /answer "yes" again/.test(note) && /NEVER remove any other line/.test(note), note);
  const r2 = await pc.check({ message: msg, order, chatId: 'wag-1@whapi' });
  check('cart not changed yet: still not punched', !r2.go, r2);
  order.lines.push({ partNo: '45202M83B00', qty: 2, rate: 467.5 });
  const r3 = await pc.check({ message: msg, order, chatId: 'wag-1@whapi' });
  check('cart changed: the same message punches', r3.go === true, r3);
  check('model read the message once only', asked === 1, asked);
  answer = 'change';
  const r4 = await pc.check({ message: { id: 'm2', text: '3 karo' }, order, chatId: 'wag-1@whapi' });
  order.lines[1].qty = 3;
  const r5 = await pc.check({ message: { id: 'm2', text: '3 karo' }, order, chatId: 'wag-1@whapi' });
  check('a plain change (no bill word) still waits for a yes', !r4.go && !r5.go, r5);
  check('prompt: one line named never drops the others', /NEVER means "drop the other lines"/.test(pc._internals.SYSTEM));
  console.log(fails ? `${fails} FAILED` : 'all passed');
  process.exit(fails ? 1 : 0);
})();
