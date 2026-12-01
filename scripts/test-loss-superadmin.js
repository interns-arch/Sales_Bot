'use strict';
// Prateek Sir's yes or no on a loss request, pressed on the Dealer Portal with the Super Admin login (founder, 28 Nov:
// "if i give bot super admin login of prateek sir and as prateek sir approve loss billing … bot do the task").
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'DEALER_PORTAL_APPROVER_TOKEN', 'CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET']) process.env[k] = '';
process.env.DEALER_PORTAL_BASE_URL = 'https://portal.example.test/api/v1';
process.env.DEALER_PORTAL_USERNAME = 'test.sales';
process.env.DEALER_PORTAL_PASSWORD = 'test-only';
process.env.DEALER_PORTAL_TOKEN = '';
process.env.DEALER_PORTAL_APPROVER_USERNAME = '';
process.env.DEALER_PORTAL_APPROVER_PASSWORD = '';
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-loss-sa-'));
config.sharedDir = path.join(config.dataDir, 'shared');
const dp = config.dealerPortal;
const store = require('../src/store');
const lossBilling = require('../src/core/lossBilling');
const PRATEEK = '919000000111';
const OTHER = '919000000222';
lossBilling.isApprover = (p) => store.normPhone(p) === PRATEEK;
lossBilling.approverName = () => 'Prateek Sir';
lossBilling.approverNames = () => 'Prateek Sir';
lossBilling.approvers = () => ({ [PRATEEK]: 'Prateek Sir' });
lossBilling.tellDecision = () => {};

// The portal, faked at the network: logins answer a token, the approve / reject routes are recorded.
const calls = [];
// The portal's requests, as it keeps them: approve / reject change the status (unless `ignore`), the list shows them.
const reqs = {};
let ignore = false; // true: answers OK and changes nothing
let refuseReason = false; // true: a reject with reason fields gets 422
let execError = null;
let answer500 = false; // true: the portal does it, then answers HTTP 500 (live, ORD-2153)
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  const body = opts.body ? JSON.parse(opts.body) : null;
  calls.push({ method: opts.method || 'GET', url: u.replace(dp.baseUrl, ''), body, user: body && body.username });
  const json = (status, data) => ({ ok: status < 300, status, headers: { get: () => 'application/json' }, json: async () => data, text: async () => JSON.stringify(data) });
  if (/login/.test(u)) return json(200, { access_token: 'tok-' + (body && body.username), expires_in: 3600 });
  if (/approval-requests\/REQ-DONE\/approve/.test(u)) return json(400, { detail: 'Invalid or already processed request' });
  const m = u.match(/approval-requests\/([^/]+)\/(approve|reject)$/);
  if (m) {
    if (m[2] === 'reject' && refuseReason && body && Object.keys(body).length) return json(422, { detail: 'extra fields not permitted' });
    if (!ignore) reqs[m[1]] = { status: m[2] === 'approve' ? 'APPROVED' : 'REJECTED', execution_error: m[2] === 'approve' ? execError : null };
    if (answer500) return json(500, { detail: 'Internal Server Error', request_id: 'eff325fb5efe' });
    return json(200, { message: 'ok' });
  }
  if (/approval-requests\/\?limit/.test(u)) return json(200, Object.entries(reqs).map(([id, r]) => ({ request_id: id, status: r.status, execution_error: r.execution_error || null })));
  return json(404, { detail: 'Not Found' });
};

let failures = 0;
const check = (name, cond, extra) => { console.log((cond ? '  PASS ' : '  FAIL ') + name + (cond || extra === undefined ? '' : ' ' + String(extra).slice(0, 300))); if (!cond) failures++; };

(async () => {
  const CustomerBot = require('../src/bots/customerBot');
  const bot = new CustomerBot();
  const lossPortal = require('../src/core/lossPortal');
  const t = (en, hi) => hi || en;
  const said = [];
  const reply = async (x) => (said.push(x), true);
  const mk = (id, req) => {
    const o = { id, status: 'lossPortal', approvalKind: 'loss', chatId: '919000000333@cloud', lines: [], portalCustomer: { buyerId: 77, name: 'Sample Motors' }, lossPortal: { requestNumber: req, at: Date.now(), lines: ['P1'] } };
    store.orders().push(o);
    return o;
  };

  // No Super Admin login: nothing is pressed, he is told to use the portal.
  const o1 = mk('ORD-9001', 'REQ-20261128-AAAAAA');
  check('no Super Admin login: the request is not offered for a WhatsApp decision', !bot.openApprovals().includes('ORD-9001'));
  await bot.decideOrder({ from: PRATEEK, chatId: PRATEEK + '@cloud' }, { yes: true, requestId: 'ORD-9001' }, reply, t);
  check('...and a yes says it is decided on the portal only, nothing sent there', /sirf Dealer Portal/.test(said.pop()) && !calls.some((c) => /approve$/.test(c.url)));

  // With the login.
  dp.approverUsername = 'superadmin.test';
  dp.approverPassword = 'test-only';
  check('with the login: the loss request is waiting for his decision', bot.openApprovals().includes('ORD-9001'));
  await bot.decideOrder({ from: OTHER, chatId: OTHER + '@cloud' }, { yes: true, requestId: 'ORD-9001' }, reply, t);
  check('someone who is not a loss approver cannot decide it', /sirf Prateek Sir/.test(said.pop()) && !calls.some((c) => /approve$/.test(c.url)));
  await bot.decideOrder({ from: PRATEEK, chatId: PRATEEK + '@cloud' }, { yes: true, requestId: 'ORD-9001' }, reply, t);
  const ap = calls.find((c) => /REQ-20261128-AAAAAA\/approve$/.test(c.url));
  const login = calls.find((c) => /login/.test(c.url) && c.user === 'superadmin.test');
  check('his OK: approve pressed on the portal, on the Super Admin login', ap && ap.method === 'POST' && login, JSON.stringify(calls.slice(-3)));
  check('...he is told it is approved and the order is being placed', /approve kar diya/.test(said.pop()));
  check('...and it is no longer waiting for him', o1.lossPortal.decidedAt && !bot.openApprovals().includes('ORD-9001'));

  const o2 = mk('ORD-9002', 'REQ-20261128-BBBBBB');
  await bot.decideOrder({ from: PRATEEK, chatId: PRATEEK + '@cloud' }, { yes: false, requestId: 'ORD-9002', why: 'rate galat hai' }, reply, t);
  const rj = calls.find((c) => /REQ-20261128-BBBBBB\/reject$/.test(c.url));
  check('his NO with a reason: reject pressed, the reason sent', rj && rj.body && rj.body.reason === 'rate galat hai', JSON.stringify(rj));
  check('...he is told it is rejected', /reject kar diya/.test(said.pop()) && o2.lossPortal.decidedAt);

  mk('ORD-9003', 'REQ-DONE');
  await bot.decideOrder({ from: PRATEEK, chatId: PRATEEK + '@cloud' }, { yes: true, requestId: 'ORD-9003' }, reply, t);
  check('already decided on the portal: said so plainly, no error text', /pehle hi decide/.test(said[said.length - 1]) && !/HTTP|detail|400/.test(said[said.length - 1]), said[said.length - 1]);

  // HIS OK FIRST ON WHATSAPP (the usual way, lossGoesFirst): the request is raised and approved on the portal at once.
  const o4 = { id: 'ORD-9004', status: 'approval', approvalKind: 'loss', lossFirst: true, chatId: '919000000333@cloud', lines: [{ partNo: 'P1', qty: 1 }], portalCustomer: { buyerId: 77, name: 'Sample Motors' } };
  store.orders().push(o4);
  const realSubmit = lossPortal.submit;
  lossPortal.submit = async (b2, order) => { order.status = 'lossPortal'; order.lossPortal = { requestNumber: 'REQ-20261128-DDDDDD', at: Date.now(), lines: ['P1'] }; return { sent: true, requestNumber: 'REQ-20261128-DDDDDD' }; };
  await bot.decideOrder({ from: PRATEEK, chatId: PRATEEK + '@cloud' }, { yes: true, requestId: 'ORD-9004' }, reply, t);
  const ap4 = calls.find((c) => /REQ-20261128-DDDDDD\/approve$/.test(c.url));
  check('his WhatsApp OK first: the request is raised AND approved on the portal', ap4 && ap4.method === 'POST', JSON.stringify(calls.slice(-3)));
  check('...he is told it is approved on the portal', /approve kar diya/.test(said[said.length - 1]) && o4.lossPortal.decidedAt, said[said.length - 1]);
  // Without the login, the same OK only raises it, as before.
  dp.approverUsername = '';
  const o5 = { ...o4, id: 'ORD-9005', status: 'approval', lossPortal: undefined };
  store.orders().push(o5);
  lossPortal.submit = async (b2, order) => { order.status = 'lossPortal'; order.lossPortal = { requestNumber: 'REQ-20261128-EEEEEE', at: Date.now(), lines: ['P1'] }; return { sent: true, requestNumber: 'REQ-20261128-EEEEEE' }; };
  await bot.decideOrder({ from: PRATEEK, chatId: PRATEEK + '@cloud' }, { yes: true, requestId: 'ORD-9005' }, reply, t);
  check('without the login: raised only, approved there by hand', !calls.some((c) => /EEEEEE\/approve$/.test(c.url)) && /wahan approve hote hi/.test(said[said.length - 1]), said[said.length - 1]);
  lossPortal.submit = realSubmit;
  dp.approverUsername = 'superadmin.test';

  // ONLY WHAT THE PORTAL SHOWS: it answers OK and changes nothing -> not taken as done.
  ignore = true;
  const o6 = mk('ORD-9006', 'REQ-20261128-FFFFFF');
  reqs['REQ-20261128-FFFFFF'] = { status: 'PENDING' };
  await bot.decideOrder({ from: PRATEEK, chatId: PRATEEK + '@cloud' }, { yes: true, requestId: 'ORD-9006' }, reply, t);
  check('the portal says OK but still PENDING: he is told to do it there, not "approved"', /confirm nahi kiya/.test(said[said.length - 1]) && !o6.lossPortal.decidedAt, said[said.length - 1]);
  ignore = false;
  // Approved, but the portal could not make the order.
  execError = 'stock not available';
  const o7 = mk('ORD-9007', 'REQ-20261128-GGGGGG');
  await bot.decideOrder({ from: PRATEEK, chatId: PRATEEK + '@cloud' }, { yes: true, requestId: 'ORD-9007' }, reply, t);
  check('approved but no order made: he is told to make it on the portal, plainly', /order nahi bana paya/.test(said[said.length - 1]) && !/stock not available/.test(said[said.length - 1]) && o7.lossPortal.decidedAt, said[said.length - 1]);
  execError = null;
  // A reject whose reason the portal refuses: sent again with {} as its page does.
  refuseReason = true;
  const o8 = mk('ORD-9008', 'REQ-20261128-HHHHHH');
  await bot.decideOrder({ from: PRATEEK, chatId: PRATEEK + '@cloud' }, { yes: false, requestId: 'ORD-9008', why: 'rate galat' }, reply, t);
  const rj8 = calls.filter((c) => /HHHHHH\/reject$/.test(c.url));
  check('reject refused with a reason (422): sent again with {}, and done', rj8.length === 2 && JSON.stringify(rj8[1].body) === '{}' && /reject kar diya/.test(said[said.length - 1]), JSON.stringify(rj8));
  refuseReason = false;

  // The portal approves it and makes the order, then answers HTTP 500 (live, ORD-2153 / REQ-20261128-983FEC).
  answer500 = true;
  const o9 = mk('ORD-9009', 'REQ-20261128-983FEC');
  await bot.decideOrder({ from: PRATEEK, chatId: PRATEEK + '@cloud' }, { yes: true, requestId: 'ORD-9009' }, reply, t);
  check('an error reply but the portal shows APPROVED: he is told it is approved, not "nahi ho paya"', /approve kar diya/.test(said[said.length - 1]) && !/nahi ho paya/.test(said[said.length - 1]) && o9.lossPortal.decidedAt, said[said.length - 1]);
  // An error reply and nothing changed: still told to do it there.
  ignore = true;
  const o10 = mk('ORD-9010', 'REQ-20261128-JJJJJJ');
  reqs['REQ-20261128-JJJJJJ'] = { status: 'PENDING' };
  await bot.decideOrder({ from: PRATEEK, chatId: PRATEEK + '@cloud' }, { yes: true, requestId: 'ORD-9010' }, reply, t);
  check('an error reply and still PENDING: he is told to do it on the portal', /nahi ho paya/.test(said[said.length - 1]) && !o10.lossPortal.decidedAt, said[said.length - 1]);
  ignore = false;
  answer500 = false;

  // The notice to him names the WhatsApp way.
  const src = fs.readFileSync(path.join(__dirname, '../src/core/lossPortal.js'), 'utf8');
  check('his notice says to reply OK / NO when the login is there', /reply \*OK \$\{order\.id\}\*/i.test(src));
  check('...and comes with Approve / Reject buttons (sendApproval)', /sendApproval\(p, note, order\.id\)/.test(src));
  check('decide exported', typeof lossPortal.decide === 'function');

  console.log(failures ? failures + ' failed' : 'all passed');
  fs.rmSync(config.dataDir, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
