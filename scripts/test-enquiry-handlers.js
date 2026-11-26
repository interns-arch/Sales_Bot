'use strict';
// Customer enquiry in Approval categories (founder, 26 Nov): who gets an enquiry of a customer with no agent, a part
// question, a voice note — set on the dashboard; the .env people until saved.
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-enqh-' + process.pid);
fs.rmSync(D, { recursive: true, force: true });
fs.mkdirSync(D, { recursive: true });
process.env.DATA_DIR = D;
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'FALLBACK_AGENT_PHONE']) delete process.env[k];
process.env.ESCALATION_NUMBER = '919999492550';
delete process.env.VOICE_ESCALATION_NUMBER;
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };
const config = require('../src/config');
require('../src/core/escalation');
const r = require('../src/core/approvalRoutes');
const ca = require('../src/core/customerAgent');

const c = r.all().customer_enquiry;
check('built in, one-person lists', c && c.builtIn && c.handlerOnly && Object.keys(c.subs).join(',') === 'no_agent,parts,voice', c);
check('until saved: parts and voice are the .env helper', Object.keys(c.subs.parts.approvers)[0] === '919999492550' && Object.keys(c.subs.voice.approvers)[0] === '919999492550');
check('until saved: no handler, the bot keeps its own', r.enquiryHandler('parts') === null && r.enquiryHandler('no_agent') === null);
const before = ca.fallback();
check('until saved: no-agent enquiries go to the old fallback', /^91\d{10}$/.test(before.phone), before);

const tree = r.all();
tree.customer_enquiry.subs.no_agent.approvers = { '919811100001': 'Seema' };
tree.customer_enquiry.subs.parts.approvers = { '919811100002': 'Parts Head' };
tree.customer_enquiry.subs.voice.approvers = {};
let s = r.save({ categories: tree });
check('saved', s.ok, s);
check('no agent mapped -> the dashboard person', ca.fallback().phone === '919811100001' && ca.fallback().name === 'Seema', ca.fallback());
check('part questions -> config.escalationNumber is the dashboard person', config.escalationNumber === '919811100002', config.escalationNumber);
check('voice sub empty -> the category\'s person', config.voiceEscalationNumber === '919999492550', config.voiceEscalationNumber);
check('the no-agent person is not named as management', !Object.keys(r.people()).includes('919811100001'));

const two = r.all();
two.customer_enquiry.subs.parts.approvers = { '919811100002': 'A', '919811100003': 'B' };
s = r.save({ categories: two });
check('two people refused', s.error && /one person only/.test(s.error), s);
check('nothing changed by the refusal', config.escalationNumber === '919811100002');

const none = r.all();
none.customer_enquiry.approvers = {};
none.customer_enquiry.subs.voice.approvers = {};
s = r.save({ categories: none });
check('a sub with nobody and no category person refused', s.error && /no approver/.test(s.error), s);

r.reset();
check('reset: back to the .env helper', config.escalationNumber === '919999492550' && r.enquiryHandler('parts') === null);
check('reset: fallback back', ca.fallback().phone === before.phone);

console.log(`\n${pass} passed, ${fail} failed`);
fs.rmSync(D, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
