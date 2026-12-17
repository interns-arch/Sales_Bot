'use strict';
// core/priorityCustomers (founder, 17 Dec): the top-100 list and the admin notices. Offline: no portal, no WhatsApp.
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'prio-'));
for (const k of Object.keys(process.env)) if (/^DEALER_PORTAL_/.test(k)) process.env[k] = '';
process.env.ADMIN_NUMBERS = '919999000001,919999000002';
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
config.adminNumbers = ['919999000001', '919999000002'];
const store = require('../src/store');
const pc = require('../src/core/priorityCustomers');

let fails = 0;
const check = (name, ok) => {
  console.log((ok ? '  ok   ' : '  FAIL ') + name);
  if (!ok) fails++;
};
const sent = [];
const bot = { transport: { sendText: async (to, text) => sent.push({ to, text }), sendTemplate: async (to, t, l, comps) => sent.push({ to, template: comps }) } };
require('../src/core/escalation').windowOpen = () => true;
const wait = () => new Promise((r) => setTimeout(r, 30));

(async () => {
  console.log('\n[list]');
  check('starts empty', pc.list().length === 0);
  check('add by account', pc.add({ accountId: 101, name: 'D.C International', phone: '9876500001', city: 'Delhi' }).ok);
  check('add by phone only', pc.add({ phone: '+91 98765 00002', name: 'Raj Motors' }).ok);
  check('same account twice: refused', /already/.test(pc.add({ accountId: '101', name: 'x' }).error || ''));
  check('same phone twice: refused', /already/.test(pc.add({ phone: '9876500002' }).error || ''));
  check('no account, bad phone: refused', /10-digit/.test(pc.add({ phone: '123' }).error || ''));
  pc.add({ accountId: 103, name: 'Third' });
  check('ranks 1..3', pc.list().map((e) => e.rank).join() === '1,2,3');
  const keys = pc.list().map((e) => e.key);
  pc.reorder([keys[2]]);
  check('reorder: named first, rest keep order', pc.list().map((e) => e.name).join('|') === 'Third|D.C International|Raj Motors');
  pc.reorder(['nope', keys[1]]);
  check('reorder: unknown ignored', pc.list()[0].name === 'Raj Motors');
  check('remove', pc.remove(keys[2]).ok && pc.list().length === 2);
  check('remove unknown: error', Boolean(pc.remove('a:999').error));
  for (let i = 0; i < 98; i++) pc.add({ accountId: 1000 + i, name: 'C' + i });
  check('100 max', pc.list().length === 100 && /full/.test(pc.add({ accountId: 5000, name: 'x' }).error || ''));
  check('kept in state', store.load().priorityCustomers.list.length === 100);

  console.log('\n[find]');
  check('by chat id', (pc.find({ chatId: '919876500002@c.us' }) || {}).name === 'Raj Motors');
  check('by account', (pc.find({ accountId: 101 }) || {}).rank === 2);
  check('not on list: null', pc.find({ chatId: '919000000000@c.us', accountId: 7 }) === null);

  console.log('\n[admin notices]');
  pc.onOrder({ id: 'ORD-1', chatId: '919876500001@c.us', portalCustomer: { buyerId: 101, name: 'D.C International' }, soNumber: 'SO-9', lines: [{}, {}, { source: 'unavailable' }] });
  await wait();
  check('no bot yet: nothing sent', sent.length === 0);
  pc.start(bot);
  pc.onOrder({ id: 'ORD-1', chatId: '919876500001@c.us', portalCustomer: { buyerId: 101, name: 'D.C International' }, soNumber: 'SO-9', lines: [{}, {}, { source: 'unavailable' }] });
  await wait();
  check('order: both admins told', sent.length === 2 && sent.every((s) => /Priority customer #2: D\.C International\* — order ORD-1 punched \(portal SO-9\), 2 items/.test(s.text)));
  sent.length = 0;
  pc.onOrder({ id: 'ORD-2', chatId: '919111111111@c.us', portalCustomer: { buyerId: 55 }, lines: [{}] });
  await wait();
  check('order of someone else: nothing', sent.length === 0);
  pc.onHandoff({ chatId: '919876500002@c.us', customerPhone: '919876500002', item: 'payment wrong lagaya hai' });
  await wait();
  check('hand-off: told with their words', sent.length === 2 && /#1: Raj Motors\* needs a person/.test(sent[0].text) && /payment wrong lagaya hai/.test(sent[0].text));
  sent.length = 0;
  process.env.PRIORITY_ALERTS = 'off';
  pc.onHandoff({ chatId: '919876500002@c.us', item: 'x' });
  await wait();
  check('PRIORITY_ALERTS=off: nothing', sent.length === 0);
  delete process.env.PRIORITY_ALERTS;
  pc.onOrder(null);
  pc.onHandoff();
  check('bad input never throws', true);

  console.log('\n[wired in]');
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  check('orders.confirm tells it', /priorityCustomers'\)\.onOrder\(order\)/.test(src('src/core/orders.js')));
  check('escalation NOT_A_PART tells it', /NOT_A_PART'\) require\('\.\/priorityCustomers'\)\.onHandoff/.test(src('src/core/escalation.js')));
  check('bot starts it', /priorityCustomers'\)\.start\(this\)/.test(src('src/bots/customerBot.js')));
  check('dashboard routes', /\/api\/priority-customers\/search/.test(src('src/console/server.js')));

  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
