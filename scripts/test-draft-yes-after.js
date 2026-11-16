'use strict';
// The draft SO's yes is a message that came AFTER the draft (founder, 16 Nov; live, Himanshu, ORD-1884: one "Haan"
// sent the draft and was read again as its yes — punched 2 s later).
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-draft-yes-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const cartDraft = require('../src/core/cartDraft');
const orders = require('../src/core/orders');
const salesOrder = require('../src/core/salesOrder');
const punchCheck = require('../src/core/punchCheck');
const repeatOrder = require('../src/core/repeatOrder');
const cart = require('../src/agent/tools/orders');
const staffOrders = require('../src/agent/tools/staffOrders');

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };

(async () => {
  const chatId = '919599989429@cloud';
  const order = { id: 'ORD-1884', chatId, status: 'draft', lines: [{ partNo: '88910M55T00R3F', qty: 4, rate: 100, available: 10, source: 'portal' }], portalCustomer: { name: 'JAGDAMBE CAR SHINGAR', buyerId: 9254 } };
  salesOrder.activeCustomer = () => ({ name: 'JAGDAMBE CAR SHINGAR', buyerId: 9254 });
  orders.findDraft = () => order;
  orders.recheckUnchecked = async () => ({ still: 0 });
  repeatOrder.question = async () => null;
  let drafts = 0;
  const realSend = cartDraft.send;
  cartDraft.send = async (bot, chat, o, opts) => { drafts++; return realSend(null, chat, o, opts); };
  let checked = 0;
  punchCheck.check = async () => { checked++; return { go: true, decision: 'yes' }; };
  let punched = 0;
  cart.confirmOrder.invoke = async () => { punched++; return JSON.stringify({ placed: true, portalOrder: 3930 }); };

  const call = (message, answer) => staffOrders.placeOrder.invoke(answer ? { answer } : {}, { configurable: { chatId, phone: '919599989429', message, bot: null } });

  // "Haan" to "Order place karun?": the draft goes; the model then calls again with "yes" on the SAME message.
  const haan1 = { id: 'w1', body: 'Haan', receivedAt: Date.now() - 50 };
  const first = JSON.parse(await call(haan1));
  check('the first "Haan" sends the draft SO, punches nothing', drafts === 1 && punched === 0 && first.placed === false, first);
  const again = JSON.parse(await call(haan1, 'yes'));
  check('the same "Haan" again, as "yes": NOT punched, nobody asked to check it', punched === 0 && checked === 0 && again.placed === false && /NOT their answer/.test(again.note), again);
  check('...and the draft is not sent a second time', drafts === 1, drafts);

  // Their next message, after the draft: that one is the yes.
  await new Promise((r) => setTimeout(r, 5));
  const haan2 = { id: 'w2', body: 'Haan', receivedAt: Date.now() };
  const second = JSON.parse(await call(haan2, 'yes'));
  check('a "Haan" sent after the draft punches (through the punch check)', punched === 1 && checked === 1 && second.placed === true, second);

  check('no time on the message: as before', cartDraft.answeredAfter('nobody@cloud', { body: 'x' }) === true);

  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
