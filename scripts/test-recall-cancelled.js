#!/usr/bin/env node
'use strict';
// "recall ORD-…" brings back an order cancelled the same day, in the chat that made it (26 Nov, ORD-2082).
// No real portal, Gemini or WhatsApp.
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'recallc-'));
Object.assign(process.env, { DATA_DIR: scratch, SHARED_DIR: scratch, DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHATSAPP_ACCESS_TOKEN: '', WHAPI_TOKEN: '' });

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : '')); }
};

const store = require('../src/store');
const availability = require('../src/core/availability');
const CustomerBot = require('../src/bots/customerBot');
availability.resolve = async (items) => items.map((x) => ({ item: x.item, partNo: x.item, qty: x.qty, available: 5, price: 89, source: 'portal' }));

const CHAT = '919217030415@cloud';
const mkOrder = (id, extra) => {
  const o = { id, chatId: CHAT, status: 'cancelled', createdAt: new Date().toISOString(), portalCustomer: { buyerId: 462, name: 'Priyanka Motors' }, lines: [{ partNo: '16510M68K20', item: '16510M68K20', qty: 2 }], ...extra };
  store.orders().push(o);
  return o;
};
const today = mkOrder('ORD-9001', { cancelledAt: new Date().toISOString() });
mkOrder('ORD-9002', { cancelledAt: new Date(Date.now() - 2 * 86400000).toISOString(), createdAt: new Date(Date.now() - 2 * 86400000).toISOString() });
mkOrder('ORD-9003', { chatId: '919999999999@cloud', cancelledAt: new Date().toISOString() });

const released = [];
const fake = Object.create(CustomerBot.prototype);
fake.key = 'customer';
fake.releaseHeldOrder = async (order, opts) => { released.push({ id: order.id, opts }); return { en: 'placed', hi: 'place ho gaya' }; };
const t = (en) => en;
const m = { chatId: CHAT, from: '919217030415' };

(async () => {
  check('an order cancelled today in this chat is found', fake.cancelledToday(m, 'ORD-9001') === today);
  check('...one cancelled 2 days ago is not', fake.cancelledToday(m, 'ORD-9002') === null);
  check("...another chat's is not", fake.cancelledToday(m, 'ORD-9003') === null);

  const out = [];
  const reply = async (x) => { out.push(x); return true; };
  await fake.handleRecall(m, 'ORD-9001', reply, t);
  check('recall shows today\'s stock and asks to punch', /cancelled today/.test(out[0] || '') && /16510M68K20 x2 — available/.test(out[0] || '') && /Punch it\?/.test(out[0] || ''), out);

  await fake.punchRecalled(m, 'ORD-9001', reply, t, { orderId: 'ORD-9001', cancelled: true });
  check('...its yes punches it the held-order way', released.length === 1 && released[0].id === 'ORD-9001' && today.recalledFromCancel, released);

  out.length = 0;
  await fake.handleRecall(m, 'ORD-9002', reply, t);
  check('an old cancelled order: the usual "which enquiry?"', /Which enquiry/.test(out[0] || ''), out);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('ERROR', e); process.exit(1); });
