'use strict';
// Prateek Sir changes a customer's agent from WhatsApp, done on the Dealer Portal with the Super Admin login
// (founder, 30 Nov). Portal and WhatsApp stubbed.
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-agmap-' + process.pid);
fs.rmSync(D, { recursive: true, force: true });
fs.mkdirSync(D, { recursive: true });
process.env.DATA_DIR = D;
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHAPI_TOKEN']) delete process.env[k];
process.env.AGENT_MAPPERS = '919999492550';
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };

const portal = require('../src/integrations/dealerPortal');
const ac = require('../src/core/agentChange');
require('../src/core/escalation').ensureWindow = async () => {};
require('../src/core/agentMap').ensure = async () => null;
require('../src/core/agentMap').note = () => {};
let approver = true;
portal.hasApprover = () => approver;
const CUSTS = [
  { id: 309, name: 'Lakshmi Motor Co Ct', phone: '9971424058', city: 'Delhi', agent: 'ronak_sales' },
  { id: 310, name: 'Lakshmi Auto', phone: '9811100000', city: 'Noida', agent: null },
];
ac.customers = (q) => CUSTS.filter((c) => String(c.id) === String(q) || c.name.toLowerCase().includes(String(q || '').toLowerCase()));
require('../src/core/salesAgents').list = () => [{ phone: '917355374975', name: 'Shubham Maurya', username: 'shubham_maurya_sales', salesTeam: true }, { phone: '919217030415', name: 'Ronak', username: 'ronak_sales', salesTeam: true }];
require('../src/core/agentMap').load = () => ({ byAccount: Object.fromEntries(CUSTS.map((c) => [c.id, c])) });
let mappingNow = 'ronak_sales';
let reviewed = [];
let requested = [];
portal.requestAgentChange = async (id, login, reason) => (requested.push({ id, login, reason }), { request_id: 'DCR-77', status: 'PENDING' });
portal.reviewAgentChange = async (id, d) => { reviewed.push({ id, d }); mappingNow = 'shubham_maurya_sales'; return { ok: true }; };
portal.agentMappingOf = async () => ({ Agent: mappingNow });
const { changeCustomerAgent } = require('../src/agent/tools/agentMapping');
const sent = [];
const bot = { transport: { sendText: async (to, text) => (sent.push({ to, text }), 'id') } };
const PR = '919999492550';
const call = async (args, body = '', from = PR) => JSON.parse(await changeCustomerAgent.invoke(args, { configurable: { bot, chatId: from + '@cloud', phone: from, message: { from, chatId: from + '@cloud', body } } }));

(async () => {
  const no = await call({ customer: 'Lakshmi Motor Co Ct', agent: 'Shubham', reason: 'beat change' }, '', '917355374975');
  check('someone else: refused', !no.done && /sirf Prateek Sir/.test(no.say), no);
  const noReason = await call({ customer: 'Lakshmi Motor Co Ct', agent: 'Shubham Maurya', reason: 'Staff request' }, 'Lakshmi Motor Co Ct ka agent shubham maurya kardo');
  check('a reason he never gave is not used: a plain note instead', /Reason: Changed by Prateek Sir on WhatsApp/.test(noReason.show || '') && !/Staff request/.test(noReason.show || ''), noReason);
  require('../src/agent/tools/agentMapping')._pending.delete('919999492550@cloud');
  const several = await call({ customer: 'Lakshmi', agent: 'Shubham Maurya', reason: 'beat change' }, 'Lakshmi ka agent shubham maurya kar do, beat change');
  check('part of a name, two fit: a numbered list with city and agent now, nothing changed', !several.done && /^"Lakshmi" se ye customer milte hain/.test(several.show || '') && /\d\. \*Lakshmi Motor Co Ct\* · Delhi/.test(several.show) && /\d\. \*Lakshmi Auto\*/.test(several.show) && /agent: ronak_sales/.test(several.show) && !requested.length, several);
  const tooBig = await call({ pick: 5 }, '5');
  check('a number beyond the list: told the range', /1 se 2 tak/.test(tooBig.say || ''), tooBig);
  const nMotor = Number(((several.show || '').match(/(\d)\. \*Lakshmi Motor Co Ct/) || [])[1]);
  const picked = await call({ pick: nMotor }, String(nMotor));
  check('his "1": that customer, the agent and reason he asked for, a preview', /Customer: \*Lakshmi Motor Co Ct\*/.test(picked.show || '') && /New agent: \*Shubham Maurya\*/.test(picked.show) && /Reason: beat change/.test(picked.show) && /OK MAP-\d+/.test(picked.show), picked);
  require('../src/agent/tools/agentMapping')._pending.delete('919999492550@cloud');
  const several2 = await call({ customer: 'Lakshmi', agent: 'Shubham Maurya' }, 'Lakshmi ka agent shubham maurya kar do');
  const nAuto = Number(((several2.show || '').match(/(\d)\. \*Lakshmi Auto/) || [])[1]);
  const bare2 = await call({}, String(nAuto));
  check('a bare number with no pick passed: still that customer', /Customer: \*Lakshmi Auto\*/.test(bare2.show || ''), bare2);
  require('../src/agent/tools/agentMapping')._pending.delete('919999492550@cloud');
  const prev = await call({ accountId: 309, agent: 'shubham', reason: 'beat change' });
  check('the preview: customer, agent now, new agent, reason, OK MAP-…', !prev.done && /Lakshmi Motor Co Ct/.test(prev.show) && /Agent now: ronak_sales/.test(prev.show) && /New agent: \*Shubham Maurya\*/.test(prev.show) && /OK MAP-\d+/.test(prev.show) && !requested.length, prev);
  const id = prev.show.match(/MAP-\d+/)[0];
  const wrong = await call({ decision: 'yes', requestId: id }, 'OK MAP-999');
  check('an OK with another id: nothing changed', !wrong.done && !requested.length, wrong);
  const ok = await call({ decision: 'yes', requestId: id }, `OK ${id}`);
  check('his OK: requested and approved on the portal, read back', ok.done && requested.length === 1 && requested[0].login === 'shubham_maurya_sales' && reviewed[0].id === 'DCR-77' && /ab \*Shubham Maurya\* hai/.test(ok.say), { ok, requested, reviewed });
  check('the new agent and the old one are told', sent.some((x) => x.to === '917355374975' && /ab aapke customer hain/.test(x.text)) && sent.some((x) => x.to === '919217030415' && /Shubham Maurya ke customer/.test(x.text)), sent);
  check('the dashboard record says approved, by Prateek Sir on WhatsApp', JSON.parse(fs.readFileSync(path.join(D, 'agent-change-requests.json'), 'utf8')).requests.some((r) => r.status === 'approved' && /Prateek Sir/.test(r.decidedBy || '')));

  // The portal answers but the mapping stays the same: not told it changed.
  mappingNow = 'shubham_maurya_sales';
  CUSTS[1].agent = 'ronak_sales';
  portal.reviewAgentChange = async (rid, d) => (reviewed.push({ rid, d }), { ok: true });
  mappingNow = 'ronak_sales';
  const p2 = await call({ accountId: 310, agent: 'Shubham Maurya', reason: 'test' });
  const id2 = p2.show.match(/MAP-\d+/)[0];
  const r2 = await call({ decision: 'yes', requestId: id2 }, `ok ${id2}`);
  check('approved but the mapping not changed: told to approve it on the portal', !r2.done && /approve confirm nahi hua/.test(r2.say), r2);

  CUSTS[0].agent = 'shubham_maurya_sales';
  const p3 = await call({ accountId: 309, agent: 'Ronak', reason: 'back' });
  const id3 = p3.show && p3.show.match(/MAP-\d+/);
  const n3 = id3 ? await call({ decision: 'no', requestId: id3[0] }, `NO ${id3[0]}`) : { done: false };
  const before3 = requested.length;
  check('his NO: dropped, nothing requested', n3.done && /chhod diya/.test(n3.say) && requested.length === before3, n3);

  // DIRECT (founder, 30 Nov: "using super admin so no approval needed"): the mapping written on the Super Admin login.
  const writes = [];
  portal.setAgentGroup = async (id, name, phone, o) => { writes.push({ id, name, phone, login: o && o.login }); mappingNow = o.login; return { ok: true }; };
  CUSTS[0].agent = 'ronak_sales';
  mappingNow = 'ronak_sales';
  const nReq = requested.length;
  sent.length = 0;
  const pd = await call({ accountId: 309, agent: 'Shubham Maurya', reason: 'beat change' });
  check('the preview says it is changed directly, no approval request', /seedha badal dega \(koi approval request nahi\)/.test(pd.show), pd.show);
  const idd = pd.show.match(/MAP-\d+/)[0];
  const okd = await call({ decision: 'yes', requestId: idd }, `OK ${idd}`);
  check('his OK: the mapping written directly with the login, no change request', okd.done && writes.length === 1 && writes[0].login === 'shubham_maurya_sales' && requested.length === nReq, { okd, writes, requested: requested.length - nReq });
  check('...he is told it changed; the agents are told', /ab \*Shubham Maurya\* hai — Dealer Portal pe badal gaya/.test(okd.say) && sent.some((x) => x.to === '917355374975'), { say: okd.say, sent });
  check('...kept on the dashboard as set directly', JSON.parse(fs.readFileSync(path.join(D, 'agent-change-requests.json'), 'utf8')).requests.some((r) => r.direct && r.status === 'approved' && r.login === 'shubham_maurya_sales'));
  // The direct write refused: the old way (a request approved at once) is tried.
  portal.setAgentGroup = async () => { const e = new Error('HTTP 403'); e.status = 403; throw e; };
  portal.reviewAgentChange = async () => { mappingNow = 'ronak_sales'; return { ok: true }; };
  CUSTS[0].agent = 'shubham_maurya_sales';
  mappingNow = 'shubham_maurya_sales';
  const pf = await call({ accountId: 309, agent: 'Ronak', reason: 'back again' });
  const idf = pf.show.match(/MAP-\d+/)[0];
  const okf = await call({ decision: 'yes', requestId: idf }, `OK ${idf}`);
  check('direct refused: a change request is raised and approved instead', okf.done && requested.length === nReq + 1, { okf, req: requested.length - nReq });

  // LIVE, MAP-1: "shubham maurya" (no portal login) must never become "shubham singh rajput".
  const realList = require('../src/core/salesAgents').list;
  require('../src/core/salesAgents').list = () => [
    { phone: '917355374975', name: 'Shubham Maurya', username: null, salesTeam: true },
    { phone: '919122781913', name: 'shubham singh rajput', username: 'shubham_sales', salesTeam: true },
    { phone: '919217030415', name: 'Ronak', username: 'ronak_sales', salesTeam: true },
  ];
  const nReq2 = requested.length;
  const m1 = await call({ accountId: 309, agent: 'shubham', reason: 'Staff request' }, 'Customer testing ka agent shubham maurya kardo');
  check('"shubham maurya" with no portal login: said so, no other Shubham picked', !m1.done && !m1.show && /Shubham Maurya ka Dealer Portal login bot ke paas nahi hai/.test(m1.say || '') && /Kisi aur ko nahi/.test(m1.say || ''), m1);
  const m2 = await call({ accountId: 309, agent: 'shubham', reason: 'x' }, 'Customer testing ka agent shubham kardo');
  check('just "shubham": both are shown and he picks', !m2.show && Array.isArray(m2.several) && m2.several.length === 2, m2);
  check('...nothing requested', requested.length === nReq2);
  require('../src/core/salesAgents').list = realList;
  // His "1." to a numbered list the agent just showed him goes to the agent, not to his part answers.
  const ask = require('../src/core/agentMapAsk');
  ask.noteReply('919999492550@cloud', ['Inme se kaun sa hai?', '1. *Pitzo India (Delhi)*', '2. *Pitzo India (Mumbai)*', '3. *Pitzo Ac Purchase*'].join('\n'));
  check('his "1." after a numbered list: to the agent', ask.asked({ chatId: '919999492550@cloud', body: '1.' }) && ask.asked({ chatId: '919999492550@cloud', body: '3' }));
  check('...a number beyond the list, or a swipe onto a question: not', !ask.asked({ chatId: '919999492550@cloud', body: '7' }) && !ask.asked({ chatId: '919999492550@cloud', body: '1', contextId: 'q' }));
  ask.noteReply('919999492550@cloud', 'Ho gaya.');
  check('...no list shown last: a bare "1" stays his part answer', !ask.asked({ chatId: '919999492550@cloud', body: '1' }));

  approver = false;
  const na = await call({ accountId: 309, agent: 'Ronak', reason: 'x y z' });
  check('no Super Admin login: says so', !na.done && /Super Admin login set nahi/.test(na.say), na);

  const gate = require('../src/core/agentMapAsk').asked;
  check('his ask and his OK MAP-… reach the tool; part answers do not', gate({ body: 'Lakshmi ka agent Shubham kar do' }) && gate({ body: 'OK MAP-12' }) && !gate({ body: '16510M65L10 stock nahi hai' }) && !gate({ body: 'agent badal do', contextId: 'q' }));

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(D, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
