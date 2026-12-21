'use strict';
// Order status (founder, 17 Nov: "i want customer and his agent get order status if he has no group and if he has
// group then all update goes only in group").
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-status-ga-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const store = require('../src/store');
const portal = require('../src/integrations/dealerPortal');
const ou = require('../src/core/orderUpdates');
const cache = require('../src/core/portalOrderCache');
const gc = require('../src/core/groupCustomer');
const esc = require('../src/core/escalation');
const ca = require('../src/core/customerAgent');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
(async () => {
  const now = new Date().toISOString();
  const X = '919217030415'; // punched it
  const Z = '919811122222'; // the customer's agent on the portal
  store.orders = () => [
    { id: 'ORD-G', soNumber: '5001', status: 'confirmed', createdAt: now, punchedBy: X, portalCustomer: { name: 'Group Motors', buyerId: 1, phone: '9810000001' }, chatId: X + '@cloud' },
    { id: 'ORD-N', soNumber: '5002', status: 'confirmed', createdAt: now, punchedBy: X, portalCustomer: { name: 'ABC Auto', buyerId: 2, phone: '9810000002' }, chatId: X + '@cloud' },
  ];
  const GROUP = 'wag-120363400000000009@whapi';
  gc.groupFor = (id) => (Number(id) === 1 ? GROUP : null);
  ca.agentFor = async (id) => (Number(id) === 2 ? { name: 'Z Agent', phone: Z } : { name: 'Z Agent', phone: Z });
  esc.windowOpen = () => true;
  cache.read = async () => null;
  ou._seen.set('5001', { stage: 'packed', at: Date.now(), sent: { bill: 1 } });
  ou._seen.set('5002', { stage: 'packed', at: Date.now(), sent: { bill: 1 } });
  const out = [];
  const bot = { transport: {
    sendToChat: async (chat, text) => { out.push({ chat, text }); return 'id' + out.length; },
    sendImage: async (chat, buf, mime, caption) => { out.push({ chat, image: mime, caption }); return 'img'; },
    sendDocument: async (chat, buf, name, mime, caption) => { out.push({ chat, doc: name, text: caption || '' }); return 'doc'; },
    sendText: async (to, text) => { out.push({ to, text }); return 'txt'; },
  }, recordOutgoing: () => {} };
  const row = (id, extra) => ({ order_id: id, odoo_so_name: 'S' + id, dispatched_at: '2026-11-17T09:51:45', invoice_no: 'BILL-' + id, transporter: 'Kuldeep', ...extra });

  // Dispatched.
  portal._setMockLookups({ dispatches: [row(5001, { status: 'dispatched' }), row(5002, { status: 'dispatched' })], pods: {} });
  await ou.runOnce(bot);
  check('group customer: dispatched posted in the group', out.some((x) => x.chat === GROUP && /Order 5001/.test(x.text) && /dispatch ho gaya/.test(x.text) && /\.pdf$/.test(x.doc || '')), out); // with the bill (17 Dec)
  check('...and nothing to the customer number or agent', !out.some((x) => x.to && (/9810000001/.test(x.to) || (x.text && /5001/.test(x.text)))), out);
  check('no group: the customer is told on their number', out.some((x) => /9810000002/.test(x.to || x.chat || '') && /Aapka Order 5002/.test(x.text)), out);
  check('no group: the agent Z is told, naming the customer', out.some((x) => x.to === Z && /ABC Auto · Order 5002/.test(x.text) && /dispatch ho gaya/.test(x.text)), out);
  check('the agent who punched it (X) is not sent it', !out.some((x) => x.to === X), out);

  // Delivered.
  out.length = 0;
  portal._setMockLookups({ dispatches: [row(5001, { status: 'delivered', delivered_at: '2026-11-17T11:00:00', pod_id: 9, pod_outcome_type: 'delivered' }), row(5002, { status: 'delivered', delivered_at: '2026-11-17T11:00:00' })], pods: { 5001: { found: true, orderId: 5001, buffer: Buffer.from('x'), mime: 'image/jpeg', invoiceNo: 'BILL-5001', outcome: 'delivered' } } });
  await ou.runOnce(bot);
  check('group customer: delivered with signed bill in the group', out.some((x) => x.chat === GROUP && /deliver ho gaya/.test(x.text || '')) && out.some((x) => x.chat === GROUP && x.image), out);
  check('no group: customer told delivered', out.some((x) => x.to && /9810000002/.test(x.to) && /deliver ho gaya/.test(x.text)), out);
  check('no group: agent Z told delivered (no "write here" ask)', out.some((x) => x.to === Z && /ABC Auto · Order 5002 · SO S5002 deliver ho gaya/.test(x.text) && !/likhiye/.test(x.text)), out);
  out.length = 0;
  await ou.runOnce(bot);
  check('next round: nothing again', !out.length, out);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
