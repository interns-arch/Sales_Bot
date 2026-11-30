'use strict';
// 4-hour "List so far" (founder, 11 Nov; live, Car Shoppe 09:56): not after our team took it on, not when the customer's
// order was punched from another chat, no "place it?" over an empty cart, no greeting as an unreadable line.
process.env.DATA_DIR = require('path').join(require('os').tmpdir(), 'ct-list-overdue-' + process.pid);
require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
const store = require('../src/store');
const listJob = require('../src/core/listJob');
const teamActive = require('../src/core/teamActive');
const listParse = require('../src/core/listParse');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };
const sent = [];
const bot = { key: 'customer', transport: { sendToChat: async (to, text) => (sent.push({ to, text }), 'id') }, send: async (to, text) => sent.push({ to, text }), sendText: async (to, text) => sent.push({ to, text }), reply: async (m, text) => sent.push({ to: m.chatId, text }) };
const G = 'wag-120363401667103074@whapi';
const H = 4 * 60 * 60 * 1000;
const job = (extra = {}) => ({ chatId: G, phone: '919891055003', customer: { buyerId: 336, name: 'M/S Car Shoppe' }, received: 2, unreadable: [], step: 'waiting', startedAt: Date.now() - H - 60000, waitingSince: Date.now() - H - 60000, list: [], withPrateek: ['13670M797D0'], qty: { '13670M797D0': 2 }, ...extra });
(async () => {
  // greeting
  const p = listParse.parseList('ॐ साईं राम जी 🌹\n13670M797D0 02pcs\n22100M66R02 1pc');
  check('a greeting first is not an unreadable line', p.unreadable.length === 0 && p.received === 2, p);
  const q = listParse.parseList('13670M797D0 02pcs\n✅✅\n22100M66R02 1pc');
  check('...one in the middle still is', q.unreadable.length === 1, q);

  // empty cart: no "place it?"
  const empty = listJob.fullList(G, { name: 'M/S Car Shoppe' }, { withPrateek: ['13670M797D0 ×2'], title: 'List so far' });
  check('an empty cart is not offered to place', !/Order place kar dun/.test(empty) && /13670M797D0/.test(empty), empty);

  // overdue, nothing else happened: sent
  listJob._jobs.set(G, job());
  sent.length = 0;
  await listJob.overdue(bot);
  // 30 Nov (founder): the list goes as two cards — Order punch (in stock now) and Advance order (the rest).
  check('nothing happened since: the list so far goes', sent.some((x) => /Order punch/.test(x.text)), sent);

  // our team wrote after the list began
  listJob._jobs.set(G, job());
  teamActive.note(G, Date.now() - H + 60000);
  sent.length = 0;
  await listJob.overdue(bot);
  check('our team wrote here after the list began: nothing sent', sent.length === 0, sent);
  teamActive._slot.delete(G);

  // order from another chat, same buyer
  const st = store.state ? store.state() : null;
  store.orders().push({ id: 'ORD-T1', chatId: '919217030415@cloud', status: 'confirmed', createdAt: new Date(Date.now() - H + 120000).toISOString(), customer: { buyerId: 336, name: 'M/S Car Shoppe' }, lines: [] });
  listJob._jobs.set(G, job());
  sent.length = 0;
  await listJob.overdue(bot);
  check('punched from another chat for the same buyer: nothing sent', sent.length === 0, sent);
  // another buyer's order from another chat does not count
  store.orders().length = 0;
  store.orders().push({ id: 'ORD-T2', chatId: '919217030415@cloud', status: 'confirmed', createdAt: new Date().toISOString(), customer: { buyerId: 999, name: 'Other' }, lines: [] });
  listJob._jobs.set(G, job());
  sent.length = 0;
  await listJob.overdue(bot);
  check("another buyer's order elsewhere does not stop it", sent.some((x) => /Order punch/.test(x.text)), sent);
  void st;
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
