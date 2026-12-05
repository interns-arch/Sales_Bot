'use strict';
// EVERY WAY AN ORDER COULD BE PUNCHED TWICE (founder, 30 Nov: "test all the case where twice order not punch"; live,
// ORD-2166 / JAGDAMBE CAR SHINGAR: orders 4708 and 4718). Every punch — the agent's place_order, the desk's confirm,
// the Draft SO "haan", an approver's OK, a held order released, the loss follow-up — goes through orders.confirm;
// these cases drive it with a portal faked in memory.
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-nodouble-' + process.pid);
fs.rmSync(D, { recursive: true, force: true });
fs.mkdirSync(D, { recursive: true });
fs.writeFileSync(path.join(D, 'state.json'), '{}');
process.env.DATA_DIR = D;
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHAPI_TOKEN']) delete process.env[k];
process.env.ORDER_CONFIRM_ENABLED = 'true'; // as live: punches go to the (faked) portal
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };

const store = require('../src/store');
const portal = require('../src/integrations/dealerPortal');
require('../src/core/lossBilling').checkOrder = async () => null;
require('../src/core/orderMap').record = async () => true;
require('../src/core/availability').resolve = async (ls) => ls.map((l) => ({ ...l, partNo: l.partNo || l.item, available: 9, source: 'portal', rate: 10 }));

// THE PORTAL: every order it makes is kept; `mode` says how the next punch answers.
const made = [];
let mode = 'ok'; // ok | lost (made, answer lost) | refused (4xx, nothing made) | down (5xx, nothing made) | slow (made after a delay)
portal.confirm = async (o) => {
  const parts = o.lines.map((l) => l.partNo).sort().join('|');
  const make = () => { const id = String(5000 + made.length + 1); made.push({ order_id: id, at: Date.now(), parts, buyer: o.portalCustomer.buyerId }); return id; };
  if (mode === 'refused') { const e = new Error('Dealer Portal POST /orders -> HTTP 422 invalid'); e.status = 422; throw e; }
  if (mode === 'down') { const e = new Error('Dealer Portal POST /orders -> HTTP 502'); e.status = 502; throw e; }
  if (mode === 'lost') { make(); throw new Error('the operation was aborted due to timeout'); }
  if (mode === 'slow') { await new Promise((r) => setTimeout(r, 40)); }
  return { soNumber: make() };
};
portal.punchedAlready = async (o, since) => {
  const parts = o.lines.map((l) => l.partNo).sort().join('|');
  const hit = made.find((x) => x.at >= since && x.parts === parts && x.buyer === o.portalCustomer.buyerId);
  return hit ? hit.order_id : null;
};
const freshOrders = () => {
  delete require.cache[require.resolve('../src/core/orders')];
  return require('../src/core/orders');
};
let orders = freshOrders();
let n = 0;
const cart = (parts = ['990J0M66TPX010', '37480M62S10'], buyerId = 8733) => {
  const o = { id: 'ORD-T' + ++n, chatId: '917042722002@cloud', status: 'draft', lines: parts.map((p) => ({ partNo: p, item: p, qty: 1, available: 5, source: 'portal', rate: 10 })), portalCustomer: { buyerId, name: 'Customer ' + buyerId }, createdAt: new Date().toISOString(), quotedAt: Date.now() };
  store.orders().push(o);
  return o;
};
const count = () => made.length;
const tryConfirm = async (o, opts) => { try { return await orders.confirm(o, opts); } catch (e) { return { error: e.message }; } };

(async () => {
  // 1. Two "haan" at the same moment (two messages, or a message and a button).
  mode = 'slow';
  let o = cart();
  let c0 = count();
  const [a, b] = await Promise.all([tryConfirm(o), tryConfirm(o)]);
  check('1. two "haan" at once: one portal order', count() - c0 === 1 && (a.busy || b.busy), { a, b, made: count() - c0 });

  // 2. "haan" again after it is placed (the agent, the customer, an approver's second OK).
  mode = 'ok';
  c0 = count();
  const again = await tryConfirm(o);
  check('2. a second "haan" after it is placed: no new order, the same number', count() === c0 && again.alreadyPlaced && again.soNumber === o.soNumber, again);

  // 3. The answer is lost (timeout), the portal made it; "haan" again.
  o = cart(['A1', 'B2']);
  mode = 'lost';
  c0 = count();
  const lost = await tryConfirm(o);
  mode = 'ok';
  const retry = await tryConfirm(o);
  check('3. answer lost, then "haan" again: the portal order is taken, not a second', count() - c0 === 1 && lost.error && retry.alreadyPunched && retry.soNumber === made[made.length - 1].order_id, { lost, retry, made: count() - c0 });

  // 4. A restart in between (the in-memory lock is gone; the mark on disk is not) — the live ORD-2166 case.
  o = cart(['C3', 'D4']);
  mode = 'lost';
  c0 = count();
  await tryConfirm(o);
  orders = freshOrders(); // the restart
  mode = 'ok';
  const afterRestart = await tryConfirm(o);
  check('4. restart mid-punch, then "haan" again: no second order (ORD-2166)', count() - c0 === 1 && afterRestart.alreadyPunched, { afterRestart, made: count() - c0 });

  // 5. The portal refuses (4xx): nothing was made, so "haan" again punches — once.
  o = cart(['E5']);
  mode = 'refused';
  c0 = count();
  const ref = await tryConfirm(o);
  mode = 'ok';
  const after = await tryConfirm(o);
  check('5. portal refused, then fixed and "haan": exactly one order', ref.error && count() - c0 === 1 && after.soNumber && !after.alreadyPunched, { ref, after });

  // 6. The portal was down (5xx) and made nothing: the retry punches once, not zero, not two.
  o = cart(['F6']);
  mode = 'down';
  c0 = count();
  await tryConfirm(o);
  mode = 'ok';
  const up = await tryConfirm(o);
  check('6. portal down then up: one order', count() - c0 === 1 && up.soNumber, { up, made: count() - c0 });

  // 7. The same parts ordered earlier, in another order: not mistaken for this one (it is punched).
  const earlier = cart(['G7']);
  mode = 'ok';
  await tryConfirm(earlier);
  await new Promise((r) => setTimeout(r, 5));
  o = cart(['G7']);
  o.punchSentAt = Date.now();
  c0 = count();
  const second = await tryConfirm(o);
  check('7. an earlier order with the same parts is not taken for this one', count() - c0 === 1 && second.soNumber !== earlier.soNumber, { second, earlier: earlier.soNumber });

  // 8. Another customer's order with the same parts: never taken.
  const other = cart(['H8'], 1111);
  mode = 'lost';
  await tryConfirm(other);
  o = cart(['H8'], 2222);
  o.punchSentAt = Date.now() - 1000;
  mode = 'ok';
  c0 = count();
  const own = await tryConfirm(o);
  check("8. another customer's order is never taken for this one", count() - c0 === 1 && !own.alreadyPunched, own);

  // 9. A mark more than a day old: an ordinary punch.
  o = cart(['I9']);
  o.punchSentAt = Date.now() - 25 * 60 * 60 * 1000;
  c0 = count();
  const old = await tryConfirm(o);
  check('9. a day-old mark: an ordinary punch', count() - c0 === 1 && !old.alreadyPunched, old);

  // 10. Lost twice, then a third "haan": still one order.
  o = cart(['J10', 'K11']);
  mode = 'lost';
  c0 = count();
  await tryConfirm(o);
  await tryConfirm(o);
  mode = 'ok';
  const third = await tryConfirm(o);
  check('10. lost, "haan", lost again, "haan": one order only', count() - c0 === 1 && (third.alreadyPunched || third.alreadyPlaced), { third, made: count() - c0 });

  // 11. Approver's OK and the customer's "haan" at the same time.
  o = cart(['L12']);
  mode = 'slow';
  c0 = count();
  await Promise.all([tryConfirm(o, { approvedBy: 'Prateek Sir' }), tryConfirm(o)]);
  check("11. an approver's OK and a \"haan\" at once: one order", count() - c0 === 1);

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(D, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
