'use strict';
// Loss billing and discount requests raised on the Dealer Portal -> Prateek Sir on WhatsApp -> his OK / NO pressed on
// the portal with the Super Admin login (founder, 30 Nov: "i want diffrent api for loss billing and discount approval").
// The one-at-a-time queue (30 Nov) is checked here with its switch on; since 9 Dec every card goes at once
// (scripts/test-portal-approvals-all-at-once.js).
process.env.PORTAL_APPROVAL_ONE_BY_ONE = 'true';
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'WHATSAPP_TOKEN', 'CLOUD_API_TOKEN', 'DEALER_PORTAL_APPROVER_TOKEN', 'DEALER_PORTAL_TOKEN', 'DEALER_PORTAL_ADMIN_TOKEN', 'CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET', 'DEALER_PORTAL_STAFF_LOGINS']) process.env[k] = '';
process.env.DEALER_PORTAL_BASE_URL = 'https://portal.example.test/api/v1';
process.env.DEALER_PORTAL_USERNAME = 'test.sales';
process.env.DEALER_PORTAL_PASSWORD = 'test-only';
process.env.DEALER_PORTAL_ADMIN_USERNAME = 'test.admin';
process.env.DEALER_PORTAL_ADMIN_PASSWORD = 'test-only';
process.env.DEALER_PORTAL_APPROVER_USERNAME = 'test.super';
process.env.DEALER_PORTAL_APPROVER_PASSWORD = 'test-only';
process.env.PORTAL_STATUS_API_KEY = 'test-key-123';
process.env.PORTAL_APPROVAL_SETTLE_MS = '0';
process.env.PORTAL_APPROVAL_NEXT_MS = '10';
process.env.LOSS_APPROVER_NUMBERS = '919000000111:Prateek Sir';
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-portal-appr-'));
config.sharedDir = path.join(config.dataDir, 'shared');
config.portalStatus.apiKey = 'test-key-123';
const store = require('../src/store');
const PRATEEK = '919000000111';
const lossBilling = require('../src/core/lossBilling');
lossBilling.approvers = () => ({ [PRATEEK]: 'Prateek Sir' });
require('../src/core/escalation').ensureWindow = async () => {};

// The portal, faked at the network.
const reqs = { 'REQ-1': { request_number: 'REQ-1', status: 'PENDING', remarks: 'made on portal' }, 'REQ-BOT': { request_number: 'REQ-BOT', status: 'PENDING', remarks: 'Loss billing on ORD-9 (WhatsApp bot): …' } };
const rules = [{ rule_id: 6200, approval_status: 'PENDING', discount_value: 12, brand: 'MARUTI', rule_metadata: null }, { rule_id: 6201, approval_status: 'PENDING', discount_value: 5, rule_metadata: { source: 'whatsapp-bot', requestId: 'DSC-AB' } }];
const calls = [];
const realFetch = global.fetch;
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (!u.startsWith('https://portal.example.test')) return realFetch(url, opts);
  const body = opts.body ? JSON.parse(opts.body) : null;
  const json = (status, data) => ({ ok: status < 300, status, headers: { get: () => 'application/json' }, json: async () => data, text: async () => JSON.stringify(data) });
  if (/login/.test(u)) return json(200, { access_token: 'tok-' + (body && body.username), expires_in: 3600 });
  calls.push({ method: opts.method || 'GET', url: u.replace(config.dealerPortal.baseUrl, ''), auth: (opts.headers || {}).Authorization || (opts.headers || {}).authorization || '' });
  const m = u.match(/approval-requests\/([^/]+)\/(approve|reject)$/);
  if (m) {
    if (reqs[m[1]].status !== 'PENDING') return json(400, { detail: 'Invalid or already processed request' });
    // LIVE, LOSS-1 (30 Nov): the portal answers 502 and does it a little later — or not at all.
    if (reqs[m[1]].answer502) {
      if (reqs[m[1]].answer502 === 'late') setTimeout(() => { reqs[m[1]].status = 'APPROVED'; }, 15);
      return json(502, { detail: 'Bad Gateway' });
    }
    reqs[m[1]].status = m[2] === 'approve' ? 'APPROVED' : 'REJECTED';
    return json(200, { message: 'ok' });
  }
  if (/approval-requests\/\?limit/.test(u)) return json(200, Object.values(reqs));
  const r = u.match(/discount-rules\/(\d+)\/review\?action=([A-Z]+)/);
  if (r) {
    const rule = rules.find((x) => String(x.rule_id) === r[1]);
    if (/^APPROVE$/.test(r[2])) rule.approval_status = 'APPROVED';
    if (/^REJECT$/.test(r[2])) rule.approval_status = 'REJECTED';
    return json(200, rule);
  }
  if (/discount-rules\/$/.test(u)) return json(200, rules);
  return json(404, { detail: 'Not Found' });
};

let failures = 0;
const check = (name, cond, extra) => { console.log((cond ? '  PASS ' : '  FAIL ') + name + (cond || extra === undefined ? '' : ' ' + JSON.stringify(extra).slice(0, 400))); if (!cond) failures++; };
const sent = [];
const bot = { transport: { sendText: async (to, text) => (sent.push({ to: store.normPhone(to), text }), 'id') }, sendForApproval: async (to, text, id) => (sent.push({ to: store.normPhone(to), text, id }), 'id') };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const express = require('express');
  const app = express();
  require('../src/console/server')._mountNotify(app, { customer: bot });
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (p, body, key = 'test-key-123') => realFetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const pa = require('../src/core/portalApprovals');

  let r = await post('/api/portal/loss-approval', { request_number: 'REQ-1' }, 'wrong');
  check('wrong key -> 401', r.status === 401, r);
  r = await post('/api/portal/loss-approval', { customer_name: 'x' });
  check('no request_number -> 400', r.status === 400, r);
  r = await post('/api/portal/loss-approval', { request_number: 'REQ-1', customer_name: 'Kalra Motors', customer_mobile: '9811111111', branch: 'Bijwasan', reason: 'old stock', remarks: 'made on portal', total_loss: 412.5, raised_by_login: 'ronak_sales', raised_by_mobile: '9000000222', lines: [{ part_no: '51000M82P10', part_name: 'Bumper', qty: 2, mrp: 1500, sale_price: 900, gst_percent: 28, purchase_cost: 1100, margin_percent: -18.2, min_price: 1150 }] });
  check('loss request accepted', r.status === 200 && r.body.ok && r.body.results[0].accepted, r);
  await wait(50);
  const card = sent.find((x) => x.id === 'LOSS-1');
  check('Prateek Sir gets LOSS-1', card && card.to === PRATEEK, sent);
  check('card has the parts, cost and loss', card && /51000M82P10/.test(card.text) && /cost ₹1,100/.test(card.text) && /Total loss: \*₹412\.5\*/.test(card.text) && /ronak_sales/.test(card.text), card && card.text);
  check('card has no backend words', card && !/http|json|endpoint|error/i.test(card.text), card && card.text);
  r = await post('/api/portal/loss-approval', { request_number: 'REQ-1', customer_name: 'Kalra Motors' });
  await wait(30);
  check('same request again: told already, no second card', r.body.results[0].already === true && sent.filter((x) => x.id === 'LOSS-1').length === 1, r);
  // The bot's own request, with its order waiting on it (15 Dec: one with no order waiting gets a card — test below).
  const realOrders = store.orders;
  store.orders = () => [...realOrders(), { id: 'ORD-9', status: 'lossPortal', lossPortal: { requestNumber: 'REQ-BOT' } }];
  r = await post('/api/portal/loss-approval', { request_number: 'REQ-BOT', remarks: 'Loss billing on ORD-9 (WhatsApp bot): …' });
  await wait(50);
  check("the bot's own loss request is not sent again", !sent.some((x) => /REQ-BOT/.test(x.text)), sent.map((x) => x.text.slice(0, 60)));
  store.orders = realOrders;

  // Someone else's OK is not his.
  let reply = await pa.decide(bot, { from: '919000000333', body: 'OK LOSS-1' });
  check('a non-approver OK is ignored', reply === null, reply);
  const before = sent.length;
  reply = await pa.decide(bot, { from: PRATEEK, buttonId: 'OK LOSS-1', body: '' });
  check('his OK approves it on the portal', reqs['REQ-1'].status === 'APPROVED' && /approved on the Dealer Portal/.test(reply || ''), { reply, st: reqs['REQ-1'].status });
  const pressed = calls.find((c) => /REQ-1\/approve/.test(c.url));
  check('pressed on the Super Admin login', pressed && /tok-test\.super/.test(pressed.auth), pressed);
  check('the one who raised it is told', sent.slice(before).some((x) => x.to === '919000000222' && /approved by Prateek Sir/.test(x.text)), sent.slice(before));
  reply = await pa.decide(bot, { from: PRATEEK, body: 'OK LOSS-1' });
  check('a second OK: already', /already approved/.test(reply || ''), reply);

  // Discount.
  r = await post('/api/portal/discount-approval', { rule_id: 6200, customer_name: 'Arjun Motors', brand: 'MARUTI', discount_percent: 12, old_percent: 10, raised_by_login: 'seema_sales' });
  await wait(50);
  const dcard = sent.find((x) => x.id === 'DISC-1');
  check('Prateek Sir gets DISC-1', dcard && /12%/.test(dcard.text) && /now 10%/.test(dcard.text) && /MARUTI/.test(dcard.text), dcard && dcard.text);
  r = await post('/api/portal/discount-approval', { rule_id: 6201, discount_percent: 5 });
  await wait(50);
  check("the bot's own discount rule is not sent again", !sent.some((x) => /6201/.test(x.text)), sent.map((x) => x.id));
  r = await post('/api/portal/discount-approval', { rule_id: 7000 });
  check('discount with no percent -> 400', r.status === 400, r);
  reply = await pa.decide(bot, { from: PRATEEK, body: 'NO DISC-1 bahut zyada hai' });
  check('his NO rejects the rule on the portal', rules[0].approval_status === 'REJECTED' && /rejected on the Dealer Portal/.test(reply || ''), { reply, st: rules[0].approval_status });
  reply = await pa.decide(bot, { from: PRATEEK, body: 'LOSS-9 dekho' });
  check('unknown id', /not found/.test(reply || ''), reply);

  // Backup read: every pending request is sent, one card at a time (founder, 30 Nov: "every customer discount aur
  // loss billing approval come one by one").
  reqs['REQ-OLD'] = { request_number: 'REQ-OLD', status: 'PENDING', remarks: 'portal', customer_name: 'Old Motors' };
  // ONLY THE PORTAL SENDS A REQUEST (founder, 30 Nov): the bot's own read makes no card by default.
  delete process.env.PORTAL_APPROVAL_FIND;
  const before0 = sent.length;
  const b0 = await pa.backup(bot);
  await wait(50);
  check('by default the bot finds no request itself: no card for one pending on the portal', b0.fresh === 0 && sent.length === before0 && !pa.get('LOSS-2'), { b0, sent: sent.slice(before0) });
  // The older behaviour, switched on, for the cases below.
  process.env.PORTAL_APPROVAL_FIND = 'on';
  let b = await pa.backup(bot);
  await wait(50);
  check('a request already pending on the portal is sent', b.fresh === 1 && sent.some((x) => x.id === 'LOSS-2' && /REQ-OLD/.test(x.text)), { b, ids: sent.map((x) => x.id) });
  reqs['REQ-NEW'] = { request_number: 'REQ-NEW', status: 'PENDING', remarks: 'portal', customer_name: 'Farman Motors' };
  reqs['REQ-NEW2'] = { request_number: 'REQ-NEW2', status: 'PENDING', remarks: 'portal', customer_name: 'Gupta Auto' };
  b = await pa.backup(bot);
  await wait(50);
  check('while LOSS-2 is with him, the next two wait', b.fresh === 2 && !sent.some((x) => /REQ-NEW/.test(x.text)) && pa.get('LOSS-3').status === 'queued' && pa.get('LOSS-4').status === 'queued', { b, ids: sent.map((x) => x.id) });
  reply = await pa.decide(bot, { from: PRATEEK, body: 'OK LOSS-4' });
  check('an answer to a card not sent yet: answer the one before', /answer that one first/.test(reply || '') && reqs['REQ-NEW2'].status === 'PENDING', reply);
  reply = await pa.decide(bot, { from: PRATEEK, body: 'OK LOSS-2' });
  await wait(80);
  const c3 = sent.find((x) => x.id === 'LOSS-3');
  check('his answer brings the next card, oldest first, saying one more waits', /approved/.test(reply || '') && c3 && /REQ-NEW\b/.test(c3.text) && /1 more waiting/.test(c3.text) && !sent.some((x) => x.id === 'LOSS-4'), { reply, ids: sent.map((x) => x.id), t: c3 && c3.text });
  reqs['REQ-NEW'].status = 'APPROVED';
  const n0 = sent.length;
  await pa.backup(bot);
  await wait(50);
  const c4 = sent.find((x) => x.id === 'LOSS-4');
  check('decided on the portal by hand: card closed, he is told, the next comes', pa.get('LOSS-3').status.startsWith('already approved') && sent.slice(n0).some((x) => /approved on the Dealer Portal directly/.test(x.text)) && c4 && /REQ-NEW2/.test(c4.text) && !/more waiting/.test(c4.text), { s: pa.get('LOSS-3'), ids: sent.slice(n0).map((x) => x.id || x.text.slice(0, 40)) });
  reqs['REQ-Q'] = { request_number: 'REQ-Q', status: 'PENDING', remarks: 'portal' };
  await pa.backup(bot);
  await wait(50);
  reqs['REQ-Q'].status = 'REJECTED';
  const n1 = sent.length;
  await pa.backup(bot);
  check('one decided on the portal while still waiting: closed quietly', pa.get('LOSS-5').status.startsWith('already rejected') && !sent.slice(n1).some((x) => /LOSS-5/.test(x.text || '')), { s: pa.get('LOSS-5'), t: sent.slice(n1) });

  // LIVE, LOSS-1 (30 Nov): approve answered 502, he was told "please do it there", and the portal showed it approved.
  pa._setRecheck([20, 20, 20]);
  reqs['REQ-NEW2'].answer502 = 'late';
  const n2 = sent.length;
  reply = await pa.decide(bot, { from: PRATEEK, body: 'OK LOSS-4' });
  check('a portal error: he is told it is being checked, not "do it there"', /agle 5 minute check karta rahunga/.test(reply || '') && !/please do it there/.test(reply || ''), reply);
  await wait(150);
  check('...the portal shows it approved: he is told it is done, the card closed', pa.get('LOSS-4').status === 'approved' && sent.slice(n2).some((x) => x.to === PRATEEK && /LOSS-4.*approved on the Dealer Portal/.test(x.text || '')), { s: pa.get('LOSS-4'), t: sent.slice(n2).map((x) => (x.text || '').slice(0, 80)) });
  reqs['REQ-STUCK'] = { request_number: 'REQ-STUCK', status: 'PENDING', remarks: 'portal', answer502: 'never' };
  await pa.backup(bot);
  await wait(60);
  const stuckId = ['LOSS-6', 'LOSS-7'].find((x) => pa.get(x) && pa.get(x).ref === 'REQ-STUCK');
  const n3 = sent.length;
  reply = await pa.decide(bot, { from: PRATEEK, body: 'OK ' + stuckId });
  await wait(150);
  check('...still pending after the checks: he is told to send OK again or do it there', pa.get(stuckId).status === 'open' && sent.slice(n3).some((x) => x.to === PRATEEK && /5 minute baad bhi/.test(x.text || '')), { id: stuckId, s: pa.get(stuckId), t: sent.slice(n3).map((x) => (x.text || '').slice(0, 80)) });

  // 15 Dec, live: ORD-2633's request, raised by the bot but sent again by hand after the bot gave up — no order waits on
  // it, so it is a card for Prateek Sir, not left to an approval flow that is not following it.
  reqs['REQ-ORPHAN'] = { request_number: 'REQ-ORPHAN', request_id: 'REQ-ORPHAN', status: 'PENDING', remarks: 'Loss billing on ORD-2633 (WhatsApp bot): …', dealer_name: 'Hare Krishna Hardware', sales_agent_name: 'Nirmal', order_lines: [{ part_no: 'M31-24X25-48-288', part_name: 'Masking Tape', qty: 576, mrp: 46, invoice_unit_price_incl_gst: 24.3, sale_price_ex_tax: 20.59, tax_percent: 18, purchase_price: 21.77, margin_percent: -5.4, minimum_allowed_unit_price: 25.7 }] };
  const realOrders2 = store.orders;
  const ord2633 = { id: 'ORD-2633', status: 'lossFailed', chatId: '919000000555@cloud', punchedBy: '919000000555', portalCustomer: { name: 'Hare Krishna Hardware' }, lossDetail: { lines: [{ partNo: 'M31-24X25-48-288' }] } };
  const ord2700 = { id: 'ORD-2700', status: 'confirmed', chatId: '919000000556@cloud', punchedBy: '919000000556', portalCustomer: { name: 'Other Motors' } };
  let lossStarts = 0;
  require('../src/core/lossPortal').start = () => { lossStarts++; };
  store.orders = () => [...realOrders2(), ord2633, ord2700];
  await post('/api/portal/loss-approval', { request_number: 'REQ-ORPHAN', remarks: 'Loss billing on ORD-2633 (WhatsApp bot): …' });
  await wait(80);
  const orphan = Array.from({ length: 30 }, (_, i) => pa.get('LOSS-' + (i + 1))).find((x) => x && x.ref === 'REQ-ORPHAN');
  check('a bot request no order waits on: a card is made for it', Boolean(orphan), orphan);
  // (one-by-one in this test: the card may still be queued — its text is checked as it will be sent)
  const oc = orphan && { text: pa._lossText(orphan) };
  check('a card the portal sent bare is completed: customer, part, MRP, sale, cost, total loss, who raised it', oc && /Hare Krishna Hardware/.test(oc.text) && /M31-24X25-48-288/.test(oc.text) && /Masking Tape/.test(oc.text) && /× 576/.test(oc.text) && /Total loss/.test(oc.text) && /Nirmal/.test(oc.text) && /ORD-2633/.test(oc.text), oc && oc.text);
  for (let i = 1; i <= 30; i++) { const x = pa.get('LOSS-' + i) || pa.get('DISC-' + i); if (x && x !== orphan && x.status === 'open') x.status = 'closed'; }
  orphan.status = 'open';
  const n9 = sent.length;
  await pa.decide(bot, { from: PRATEEK, body: 'OK ' + orphan.id });
  await wait(50);
  check('a failed bot order it names follows the request again (its loss flow marks it placed and tells the agent)', ord2633.status === 'lossPortal' && ord2633.lossPortal.requestNumber === 'REQ-ORPHAN' && ord2633.lossPortal.lines[0] === 'M31-24X25-48-288' && lossStarts > 0, ord2633);
  check('...and the card path does not tell its agent a second time', !sent.slice(n9).some((x) => x.to === '919000000555'), sent.slice(n9));
  // An order that did not give up (here: already placed) is not taken over; its agent is told by the card path.
  reqs['REQ-OTHER'] = { request_number: 'REQ-OTHER', request_id: 'REQ-OTHER', status: 'PENDING', remarks: 'Loss billing on ORD-2700 (WhatsApp bot): …', dealer_name: 'Other Motors', order_lines: [] };
  await post('/api/portal/loss-approval', { request_number: 'REQ-OTHER', remarks: 'Loss billing on ORD-2700 (WhatsApp bot): …' });
  await wait(80);
  const other = Array.from({ length: 40 }, (_, i) => pa.get('LOSS-' + (i + 1))).find((x) => x && x.ref === 'REQ-OTHER');
  for (let i = 1; i <= 40; i++) { const x = pa.get('LOSS-' + i) || pa.get('DISC-' + i); if (x && x !== other && x.status === 'open') x.status = 'closed'; }
  if (other) other.status = 'open';
  const n10 = sent.length;
  if (other) await pa.decide(bot, { from: PRATEEK, body: 'OK ' + other.id });
  await wait(50);
  check('a request naming an order that did not give up: order left as it is, its agent told', ord2700.status === 'confirmed' && sent.slice(n10).some((x) => x.to === '919000000556' && /ORD-2700/.test(x.text)), { st: ord2700.status, other: other && other.id, sent: sent.slice(n10) });
  store.orders = realOrders2;

  srv.close();
  console.log(failures ? `${failures} FAILED` : 'all passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
