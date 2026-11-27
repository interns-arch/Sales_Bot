'use strict';
// Customer enquiries (founder, 27 Nov; live, +91 98400 38386): asking again joins the open enquiry, one "wrote again"
// notice per person, and open no-agent enquiries move to the person set on the dashboard.
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-enq1-' + process.pid);
fs.rmSync(D, { recursive: true, force: true });
fs.mkdirSync(D, { recursive: true });
process.env.DATA_DIR = D;
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) delete process.env[k];
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };
require('../src/core/escalation').ensureWindow = async () => {};
const enq = require('../src/core/enquiries');
const r = require('../src/core/approvalRoutes');
const sent = [];
let n = 0;
const bot = { transport: { sendToChat: async (to, text) => { sent.push({ to, text }); return 'm' + ++n; }, sendChoices: async (to, text) => { sent.push({ to, text }); return 'm' + ++n; } } };
const RONAK = { name: 'Ronak', phone: '919217015770' };
const CUST = '919840038386';
(async () => {
  const a = await enq.create(bot, { phone: CUST, customer: 'ABC Motors', about: 'order', aboutLabel: 'Order help', words: 'cancel order 4316?', agent: null, to: RONAK });
  const b = await enq.create(bot, { phone: CUST, customer: 'ABC Motors', about: 'order', aboutLabel: 'Order help', words: 'nobody called', agent: null, to: RONAK });
  check('asking again joins the open enquiry', b.joined && b.id === a.id, { a, b });
  check('the person gets one short "phir poocha" line', /phir poocha: "nobody called"/.test(sent[sent.length - 1].text), sent[sent.length - 1]);
  const before = sent.length;
  await enq.create(bot, { phone: CUST, customer: 'ABC Motors', about: 'order', words: 'hello??', agent: null, to: RONAK });
  check('a third ask within 10 minutes: no second line', sent.length === before);
  const other = await enq.create(bot, { phone: CUST, customer: 'ABC Motors', about: 'order', words: 'x', agent: null, to: { name: 'Seema', phone: '919217030415' } });
  check('another person: its own enquiry', !other.joined && other.id !== a.id);

  // Two open with Ronak (an old pair made before the rule), then the customer writes: one notice.
  const old = { ...enq._open.get(a.id), id: 'ENQ-9001', sentAt: Date.now() - 3 * 86400000, stage: 'asked' };
  enq._open.set('ENQ-9001', old);
  enq._open.set(a.id, { ...enq._open.get(a.id), sentAt: Date.now() - 2 * 86400000, stage: 'asked' });
  enq._open.set(other.id, { ...enq._open.get(other.id), sentAt: Date.now() - 86400000 });
  const s0 = sent.length;
  await enq.customerWrote(bot, { from: CUST, body: 'Hi' });
  const toRonak = sent.slice(s0).filter((x) => x.to.startsWith(RONAK.phone));
  check('one notice to Ronak naming both', toRonak.length === 1 && /ENQ-9001, ENQ-0001/.test(toRonak[0].text), sent.slice(s0));
  check('one to Seema for hers', sent.slice(s0).filter((x) => x.to.startsWith('919217030415')).length === 1);

  // Move: nothing until saved; then the no-agent ones go to Seema, with one line to her.
  check('nothing saved: nothing moves', (await enq.moveNoAgent(bot)) === 0);
  enq._open.set('ENQ-9002', { id: 'ENQ-9002', phone: '919811100000', customer: 'Mapped Co', about: 'Order help', agentName: 'Ronak', holderName: 'Ronak', holderPhone: RONAK.phone, sentAt: Date.now(), stage: 'asked' });
  const tree = r.all();
  tree.customer_enquiry.subs.no_agent.approvers = { '919217030415': 'Seema Pandey' };
  check('saved', r.save({ categories: tree }).ok);
  const s1 = sent.length;
  const moved = await enq.moveNoAgent(bot);
  check('Ronak\'s two no-agent enquiries moved', moved === 2 && enq._open.get('ENQ-9001').holderName === 'Seema Pandey' && enq._open.get(a.id).holderPhone === '919217030415', moved);
  check('his own mapped customer stays with him', enq._open.get('ENQ-9002').holderPhone === RONAK.phone);
  check('one line to Seema', sent.length - s1 === 1 && /2 khuli customer enquiries ab aapke paas/.test(sent[s1].text), sent.slice(s1));
  check('second run moves nothing', (await enq.moveNoAgent(bot)) === 0);
  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(D, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
