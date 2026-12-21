'use strict';
// 15 Dec, live: ORD-2633's loss request was refused 4 times, "Bearer token is required." — POST /finance/approval-requests
// answered 307 to http://…/approval-requests/ and fetch dropped the Authorization header on the redirect.
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-portal-redirect-' + process.pid);
fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
process.env.DEALER_PORTAL_BASE_URL = 'https://portal.test/api/v1';
process.env.DEALER_PORTAL_TOKEN = 'test-token';
process.env.DEALER_PORTAL_MOCK = 'false';
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };
const calls = [];
global.fetch = async (url, opt) => {
  calls.push({ url: String(url), auth: opt.headers && opt.headers.Authorization, redirect: opt.redirect, body: opt.body });
  const u = new URL(url);
  if (!u.pathname.endsWith('/')) return { status: 307, ok: false, headers: new Map([['location', 'http://portal.test' + u.pathname + '/']]), text: async () => '', json: async () => ({}) };
  return { status: 201, ok: true, headers: new Map([['content-type', 'application/json']]), text: async () => '{"request_number":"REQ-1"}', json: async () => ({ request_number: 'REQ-1' }) };
};
(async () => {
  const portal = require('../src/integrations/dealerPortal');
  const r = await portal.requestLossApproval({ dealerId: 755, lines: [{ part_no: 'X', quantity: 1, unit_price: 1 }] }).catch((e) => ({ error: e.message }));
  check('loss request goes to the path with the slash (no redirect needed)', calls[0] && /\/finance\/approval-requests\/$/.test(calls[0].url), calls);
  check('...and is taken', r && r.request_number === 'REQ-1', r);
  calls.length = 0;
  await portal._apiForTest ? null : null;
  // Any route that redirects: followed once on https with the token kept.
  const api = portal._api || null;
  if (api) {
    await api('POST', '/some/route', { a: 1 }, false, 'sales');
    check('a 307 to http is followed over https', calls.length === 2 && calls[1].url.startsWith('https://portal.test/api/v1/some/route/'), calls);
    check('...with the Authorization header kept', calls[1] && calls[1].auth === 'Bearer test-token', calls);
    check('...and the same body', calls[1] && calls[1].body === calls[0].body, calls);
  } else check('portal._api exported for the redirect test', false);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
