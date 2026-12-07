#!/usr/bin/env node
'use strict';
// ALREADY ORDERED: OUT OF THE CART (founder, 7 Nov: "if part is already ordered then bot don't show in cart remove
// that part in cart"; live, Orix: ORD-1711 drafted and nudged for 24 cans Alam had already punched as SO 237996).
// Made-up orders; nothing is sent. No database, WhatsApp, portal or model.
//
//   npm run test:repeat-drop
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-repeat-drop-test');
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
// The 4 Nov reminder schedule (5 min, 30 min, 3 h, 12 h, 7 days); the 7 Dec default is tested in test-cart-nudge.
process.env.CART_NUDGE_STEPS_MIN = '5,30,180,720';
process.env.CART_NUDGE_MAX_DAYS = '7';
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'CUSTOMER_BOT_NUMBER', 'WEBHOOK_RELAY_URL', 'WHAPI_URL', 'WHAPI_TOKEN', 'SENSIBOT_API_KEY']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const store = require('../src/store');
const portal = require('../src/integrations/dealerPortal');
const ro = require('../src/core/repeatOrder');
const nudge = require('../src/core/cartNudge');
// The reminder checks MRP and stock again first (test-nudge-fresh); here the portal says nothing, so the figures saved in the cart go.
require('../src/core/availability').resolve = async (lines) => lines.map(() => null);

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}
const t = (en, hi) => hi;
const GROUP = 'wag-120363000000000777@whapi';
const CUST = { name: 'Test Orix', buyerId: 7001 };
const istNow = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 19);
// The portal's recent orders: Alam's, made a little while ago, holding the oil.
let ROWS = [];
portal.recentOrders = async () => ROWS;
const line = (p, q = 12) => ({ partNo: p, item: p, qty: q, available: 30, source: 'portal', rate: 1302 });
const cart = (lines, x = {}) => ({ id: 'ORD-7711', chatId: GROUP, status: 'draft', portalCustomer: CUST, lines, createdAt: new Date().toISOString(), ...x });
const reset = (rows) => {
  ROWS = rows;
  store.orders().length = 0;
  require('../src/core/chatState').slot('repeatOrder.removed').delete(GROUP);
};
const alam = (parts) => [{ order_id: 3555, order_date: istNow(), customer_name: CUST.name, status: 'confirmed', do_status: 'confirmed', lines: parts.map((p) => ({ part_no: p, quantity: 12 })) }];

async function main() {
  console.log('[1] The cart and a recent order');
  reset(alam(['5W30 MOTUL 3.5L']));
  let o = cart([line('5W30 MOTUL 3.5L'), line('16510M65L10', 2)]);
  let r = await ro.dropRepeats(o, GROUP, t);
  check('the part already ordered is out of the cart', r && o.lines.length === 1 && o.lines[0].partNo === '16510M65L10', o.lines);
  check('...they are told where it is', /pehle se hai, isliye cart se hata diya/.test(r.text) && /\*5W30 MOTUL 3\.5L\* × 12 — order 3555/.test(r.text), r && r.text);
  check('...the rest stays', !r.empty);
  reset(alam(['5W30 MOTUL 3.5L']));
  o = cart([line('5W30 MOTUL 3.5L', 24)]);
  r = await ro.dropRepeats(o, GROUP, t);
  check('all of it already ordered (Orix): nothing left', r && r.empty && o.lines.length === 0 && /Cart mein ab kuch nahi bacha/.test(r.text), r);
  reset([]);
  o = cart([line('5W30 MOTUL 3.5L')]);
  check('nothing ordered recently: the cart as it was', (await ro.dropRepeats(o, GROUP, t)) === null && o.lines.length === 1);
  reset([{ ...alam(['5W30 MOTUL 3.5L'])[0], customer_name: 'Another Shop' }]);
  o = cart([line('5W30 MOTUL 3.5L')]);
  check("another customer's order: not theirs", (await ro.dropRepeats(o, GROUP, t)) === null);
  reset([{ ...alam(['5W30 MOTUL 3.5L'])[0], status: 'cancelled' }]);
  o = cart([line('5W30 MOTUL 3.5L')]);
  check('a cancelled order: not an order', (await ro.dropRepeats(o, GROUP, t)) === null);

  console.log('\n[2] They want it again');
  reset(alam(['5W30 MOTUL 3.5L']));
  await ro.dropRepeats(cart([line('5W30 MOTUL 3.5L')]), GROUP, t);
  o = cart([line('5W30 MOTUL 3.5L')], { id: 'ORD-7712' });
  check('added again after being told: it stays', (await ro.dropRepeats(o, GROUP, t)) === null && o.lines.length === 1);

  console.log('\n[3] The nudge (ORD-1711)');
  reset(alam(['5W30 MOTUL 3.5L']));
  o = cart([line('5W30 MOTUL 3.5L', 24)]);
  store.orders().push(o);
  const at = Date.parse('2026-11-07T07:30:00Z'); // 13:00 IST
  nudge.arm(GROUP, o.id, 'draft', at - 60 * 60 * 1000);
  const sent = [];
  const bot = { transport: { sendToChat: async (c, x) => (sent.push(x), 'id') } };
  await nudge.tick(bot, at);
  check('already ordered: told once, no nudge', sent.length === 1 && /pehle se hai/.test(sent[0]) && !/wait kar raha hai/.test(sent[0]), sent);
  check('...the cart closed and the nudges stop', o.status === 'cancelled' && !nudge.get(GROUP));
  sent.length = 0;
  reset([]);
  o = cart([line('16510M65L10', 2)]);
  store.orders().push(o);
  nudge.arm(GROUP, o.id, 'draft', at - 60 * 60 * 1000);
  await nudge.tick(bot, at);
  check('nothing ordered: the nudge as before', sent.length === 1 && /wait kar raha hai/.test(sent[0]) && o.status === 'draft', sent);

  console.log(`\n${failures ? failures + ' failed' : 'all passed'}, ${passes} passed`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
