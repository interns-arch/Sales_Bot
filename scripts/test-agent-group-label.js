'use strict';
// The portal's group label ("Agent Ronak- 9217030415") set on the Super Admin login, naming the portal's Agent as it
// is now, the Agent column left as it is (founder, 30 Nov: "fix the group label with super admin login"). Portal
// stubbed at the network.
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-aglabel-' + process.pid);
fs.rmSync(D, { recursive: true, force: true });
fs.mkdirSync(D, { recursive: true });
process.env.DATA_DIR = D;
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_TOKEN', 'DEALER_PORTAL_ADMIN_TOKEN', 'DEALER_PORTAL_APPROVER_TOKEN', 'CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET']) process.env[k] = '';
process.env.DEALER_PORTAL_BASE_URL = 'https://portal.example.test/api/v1';
process.env.DEALER_PORTAL_USERNAME = 'test.sales';
process.env.DEALER_PORTAL_PASSWORD = 'test-only';
process.env.DEALER_PORTAL_ADMIN_USERNAME = 'test.admin';
process.env.DEALER_PORTAL_ADMIN_PASSWORD = 'test-only';
process.env.DEALER_PORTAL_APPROVER_USERNAME = 'test.super';
process.env.DEALER_PORTAL_APPROVER_PASSWORD = 'test-only';
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };

const rows = { 101: { id: 101, Agent: 'shubham_maurya_sales', GroupName: '' }, 102: { id: 102, Agent: '', GroupName: '' }, 103: { id: 103, Agent: 'instagram_agent', GroupName: '' }, 104: { id: 104, Agent: '', GroupName: '' } };
const calls = [];
let tokenOf = {};
global.fetch = async (url, opts = {}) => {
  const u = String(url).replace(/^https:\/\/portal\.example\.test\/api\/v1/, '');
  const body = opts.body ? JSON.parse(opts.body) : null;
  const json = (status, data) => ({ ok: status < 300, status, headers: { get: () => 'application/json' }, json: async () => data, text: async () => JSON.stringify(data) });
  if (/login/.test(u)) { const t = 'tok-' + body.username; tokenOf[t] = body.username; return json(200, { access_token: t, expires_in: 3600 }); }
  const who = tokenOf[String((opts.headers || {}).Authorization || '').replace('Bearer ', '')];
  calls.push({ method: opts.method || 'GET', u, body, who });
  const pm = u.match(/^\/account\/update\/customer-agent-mapping\/(\d+)$/);
  if (pm && opts.method === 'PATCH') {
    if (who !== 'test.super') return json(403, { detail: 'Only Super Admin can manage mapping approvals.' });
    if (pm[1] === '104') return json(400, { detail: 'Parent dealer in GroupName was not found' });
    rows[pm[1]] = { ...rows[pm[1]], Agent: body.agent_name, GroupName: body.group_name };
    return json(200, { ok: true });
  }
  if (/^\/account\/update\/customer-agent-mapping\?/.test(u)) return json(200, { items: Object.values(rows) });
  return json(404, { detail: 'Not Found' });
};
require('../src/core/salesAgents').list = () => [
  { phone: '917355374975', name: 'Shubham Maurya', username: 'shubham_maurya_sales', salesTeam: true },
  { phone: '919217030415', name: 'Ronak', username: 'ronak_sales', salesTeam: true },
];
const ag = require('../src/core/agentGroups');

(async () => {
  // Kept for Ronak weeks ago; the portal's Agent is Shubham Maurya now.
  const r1 = await ag.assign(101, 'Old Account', 'Ronak', '9217030415');
  const p1 = calls.find((c) => c.method === 'PATCH' && /\/101$/.test(c.u));
  check('set on the Super Admin login', r1 === 'set' && p1 && p1.who === 'test.super', { r1, p1 });
  check('the label names the portal Agent now, and the Agent is left as it is', p1.body.group_name === 'Agent Shubham Maurya- 7355374975' && p1.body.agent_name === 'shubham_maurya_sales' && rows[101].Agent === 'shubham_maurya_sales', p1.body);

  // No Agent yet: the kept agent, by their LOGIN (never a display name).
  const r2 = await ag.assign(102, 'New Account', 'Ronak', '9217030415');
  const p2 = calls.find((c) => c.method === 'PATCH' && /\/102$/.test(c.u));
  check('no Agent: agent set by login, label with name and number', r2 === 'set' && p2.body.agent_name === 'ronak_sales' && p2.body.group_name === 'Agent Ronak- 9217030415', p2 && p2.body);

  // An Agent who is not on our sales team: left alone.
  const r3 = await ag.assign(103, 'Insta Account', 'Ronak', '9217030415');
  check('an Agent not on our team: nothing written', r3 === 'had' && !calls.some((c) => c.method === 'PATCH' && /\/103$/.test(c.u)), r3);

  // Already has a label: nothing written.
  const n = calls.filter((c) => c.method === 'PATCH').length;
  const r4 = await ag.assign(101, 'Old Account', 'Ronak', '9217030415');
  check('already labelled: nothing written', r4 === null || r4 === 'had' ? calls.filter((c) => c.method === 'PATCH').length === n : false, r4);

  // A refusal that will not change (founder, 7 Dec): not tried again, still listed.
  const r5 = await ag.assign(104, 'No Parent Dealer', 'Ronak', '9217030415');
  check('portal says "not found": given up', r5 === 'given_up', r5);
  const before = calls.length;
  const out = await ag.retryAll();
  check('retry: nothing read or written for it', !calls.slice(before).some((c) => /\/104$|No%20Parent/.test(c.u)) && out.given_up === 1, out);
  const w = ag.waiting().find((e) => e.id === '104');
  check('still listed, marked given up', w && w.gaveUp === true, w);
  check('an older entry with the same refusal counts as given up', ag._permanent('Dealer Portal PATCH /account/update/customer-agent-mapping/8406 -> HTTP 400 {"detail":"Parent dealer in GroupName was not found"}') && ag._permanent('PATCH x -> HTTP 400 {"detail":"Customer account name is duplicated"}') && !ag._permanent('HTTP 403 Only Super Admin') && !ag._permanent('HTTP 502 Bad Gateway'));

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(D, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
