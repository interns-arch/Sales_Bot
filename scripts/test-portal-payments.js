'use strict';
// A payment finance approved on the Dealer Portal is told to the customer's group, else the customer and their agent
// (founder, 24 Nov).
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-pp-' + process.pid);
fs.rmSync(D, { recursive: true, force: true });
fs.mkdirSync(D, { recursive: true });
fs.writeFileSync(path.join(D, 'state.json'), '{}');
process.env.DATA_DIR = D;
process.env.SHARED_DIR = D;
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const config = require('../src/config');
config.sharedDir = D;
const portal = require('../src/integrations/dealerPortal');
const pp = require('../src/core/portalPayments');
const gc = require('../src/core/groupCustomer');
const esc = require('../src/core/escalation');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
const out = [];
const bot = { transport: {
  sendToChat: async (c, t) => { out.push({ to: c, t }); return 'w' + out.length; },
  sendText: async (p, t) => { out.push({ to: p, t }); return 't' + out.length; },
  sendTemplate: async (p, name, lang, comps) => { out.push({ to: p, template: name, t: comps[0].parameters[1].text }); return 'tp'; },
}, recordOutgoing: () => {} };
const GROUP = 'wag-120363400000000111@whapi';
gc.groupFor = (id) => (Number(id) === 1 ? GROUP : null);
portal.account = async (id) => ({ id, name: Number(id) === 1 ? 'Group Motors' : 'Solo Auto' });
portal.accountPhone = async (id) => (Number(id) === 2 ? '919811100002' : '919811100001');
require('../src/core/customerAgent').agentFor = async () => ({ name: 'Ronak', phone: '919217030415' });
require('../src/core/payments').dueOf = async () => ({ due: 1500 });
esc.windowOpen = (p) => p === '919811100002';
(async () => {
  let list = [
    { txn_id: 10, acc_id: 1, dealer_name: 'Group Motors', pdc_number: '000460', pdc_amount: 13500, status: 'verified', bank_name: 'AXIS' },
    { txn_id: 11, acc_id: 2, dealer_name: 'Solo Auto', pdc_number: '000461', pdc_amount: 5000, status: 'collected', bank_name: 'HDFC' },
  ];
  portal.pdcChequeList = async () => list;
  check('first look: what is already approved is only noted', (await pp.checkOnce(bot)).length === 0 && !out.length);
  list = [{ ...list[0] }, { ...list[1], status: 'verified' }, { txn_id: 12, acc_id: 1, dealer_name: 'Group Motors', pdc_number: '000470', pdc_amount: 2000, status: 'rejected' }];
  const r = await pp.checkOnce(bot);
  check('a cheque finance verified since: told once', r.length === 1 && r[0].txn === 11, r);
  check('...no group: the customer (inside 24h, as text), no due (27 Nov)', out.some((x) => x.to === '919811100002' && /Payment mil gaya — ₹5,000/.test(x.t) && /no\. 000461/.test(x.t) && !/baaki/.test(x.t)), out);
  check('...and the agent (outside 24h, in the template), naming the customer', out.some((x) => x.to === '919217030415' && x.template && /Solo Auto/.test(x.t)), out);
  check('a rejected cheque is not told as paid', !out.some((x) => /000470/.test(x.t)));
  out.length = 0;
  check('next round: not told again', (await pp.checkOnce(bot)).length === 0 && !out.length);

  // Pushed by the portal.
  check('push: a bad mode is refused', /mode must be/.test(pp.checkPush({ account_id: 1, amount: 10, mode: 'gold', payment_id: 'x' }).error || ''));
  check('push: not approved is refused', /only an approved/.test(pp.checkPush({ account_id: 1, amount: 10, mode: 'upi', payment_id: 'x', status: 'pending' }).error || ''));
  const ev = pp.checkPush({ payment_id: 'RCPT-881', account_id: 1, amount: 4064, mode: 'upi', reference: '632815315660', status: 'approved' }).ev;
  const a = await pp.announce(bot, ev);
  check('push: a UPI payment approved — the customer group hears it, only there', a.told.join() === 'group' && out.length === 1 && out[0].to === GROUP && /UPI · ref 632815315660/.test(out[0].t), out);
  check('push: the same payment again is not told twice', (await pp.announce(bot, ev)).skipped === 'already told');

  // Approved on WhatsApp already.
  require('../src/core/paymentDupes').find = () => ({ id: 'PAY-KZ5', at: 1 });
  out.length = 0;
  const w = await pp.announce(bot, pp.checkPush({ payment_id: 'RCPT-882', account_id: 1, amount: 4064, mode: 'upi', reference: '999', status: 'approved' }).ev);
  check('approved on WhatsApp already (collection group): not told again', w.skipped === 'told on WhatsApp' && !out.length, w);
  // Balance settled (24 Nov).
  require('../src/core/paymentDupes').find = () => null;
  check('settled: qr is a mode', !pp.checkSettled({ payment_id: 'S1', account_id: 2, amount: 12500, mode: 'qr' }).error);
  check('settled: a bad balance is refused', /balance_after/.test(pp.checkSettled({ payment_id: 'S1', account_id: 2, amount: 1, mode: 'cash', balance_after: 'x' }).error || ''));
  const held = [];
  bot.checkHeldOrders = async (now, o) => { held.push(o); return 1; };
  out.length = 0;
  const s1 = await pp.onSettled(bot, pp.checkSettled({ payment_id: 'S1', account_id: 2, amount: 12500, mode: 'qr', reference: 'UTR77', balance_after: 0 }).ev);
  check('settled: the customer hears "balance settle ho gaya" (UPI QR)', out.some((x) => x.to === '919811100002' && /UPI \(QR\) · ref UTR77/.test(x.t) && /Balance settle ho gaya/.test(x.t)), out);
  check('settled: their held orders go on at once, taken as settled', s1.released === 1 && held[0].onlyBuyer === 2 && held[0].settledByPortal === true, held);
  out.length = 0; held.length = 0;
  await pp.onSettled(bot, pp.checkSettled({ payment_id: 'S2', account_id: 2, amount: 3000, mode: 'cash', balance_after: 2000 }).ev);
  // 28 Nov (core/dueShare): the agent hears no amount unless DUE_TO_AGENTS=on.
  check('part paid (balance left): nobody is told what is left, held orders checked but not taken as settled', !out.some((x) => /Abhi baaki/.test(x.t)) && out.length > 0 && held[0].settledByPortal === false, [out, held]);
  fs.rmSync(D, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('CRASH', e.stack); process.exit(1); });
