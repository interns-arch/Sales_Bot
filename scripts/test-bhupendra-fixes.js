'use strict';
// Bhupendra's part searches (founder, 17 Nov): a cart held back is owed, a message a restart cut off is asked for again
// (tried more than once), and an incomplete part number shows the full ones instead of "not recognised".
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-bhu-' + process.pid);
fs.rmSync(D, { recursive: true, force: true });
fs.mkdirSync(D, { recursive: true });
fs.writeFileSync(path.join(D, 'state.json'), '{}');
process.env.DATA_DIR = D;
process.env.SHARED_DIR = D;
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const store = require('../src/store');
const orders = require('../src/core/orders');
const portal = require('../src/integrations/dealerPortal');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
const CHAT = '917303100510@cloud';
const sent = [];
const bot = { transport: { sendToChat: async (c, t) => { sent.push({ c, t }); return 'w' + sent.length; } }, recordOutgoing: () => {} };
(async () => {
  // 1. The owed cart.
  const staff = require('../src/agent/staff');
  const order = orders.getOrCreateDraft(CHAT, { name: 'Rakesh Motors', buyerId: 1 });
  order.portalCustomer = { name: 'Rakesh Motors', buyerId: 1 };
  orders.addLines(order, [{ item: '38450M68P00', partNo: '38450M68P00', qty: 1, source: 'portal', available: 2, mrp: 500, rate: 450, partName: 'Wiper Motor' }]);
  store.save();
  staff._owedCarts.set(CHAT, Date.now());
  await staff._sendOwedCart(bot, CHAT, 'test');
  check('a held-back cart is sent when owed', sent.some((x) => x.c === CHAT && /38450M68P00/.test(x.t)), sent);
  check('...and is no longer owed', !staff._owedCarts.has(CHAT));
  sent.length = 0;
  await staff._sendOwedCart(bot, CHAT, 'again');
  check('not owed: nothing sent', !sent.length);

  // 2. The ask to resend a cut-off message, retried.
  const C = require('../src/wa/cloudTransport');
  const T = C.CloudTransport || C;
  const t = new T('customer', 'x');
  let tries = 0;
  const out = [];
  t._post = async (u, body) => { tries++; if (tries === 1) throw new Error('not ready'); out.push(body); return { messages: [{ id: 'w9' }] }; };
  await t._cutOff({ from: '917303100510', id: 'abc', text: { body: '22100m66r | 22400m66r' } });
  check('the resend ask is tried again after a failure', tries === 2 && out.length === 1 && /22100m66r/.test(out[0].text.body) && /dobara bhej/.test(out[0].text.body), { tries, out });

  // 3. Incomplete numbers.
  const so = require('../src/agent/tools/staffOrders');
  const ord = orders.getOrCreateDraft(CHAT, null);
  orders.addLines(ord, [{ item: '38450M74', partNo: '38450M74', qty: 1, source: 'unidentified' }, { item: 'ZZ123456', partNo: 'ZZ123456', qty: 1, source: 'unidentified' }]);
  store.save();
  portal.searchByName = async (q) => ({ top: /^38450M74/.test(q) ? [{ partNo: '38450M74L00', name: 'Wiper Motor Swift' }, { partNo: '38450M74L10', name: 'Wiper Motor Dzire' }] : [] });
  const cards = [];
  require('../src/core/optionCard').send = async ({ parts, asked }) => { cards.push({ parts, asked }); return { parts: parts.map((p, n) => ({ sno: n + 1, partNo: p, name: 'x' })) }; };
  const r = JSON.parse(await so._incompleteNumbers({ chatId: CHAT, bot }, { name: 'Rakesh Motors', buyerId: 1 }, [{ partNumber: '38450m74', qty: 1 }, { partNumber: 'ZZ123456', qty: 1 }], JSON.stringify({ added: [{ partNumber: '38450m74' }], addedToCart: true })));
  const lines = orders.findDraft(CHAT).lines.map((l) => l.partNo);
  check('the incomplete number is taken out of the cart', !lines.includes('38450M74'), lines);
  check('...a number with no fuller match stays as it was', lines.includes('ZZ123456'), lines);
  check('...the full numbers are sent with stock and MRP (option card)', cards.length === 1 && cards[0].asked === '38450m74' && cards[0].parts.join(',') === '38450M74L00,38450M74L10', cards);
  check('...the agent is told not to say "not recognised"', /Never say "not recognised"/.test(r.nextStep) && r.optionsAlreadySent === true, r);
  const none = await so._incompleteNumbers({ chatId: CHAT, bot }, null, [{ partNumber: '38450M68P00', qty: 1 }], '{}');
  check('a complete number: nothing changes', none === null, none);
  fs.rmSync(D, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('CRASH', e.stack); process.exit(1); });
