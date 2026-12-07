'use strict';
// Delivered: in the customer's group only the delivered message, with the signed bill a must; the orders' stages from
// one dispatch-list read a round (founder, 17 Nov).
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-delivered-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const store = require('../src/store');
const portal = require('../src/integrations/dealerPortal');
const ou = require('../src/core/orderUpdates');
const cache = require('../src/core/portalOrderCache');
const gc = require('../src/core/groupCustomer');
const esc = require('../src/core/escalation');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };

(async () => {
  const now = new Date().toISOString();
  store.orders = () => [
    { id: 'ORD-A', soNumber: '3863', status: 'confirmed', createdAt: now, portalCustomer: { name: 'DELHI AUTOMOBILES SPARES', buyerId: 8980, phone: '9810744300' }, chatId: '919217030415@cloud' },
    { id: 'ORD-B', soNumber: '3934', status: 'confirmed', createdAt: now, portalCustomer: { name: 'Bansal Auto Parts', buyerId: 179, phone: '9990334451' }, chatId: '919217030415@cloud' },
  ];
  const GROUP = 'wag-120363400000000001@whapi';
  gc.groupFor = (id) => (Number(id) === 8980 ? GROUP : null);
  esc.windowOpen = () => true;
  let reads = 0;
  cache.read = async () => { reads++; return null; };
  let listCalls = 0;
  const wasList = portal.dispatchList;
  portal.dispatchList = async (...a) => { listCalls++; return wasList(...a); };
  const row3863 = { order_id: 3863, odoo_so_name: '238227', status: 'delivered', tracker_status: 'delivered', dispatched_at: '2026-11-17T09:51:45', delivered_at: '2026-11-17T11:44:48.672569', invoice_no: 'CT-DL-26-27/4540', transporter: 'Kuldeep Saini', planned_vehicle_no: 'DL1LAP2567', pod_id: 1891, pod_outcome_type: 'delivered', updated_at: '2026-11-17T11:44:48' };
  const row3934 = { order_id: 3934, odoo_so_name: '238277', status: 'delivered', dispatched_at: '2026-11-16T11:44:03', delivered_at: '2026-11-17T00:20:19', invoice_no: 'CT-DL-26-27/4559', transporter: 'Kuldeep Saini', pod_id: 1876, pod_outcome_type: 'delivered', updated_at: '2026-11-17T00:20:19' };
  // Seen before as dispatched (a first sight is only noted).
  ou._seen.set('3863', { stage: 'dispatched', at: Date.now(), sent: { bill: 1, dispatched: 1 } });
  ou._seen.set('3934', { stage: 'dispatched', at: Date.now(), sent: { bill: 1, dispatched: 1 } });

  const out = [];
  const bot = { transport: {
    sendToChat: async (chat, text) => { out.push({ chat, text }); return 'id' + out.length; },
    sendImage: async (chat, buf, mime, caption) => { out.push({ chat, image: mime, caption }); return 'img'; },
    sendDocument: async (chat, buf, name, mime, caption) => { out.push({ chat, doc: name, caption }); return 'doc'; },
    sendText: async (to, text) => { out.push({ to, text }); return 'txt'; },
  }, recordOutgoing: () => {} };

  // Round 1: delivered, but the signed bill is not on the portal yet.
  portal._setMockLookups({ dispatches: [row3863, row3934], pods: {} });
  await ou.runOnce(bot);
  check('one dispatch-list read for the round, no order read one by one', listCalls === 1 && reads === 0, { listCalls, reads });
  check('no signed bill yet: nothing in the group', !out.some((x) => x.chat === GROUP), out);
  check('...and it is not marked told', !ou._seen.get('3863').sent.delivered);
  check('a customer with no group is told on their number, as before', out.some((x) => x.to && /9990334451/.test(x.to) && /deliver ho gaya/.test(x.text)), out);

  // Round 2: the signed bill is up.
  out.length = 0;
  portal._setMockLookups({ dispatches: [row3863, row3934], pods: { 3863: { found: true, orderId: 3863, podId: 1891, buffer: Buffer.from('x'), mime: 'image/jpeg', invoiceNo: 'CT-DL-26-27/4540', outcome: 'delivered' } } });
  await ou.runOnce(bot);
  const msg = out.find((x) => x.chat === GROUP && x.text);
  const want = ['✅ *Aapka order deliver ho gaya*', 'Order 3863 · SO 238227', '🧾 Bill no.: CT-DL-26-27/4540', '📅 Delivered: 17 Nov, 11:44 am', '👤 Delivered by: Kuldeep Saini', '🚐 Vehicle no.: DL1LAP2567', '📎 Signed bill neeche hai 👇'].join('\n');
  check('the group gets the delivered message, as written', msg && msg.text === want, msg);
  check('...then the signed bill, captioned with the bill no.', out.some((x) => x.chat === GROUP && x.image === 'image/jpeg' && x.caption === 'Signed bill — CT-DL-26-27/4540'), out);
  check('...and nothing to the customer\'s own number', !out.some((x) => x.to && /9810744300/.test(x.to)), out);
  check('...marked told', Boolean(ou._seen.get('3863').sent.delivered));
  out.length = 0;
  await ou.runOnce(bot);
  check('next round: not sent again', !out.length, out);

  // A GROUP UNDER TAKEOVER still gets the delivered message and the signed bill (founder, 7 Dec: "Yes, let them go").
  const takeover = require('../src/core/takeover');
  takeover.set(GROUP, true, { by: 'test' });
  const tr = bot.transport;
  const held = { sendToChat: tr.sendToChat, sendImage: tr.sendImage };
  tr.sendToChat = async (chat, text) => (takeover.blocks(chat) ? null : held.sendToChat(chat, text));
  tr.sendImage = async (chat, ...a) => (takeover.blocks(chat) ? null : held.sendImage(chat, ...a));
  check('a taken-over group blocks an ordinary bot send', takeover.blocks(GROUP) === true);
  check('...but not an order document\'s', (await takeover.asOrderDocs(async () => takeover.blocks(GROUP))) === false);
  ou._seen.set('3863', { stage: 'dispatched', at: Date.now(), sent: { bill: 1, dispatched: 1 } });
  out.length = 0;
  portal._setMockLookups({ dispatches: [row3863], pods: { 3863: { found: true, orderId: 3863, podId: 1891, buffer: Buffer.from('x'), mime: 'image/jpeg', invoiceNo: 'CT-DL-26-27/4540', outcome: 'delivered' } } });
  await ou.runOnce(bot);
  check('taken-over group: the delivered message still goes', out.some((x) => x.chat === GROUP && /deliver ho gaya/.test(x.text || '')), out);
  check('...with the signed bill', out.some((x) => x.chat === GROUP && x.image), out);
  check('...and the takeover stays on', takeover.active(GROUP) === true);
  takeover.set(GROUP, false, { by: 'test' });
  tr.sendToChat = held.sendToChat;
  tr.sendImage = held.sendImage;

  // A rejection POD is no delivery.
  ou._seen.set('3863', { stage: 'dispatched', at: Date.now(), sent: { bill: 1, dispatched: 1 } });
  out.length = 0;
  portal._setMockLookups({ dispatches: [row3863], pods: { 3863: { found: true, orderId: 3863, buffer: Buffer.from('x'), mime: 'image/jpeg', outcome: 'item_rejection' } } });
  await ou.runOnce(bot);
  check('a signed bill for items rejected is not sent as delivered', !out.some((x) => x.chat === GROUP), out);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
