#!/usr/bin/env node
'use strict';
// A customer with a group hears only there (founder, 23 Nov): the payment reminder goes to the group, and a bill whose
// PDF is not ready is tried again in the group, never sent 1:1. No real portal, Odoo, Gemini or WhatsApp.
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'grouponly-'));
Object.assign(process.env, { DATA_DIR: scratch, SHARED_DIR: scratch, DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHATSAPP_ACCESS_TOKEN: '', WHAPI_TOKEN: '' });

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : '')); }
};

const gc = require('../src/core/groupCustomer');
const esc = require('../src/core/escalation');
const odoo = require('../src/integrations/odoo');
const payments = require('../src/core/payments');
const portal = require('../src/integrations/dealerPortal');
const GROUP = 'wag-120363400000000077@whapi';
gc.groupFor = (id) => (Number(id) === 343 ? GROUP : null);
esc.windowOpen = () => false; // nobody has written in 24 hours
odoo.enabled = () => true;
payments.qr = async () => ({ buffer: Buffer.from('qr'), mime: 'image/png' });

const out = [];
const bot = { transport: {
  sendToChat: async (chat, text) => { out.push({ chat, text }); return 'id' + out.length; },
  sendImage: async (chat) => { out.push({ chat, image: true }); return 'img'; },
  sendText: async (chat, text) => { out.push({ chat, text }); return 'id'; },
  sendTemplate: async (chat) => { out.push({ chat, template: true }); return 'tpl'; },
  sendDocumentTemplate: async (chat) => { out.push({ chat, docTemplate: true }); return 'dt'; },
  sendDocument: async (chat, buf, file) => { out.push({ chat, file }); return 'doc'; },
} };

(async () => {
  console.log('[reminder]');
  const R = require('../src/core/collectionReminders');
  const due = (accountId, name, phone) => ({ name, phone, accountId, dueAmount: 44846, totalDue: 44846, collectDate: '2026-11-25', invoices: [{ name: 'CT-DL-26-27/4000' }] });
  const r = await R.run(bot, { list: [due(343, 'M/S Khalsa Motors', '919811106540'), due(500, 'No Group Motors', '919811100000')] });
  check('a customer with a group: the reminder goes to the group, though they have not written in 24 h — the bill, no amount (28 Nov)', out.some((x) => x.chat === GROUP && String(x.text || '').includes('CT-DL-26-27/4000') && !/44,846/.test(x.text || '')) && out.some((x) => x.chat === GROUP && x.image), out);
  check('...nothing to their own number', !out.some((x) => String(x.chat).includes('9811106540')), out);
  check('a customer with no group, not written in 24 h: skipped as before', !out.some((x) => String(x.chat).includes('9811100000')) && (r.skipped || []).some((s) => s.name === 'No Group Motors'), r.skipped);

  console.log('[bill]');
  out.length = 0;
  let ready = false;
  portal.invoicePdf = async () => (ready ? Buffer.from('%PDF bill') : null);
  const ou = require('../src/core/orderUpdates');
  const realSet = global.setTimeout;
  const timers = [];
  global.setTimeout = (fn, ms) => { if (ms >= 60000) { timers.push({ fn, ms }); return { unref() {} }; } return realSet(fn, ms); };
  const told = await ou._tellBill(bot, '919891055003', { so: '4033', invoiceNo: 'CT-DL-26-27/4700', buyerId: 343, firm: 'M/S Khalsa Motors' });
  check('bill PDF not ready, customer has a group: not sent anywhere now', told === false && !out.length, out);
  check('...a retry is set for the group, in 2 minutes', timers.length === 1 && timers[0].ms === 2 * 60 * 1000, timers.map((t) => t.ms));
  const again = await ou._tellBill(bot, '919891055003', { so: '4033', invoiceNo: 'CT-DL-26-27/4700', buyerId: 343, firm: 'M/S Khalsa Motors' });
  check('...a second call meanwhile sets no second retry', again === false && timers.length === 1, timers.length);
  ready = true;
  await timers[0].fn();
  global.setTimeout = realSet;
  check('the retry posts the bill in the group', out.some((x) => x.chat === GROUP && x.file), out);
  check('...and never 1:1 (no template, no file to the number)', !out.some((x) => String(x.chat).includes('9891055003')), out);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('ERROR', e); process.exit(1); });
