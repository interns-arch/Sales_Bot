'use strict';
// Anything an agent sets off goes on his own Dealer Portal login (founder, 4 Dec: "always use his login … part enq,
// everything"). Made-up numbers and logins; nothing goes to the portal.
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const fs = require('fs');
const config = require('../src/config');
config.dealerPortal.staffLogins = { 9000020100: { username: 'agent_x', password: 'not-real', userId: 77 } };
const portal = require('../src/integrations/dealerPortal');
const actor = require('../src/core/portalActor');
let fail = 0;
const ok = (c, m, x) => { console.log((c ? '  PASS ' : '  FAIL ') + m + (c || x === undefined ? '' : ' ' + x)); if (!c) fail++; };
(async () => {
  ok((await actor.run('919000020100', async () => portal._asActor('sales', async (as) => as))) === 'staff:agent_x', 'an agent with a login: his login');
  ok((await actor.run('919000099999', async () => portal._asActor('sales', async (as) => as))) === 'sales', 'a customer (no login): the sales login');
  ok((await portal._asActor('sales', async (as) => as)) === 'sales', 'nobody acting: the sales login');
  const tried = [];
  const r = await actor.run('919000020100', () => portal._asActor('sales', async (as) => { tried.push(as); if (as !== 'sales') { const e = new Error('HTTP 403'); e.status = 403; throw e; } return 'done'; }));
  ok(r === 'done' && tried.join(',') === 'staff:agent_x,sales', 'refused on his login (403): done on the sales login', tried.join(','));
  let thrown = null;
  await actor.run('919000020100', () => portal._asActor('sales', async () => { const e = new Error('HTTP 422'); e.status = 422; throw e; })).catch((e) => (thrown = e));
  ok(thrown && thrown.status === 422, 'any other error is not retried on another login');
  const later = await actor.run('919000020100', () => new Promise((res) => setTimeout(() => res(require('../src/core/portalActor').phone()), 5)));
  ok(later === '919000020100', 'still known in work the message set off later');
  const src = fs.readFileSync(require.resolve('../src/integrations/dealerPortal'), 'utf8');
  ok(/asActor\('sales', \(as\) => analyzeCall\('\/PUSH_ORDER\/commercial-analyze'/.test(src), 'part enquiry (commercial-analyze) goes through asActor');
  ok(/asActor\('sales', \(as\) => api\('POST', '\/purchase-orders\/advance_order_analysis'/.test(src), 'advance order check goes through asActor');
  ok(/portalActor'\)\.run\(m && m\.from/.test(fs.readFileSync(require.resolve('../src/bots/customerBot'), 'utf8')), 'every message is handled with its sender acting');
  console.log(fail ? `❌ ${fail} FAILED` : 'all passed');
  process.exit(fail ? 1 : 0);
})();
