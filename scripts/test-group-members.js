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
  fs.rmSync(D, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('CRASH', e.stack); process.exit(1); });
