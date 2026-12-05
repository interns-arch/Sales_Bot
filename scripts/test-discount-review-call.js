'use strict';
// The portal's discount review, called as its own page calls it (found 28 Nov: review?action=APPROVE, body {}), and
// checked by reading the rule back (live, rule 6191: "approve" in small letters answered OK and changed nothing, and
// the bot said "live"). Loss approve/reject send {} like the portal's page.
const path = require('path');
const fs = require('fs');
const os = require('os');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_APPROVER_TOKEN', 'CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET', 'DEALER_PORTAL_TOKEN', 'DEALER_PORTAL_ADMIN_TOKEN']) process.env[k] = '';
process.env.DEALER_PORTAL_BASE_URL = 'https://portal.example.test/api/v1';
process.env.DEALER_PORTAL_USERNAME = 'test.sales';
process.env.DEALER_PORTAL_PASSWORD = 'test-only';
process.env.DEALER_PORTAL_ADMIN_USERNAME = 'test.admin';
process.env.DEALER_PORTAL_ADMIN_PASSWORD = 'test-only';
process.env.DEALER_PORTAL_APPROVER_USERNAME = 'test.super';
process.env.DEALER_PORTAL_APPROVER_PASSWORD = 'test-only';
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-review-'));
config.sharedDir = path.join(config.dataDir, 'shared');
const dp = config.dealerPortal;

const rules = { 6191: 'PENDING', 6192: 'PENDING' };
let honour = true; // false: the portal answers OK and changes nothing, whatever the action
const calls = [];
global.fetch = async (url, opts = {}) => {
  const u = String(url).replace(dp.baseUrl, '');
  const body = opts.body === undefined ? undefined : JSON.parse(opts.body);
  calls.push({ method: opts.method || 'GET', u, body });
  const json = (status, data) => ({ ok: status < 300, status, headers: { get: () => 'application/json' }, json: async () => data, text: async () => JSON.stringify(data) });
  if (/login/.test(u)) return json(200, { access_token: 'tok', expires_in: 3600 });
  const rv = u.match(/^\/discount-rules\/(\d+)\/review\?action=(\w+)$/);
  if (rv) {
    if (honour && rv[2] === 'APPROVE') rules[rv[1]] = 'APPROVED';
    if (honour && rv[2] === 'REJECT') rules[rv[1]] = 'REJECTED';
    return json(200, { message: 'ok' }); // like the live answer: no status in it
  }
  if (/^\/discount-rules\/$/.test(u)) return json(200, Object.entries(rules).map(([id, s]) => ({ rule_id: Number(id), approval_status: s })));
  if (/approval-requests\/[^/]+\/(approve|reject)$/.test(u)) return json(200, { message: 'ok' });
  return json(404, { detail: 'Not Found' });
};

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };

(async () => {
  const portal = require('../src/integrations/dealerPortal');
  const r = await portal.approveDiscountRule({ rule_id: 6191, approval_status: 'PENDING' });
  const first = calls.find((c) => /review/.test(c.u));
  check('the first try is action=APPROVE with a {} body, as the portal page does', first && /action=APPROVE$/.test(first.u) && JSON.stringify(first.body) === '{}', first);
  check('approved only once the portal shows APPROVED', r.approved === true && rules[6191] === 'APPROVED', r);

  honour = false;
  calls.length = 0;
  const r2 = await portal.approveDiscountRule({ rule_id: 6192, approval_status: 'PENDING' });
  check('the portal answers OK but changes nothing: NOT approved (no false "live")', r2.approved === false && /PENDING/.test(r2.why || ''), r2);
  check('...every spelling was tried', calls.filter((c) => /review/.test(c.u)).map((c) => c.u.split('=')[1]).join() === 'APPROVE,approve,APPROVED');

  honour = true;
  calls.length = 0;
  await portal.reviewLossRequest('REQ-1', 'approve');
  const la = calls.find((c) => /REQ-1\/approve$/.test(c.u));
  check('loss approve sends {} like the portal page', la && JSON.stringify(la.body) === '{}', la);
  await portal.reviewLossRequest('REQ-2', 'reject');
  const lr = calls.find((c) => /REQ-2\/reject$/.test(c.u));
  check('loss reject with no reason sends {}', lr && JSON.stringify(lr.body) === '{}', lr);

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(config.dataDir, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
