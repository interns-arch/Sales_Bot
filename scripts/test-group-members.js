'use strict';
// Customer groups from the dashboard (founder, 19 Nov): who joins a new customer's group, and people added to or
// removed from a group.
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-grp-' + process.pid);
fs.rmSync(D, { recursive: true, force: true });
fs.mkdirSync(D, { recursive: true });
process.env.DATA_DIR = D;
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'NEW_CUSTOMER_GROUP_STAFF']) delete process.env[k];
process.env.WHAPI_TOKEN = 'test-token';
process.env.NEVER_IN_GROUPS = '919999492550';
const gm = require('../src/core/groupMembers');
const cg = require('../src/core/customerGroup');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };
const calls = [];
let refuse = null;
global.fetch = async (url, opts = {}) => {
  calls.push({ url: String(url), method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
  if (refuse) return { ok: false, status: refuse, json: async () => ({ error: { message: 'not an admin' } }) };
  if (/\/groups\?count/.test(url)) return { ok: true, json: async () => ({ groups: [{ id: '120363000000000001@g.us', name: 'ABC Auto X Cartrends', participants_count: 3, participants: [{ id: '919217030421@s.whatsapp.net', rank: 'creator' }] }, { id: '120363000000000002@g.us', name: 'Other Group', participants_count: 9, participants: [{ id: '919217030421@s.whatsapp.net', rank: 'member' }] }] }) };
  if (/\/groups\/\d+@g\.us$/.test(url)) return { ok: true, json: async () => ({ name: 'ABC Auto X Cartrends', participants: [{ id: '919217030421@s.whatsapp.net', rank: 'creator' }, { id: '919811100000@s.whatsapp.net', rank: 'member' }] }) };
  return { ok: true, json: async () => ({ success: true }) };
};
(async () => {
  // Defaults.
  check('until saved: the server setting (N.K. Jain, Arun Sir)', JSON.stringify(gm.defaultPhones()) === JSON.stringify(['919810238966', '919773900582']), gm.defaultPhones());
  const r = gm.saveDefaults({ members: [{ phone: '9810238966', name: 'N.K. Jain' }, { phone: '9217030415', name: 'Ronak' }, { phone: '9999492550', name: 'Prateek Sir' }], addAgent: false });
  check('saved; Prateek Sir left out (never in groups)', r.ok && r.leftOut && r.leftOut[0] === '919999492550' && gm.defaultPhones().join(',') === '919810238966,919217030415', r);
  const m = cg.membersFor({ phone: '9811100000', contactPhone: '9811100001', agentPhone: '919650000000' });
  check('a new group: customer + contact + the saved people, no agent (unticked)', m.join(',') === '919811100000,919811100001,919810238966,919217030415', m);
  gm.saveDefaults({ members: { 919810238966: 'N.K. Jain' }, addAgent: true });
  check('ticked: the agent joins too', cg.membersFor({ phone: '9811100000', agentPhone: '919650000000' }).includes('919650000000'));
  check('a wrong number is refused', /10-digit/.test(gm.saveDefaults({ members: [{ phone: '12345' }] }).error || ''));

  // Groups.
  const list = await gm.list({ fresh: true });
  check('groups listed with whether the bot is admin', list.length === 2 && list[0].name === 'ABC Auto X Cartrends' && list[0].botRank === 'creator' && list[1].botRank === 'member', list);
  const g = await gm.members('120363000000000001');
  check('members read; the bot is admin', g.botAdmin && g.members.length === 2 && g.members[0].self, g);
  calls.length = 0;
  const a = await gm.add('120363000000000001', '9811122222');
  check('add: POST participants with the number', a.ok && calls[0].method === 'POST' && /\/groups\/120363000000000001@g\.us\/participants$/.test(calls[0].url) && calls[0].body.participants[0] === '919811122222', calls);
  check('add: never Prateek Sir', /never put in a group/.test((await gm.add('120363000000000001', '9999492550')).error || ''));
  calls.length = 0;
  const d = await gm.remove('120363000000000001', '919811100000');
  check('remove: DELETE participants with the number', d.ok && calls[0].method === 'DELETE' && calls[0].body.participants[0] === '919811100000', calls);
  check('remove: never the group number itself', /never removed/.test((await gm.remove('120363000000000001', '919217030421')).error || ''));
  refuse = 403;
  check('not an admin: said plainly', /not an admin/.test((await gm.add('120363000000000002', '9811122222')).error || ''));
  // Link a group to a customer (24 Nov).
  refuse = null;
  const portal = require('../src/integrations/dealerPortal');
  portal.account = async (id) => (Number(id) === 3914 ? { id: 3914, name: 'Noida Bumper Repair', phone: '9811118786', state_name: 'Uttar Pradesh' } : null);
  portal.lookupCustomer = async () => ({ found: true, buyerId: 3914, branchId: 23, name: 'Noida Bumper Repair', phone: '919811118786' });
  const lk = await gm.link('120363423648848525', '3914');
  check('linked: the group is that customer now', lk.ok && lk.customer.name === 'Noida Bumper Repair' && require('../src/core/groupCustomer').get('wag-120363423648848525@whapi').buyerId === 3914, lk);
  check('...and the members view says so', (await gm.members('120363423648848525')).customer.accountId === 3914);
  check('an unknown account is refused', /No account/.test((await gm.link('120363423648848525', '999')).error || ''));
  // Linked by its members (24 Nov).
  const gc2 = require('../src/core/groupCustomer');
  const customers = require('../src/core/customers');
  const accounts = { '919868488786': { found: true, buyerId: 3914, branchId: 23, name: 'Noida Bumper Repair' }, '919811100001': { found: true, buyerId: 77, name: 'Other Motors' } };
  customers.resolve = async (p) => accounts[p] || { found: false };
  let members2 = ['919217030421', '919953943927', '919868488786'];
  global.fetch = async (url) => ({ ok: true, json: async () => ({ name: 'CARTRENDS🤝NOIDA BUMPER REPAIR', participants: members2.map((p) => ({ id: p + '@s.whatsapp.net', rank: 'member' })) }) });
  gc2.isStaffNumber = (p) => String(p).endsWith('9953943927');
  const a1 = await gm.linkByMembers('wag-120363400000000777@whapi');
  check("the customer own number among the members: linked to that account", a1.linked && a1.linked.accountId === 3914 && gc2.get('wag-120363400000000777@whapi').buyerId === 3914, a1);
  members2 = ['919217030421', '919868488786', '919811100001'];
  const a2 = await gm.linkByMembers('wag-120363400000000888@whapi');
  check('two customers among the members: left alone', a2.skipped === 'several customers' && !gc2.get('wag-120363400000000888@whapi'), a2);
  const a3 = await gm.linkByMembers('wag-120363400000000888@whapi');
  check('not looked at again within six hours', a3.skipped === 'looked at lately', a3);
  fs.rmSync(D, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('CRASH', e.stack); process.exit(1); });
