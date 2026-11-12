'use strict';
// A loss request CANCELLED on the portal is not "approved" (founder, 12 Nov; live, ORD-1778-ADV / REQ-20261112-FB1DAF).
const path = require('path'), os = require('os'), fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'ct-loss-cancelled-' + process.pid);
fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'WHAPI_TOKEN', 'GEMINI_API_KEY']) process.env[k] = '';
const store = require('../src/store');
const portal = require('../src/integrations/dealerPortal');
const lp = require('../src/core/lossPortal');
require('../src/core/teamNames').isOurs = (c) => String(c).startsWith('917355374975');
const config = require('../src/config');
config.lossBilling = { ...(config.lossBilling || {}), approvers: { '919000091000': 'Approver' } };
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)); } };
const sent = [];
const bot = { transport: { sendToChat: async (c, t) => { sent.push({ c, t }); return 'id' + sent.length; }, sendText: async (c, t) => { sent.push({ c, t }); return 'x'; }, sendDocument: async () => 'd', sendFile: async () => 'f' }, recordOutgoing: () => {} };
const AGENT = '917355374975@cloud';
function order(id, extra = {}) {
  const o = { id, status: 'lossPortal', chatId: AGENT, portalCustomer: { name: 'Customer Testing', buyerId: 8366 }, lines: [{ partNo: 'JU2Z6731B', qty: 1 }], lossPortal: { requestNumber: 'REQ-' + id, at: Date.now() - 10 * 60 * 1000, lines: [{ partNo: 'JU2Z6731B', qty: 1 }], as: 'sales' }, ...extra };
  store.orders().push(o);
  return o;
}
(async () => {
  let status = { status: 'CANCELLED', why: 'System-cancelled: false loss approval' };
  portal.lossApprovalStatus = async () => status;
  let madeNo = '3705';
  portal.punchedAlready = async () => madeNo;
  portal.confirmSO = async () => ({ ok: true });
  portal.recentOrders = async () => [];
  let booked = 0;
  portal.advanceOrder = async () => { booked++; return { unallocatedOrderId: '9999' }; };
  require('../src/core/cartDraft').labelOf = async (ids) => 'Order ' + ids.join(',');

  // 1. Cancelled, and the portal made the order: placed, and nobody hears "approved".
  const a = order('ORD-A');
  await lp.poll(bot);
  const toAgent = sent.filter((x) => x.c === AGENT).map((x) => x.t).join('\n');
  check('the order is confirmed with the portal\'s order', a.status === 'confirmed' && a.soNumber === '3705', a);
  check('the agent hears no loss, the portal closed it, and the order is placed', /Loss nahi tha|No loss after all/.test(toAgent) && /3705/.test(toAgent), toAgent);
  check('never "approve ho gaya"', !/approve ho gaya|approved on the Dealer Portal/i.test(toAgent), toAgent);

  // 2. Cancelled, no order: waits half an hour, then closed and told; the bot books nothing itself.
  sent.length = 0;
  madeNo = null;
  const b = order('ORD-B', { advance: { of: 'ORD-B0' } });
  await lp.poll(bot);
  check('no order yet: still waiting, nothing said, nothing booked', b.status === 'lossPortal' && !sent.some((x) => x.c === AGENT) && booked === 0, { b, sent });
  b.lossPortal.closedSeen = Date.now() - 31 * 60 * 1000;
  await lp.poll(bot);
  const told = sent.filter((x) => x.c === AGENT).map((x) => x.t).join('\n');
  check('after half an hour: closed', b.status === 'cancelled', b);
  check('the agent hears it was cancelled and nothing placed', /cancel ho gayi — koi order place nahi hua|cancelled on the Dealer Portal — no order was placed/.test(told), told);
  check('the approvers hear it too', sent.some((x) => x.c === '919000091000' && /cancelled on the Dealer Portal/.test(x.t)), sent);
  check('the bot booked no advance order itself', booked === 0);

  // 3. Approved still reads as approved.
  sent.length = 0;
  status = { status: 'APPROVED' };
  madeNo = '4000';
  order('ORD-C');
  await lp.poll(bot);
  check('an approval still says approved', sent.some((x) => x.c === AGENT && /approve ho gaya|approved on the Dealer Portal/.test(x.t)), sent);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
