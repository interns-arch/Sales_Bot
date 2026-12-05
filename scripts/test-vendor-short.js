// The supplier has fewer than an advance order asks (5 Dec, live, ORD-2343-ADV: 57300M74L00 × 4, Mohan Spares had 3):
// no retries and no "could not go" to Prateek Sir — the agent is asked to book what there is; his yes sends it again.
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'vsh-'));
const store = require('../src/store');
const salesOrder = require('../src/core/salesOrder');
const pq = require('../src/core/portalQueue');
const vs = require('../src/core/vendorShort');
let fails = 0;
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' -> ' + JSON.stringify(got))); if (!ok) fails++; };
const WHY = 'Dealer Portal POST /finance/approval-requests -> HTTP 400 {"detail":"External vendor stock is insufficient for 57300M74L00 at Mohan Spares Parts Pvt. Ltd.: available=3, required=4."}';
const agent = '919289015770';
salesOrder.isSalesPerson = (p) => String(p).replace(/@.*/, '') === agent;
const queued = [];
pq.add = (x) => queued.push(x);
const sent = [];
const bot = { transport: { sendToChat: async (c, t) => (sent.push({ c, t }), 'id') } };
const mk = (id, chatId, lines) => { const o = { id, chatId, status: 'lossQueued', advance: { customerChat: chatId }, portalCustomer: { name: 'Anil Trading Impex', buyerId: 'B1' }, lines, lossDetail: { lines: [{ partNo: '57300M74L00', qty: 4 }], total: 0 } }; store.orders().push(o); return o; };
(async () => {
  const p = vs.parse(WHY);
  check('the refusal is read', p && p.partNo === '57300M74L00' && p.available === 3 && p.required === 4 && /Mohan Spares/.test(p.vendor), p);
  check('other refusals are not', vs.parse('HTTP 400 {"detail":"No dealer allocations"}') === null);

  const o = mk('ORD-2343-ADV', agent + '@cloud', [{ partNo: '57300M74L00', qty: 4 }, { partNo: '71761M74T20ZAM', qty: 2 }]);
  check('agent asked', (await vs.ask(bot, o, WHY)) === true && o.status === 'vendorShort', o.status);
  const q = sent[0] && sent[0].t;
  check('question: part, 3 of 4, haan/nahi', /57300M74L00/.test(q) && /sirf \*3\*/.test(q) && /4 maange/.test(q) && /haan \/ nahi/.test(q), q);
  check('no portal words or vendor name in it', !/HTTP|detail|Mohan|vendor stock/i.test(q), q);
  check('waiting on this chat', vs.pending(agent + '@cloud') === o);
  const yes = vs.answer(bot, o, true);
  check('yes: the line cut to 3', o.lines[0].qty === 3 && o.lossDetail.lines[0].qty === 3, o.lines);
  check('yes: sent again through the queue', o.status === 'lossQueued' && queued.some((x) => x.kind === 'lossSubmit' && x.key === 'loss:ORD-2343-ADV'), queued);
  check('yes: told in one line', /3 piece ka advance/.test(yes), yes);

  const o2 = mk('ORD-9-ADV', agent + '@cloud', [{ partNo: '57300M74L00', qty: 4 }]);
  await vs.ask(bot, o2, WHY);
  const no = vs.answer(bot, o2, false);
  check('no: not booked', o2.status === 'cancelled' && /book nahi kiya/.test(no), { s: o2.status, no });

  const o3 = mk('ORD-10-ADV', agent + '@cloud', [{ partNo: '57300M74L00', qty: 4 }]);
  sent.length = 0;
  await vs.ask(bot, o3, WHY.replace('available=3', 'available=0'));
  check('none left and it is the only part: told, not asked', o3.status === 'lossFailed' && /book nahi ho sakta/.test(sent[0].t), { s: o3.status, t: sent[0] && sent[0].t });

  const o4 = mk('ORD-11-ADV', '919812345678@cloud', [{ partNo: '57300M74L00', qty: 4 }]);
  check("a customer's own chat is not asked (carries on as before)", (await vs.ask(bot, o4, WHY)) === false && o4.status === 'lossQueued');

  const src = require('fs').readFileSync(require.resolve('../src/bots/customerBot'), 'utf8');
  check('first submit asks before queueing', /vendorShort'\)\.ask\(this, order, lp\.why\)/.test(src));
  check('the retry asks instead of trying again', /vendorShort'\)\.ask\(bot, order, lp\.why\)/.test(src));
  check('their reply is read', /answerVendorShort\(m, reply, t\)/.test(src));
  console.log(fails ? `${fails} FAILED` : 'all passed');
  process.exit(fails ? 1 : 0);
})();
