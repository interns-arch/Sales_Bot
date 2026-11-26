'use strict';
// Approval categories on the dashboard (founder, 17 Nov): who approves each category / sub-category, who is only
// told of the decision, new categories and sub-categories.
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-routes-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'CREDIT_EXCEPTION_TO']) process.env[k] = '';
process.env.CREDIT_EXCEPTION_TO = '919999492550:Prateek Sir';
const config = require('../src/config');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
const ARUN = '919773900582', PRATEEK = '919999492550', HIM_OLD = '919599989429', HIM = '919650592002', RONAK = '919217030415', ANIK = '919811111111';
const c = config.creation;
c.approvers = {};
c.accountApprovers = { [ARUN]: 'Arun Sir' };
c.selfAccountApprovers = { [PRATEEK]: 'Prateek Sir' };
c.accountDecisionNotify = { [PRATEEK]: 'Prateek Sir' };
c.discountApprovers = { [ARUN]: 'Arun Sir' };
c.discountSetupNotify = { [PRATEEK]: 'Prateek Sir' };
c.approversForAgent = { [HIM_OLD]: { [PRATEEK]: 'Prateek Sir' } };
config.lossBilling.approvers = { [PRATEEK]: 'Prateek Sir' };
config.salesTeamNumbers.length = 0;
config.salesTeamNumbers.push(HIM, RONAK);
fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
fs.writeFileSync(path.join(process.env.DATA_DIR, 'sales-agents.json'), JSON.stringify({ agents: {
  9599989429: { removed: true, name: 'Himanshu', movedTo: HIM },
  9650592002: { name: 'Himanshu', username: 'himanshu_sales', movedFrom: HIM_OLD },
  9217030415: { name: 'Ronak', username: 'ronak_sales' },
} }));
const sa = require('../src/core/salesAgents');
sa._reset(); sa.load();
const R = require('../src/core/approvalRoutes');
const cc = require('../src/core/customerCreate');
const lb = require('../src/core/lossBilling');
const cx = require('../src/core/creditException');
const keys = (o) => Object.keys(o || {});

// 1. Nothing saved: exactly as the .env lists.
check('built-in categories', JSON.stringify(Object.keys(R.all())) === JSON.stringify(['customer_creation', 'discount', 'universal_discount', 'loss_billing', 'credit_control', 'return_parts', 'customer_enquiry']), Object.keys(R.all()));
check('agent-opened account -> Arun Sir', JSON.stringify(cc.accountApprovers({ byName: 'Ronak', phone: RONAK })) === JSON.stringify([ARUN]));
check("customer's own account -> Prateek Sir", JSON.stringify(cc.accountApprovers({ byName: null, phone: '919811100000' })) === JSON.stringify([PRATEEK]));
check("Himanshu's account (new number) -> Prateek Sir", JSON.stringify(cc.accountApprovers({ byName: 'Himanshu', phone: HIM })) === JSON.stringify([PRATEEK]), cc.accountApprovers({ byName: 'Himanshu', phone: HIM }));
check('account decision told to Prateek Sir', JSON.stringify(keys(cc.accountRoute({ byName: 'Ronak', phone: RONAK }).notify)) === JSON.stringify([PRATEEK]));
check('discount from Ronak -> Arun Sir', JSON.stringify(keys(R.route('discount', { agent: RONAK }).approvers)) === JSON.stringify([ARUN]));
check('discount from Himanshu -> Prateek Sir', JSON.stringify(keys(R.route('discount', { agent: HIM }).approvers)) === JSON.stringify([PRATEEK]));
check('loss -> Prateek Sir', JSON.stringify(keys(lb.approvers({ id: 'ORD-1', chatId: '919811100000@cloud' }))) === JSON.stringify([PRATEEK]));
check('credit -> Prateek Sir', cx.deciders().length === 1 && cx.deciders()[0].phone === PRATEEK);
check('Arun is an account approver', cc.isApprover(ARUN) && cc.isApprover(PRATEEK));

// 2. Saved from the dashboard.
const tree = JSON.parse(JSON.stringify(R.all()));
tree.customer_creation.subs.customer.approvers = { [ANIK]: 'Anik Sir' };
tree.customer_creation.subs.customer.notify = { [ARUN]: 'Arun Sir' };
tree.loss_billing.approvers = {};
tree.loss_billing.subs.agent.approvers = { [ARUN]: 'Arun Sir' };
tree.loss_billing.subs.customer.approvers = { [PRATEEK]: 'Prateek Sir' };
tree.loss_billing.notify = { [ANIK]: 'Anik Sir' };
tree.credit_control.approvers = { [PRATEEK]: 'Prateek Sir', [ARUN]: 'Arun Sir' };
tree.credit_control.notify = { [ANIK]: 'Anik Sir' };
tree.discount.subs.ronak = { name: "Ronak's discounts", agents: ['9217030415'], approvers: [{ phone: '9999492550', name: 'Prateek Sir' }], notify: {} };
tree.warranty = { name: 'Warranty claim', approvers: { [ARUN]: 'Arun Sir' }, notify: {}, subs: { big: { name: 'Above 10k', approvers: { [PRATEEK]: 'Prateek Sir' } } } };
const out = R.save(tree, { by: 'test' });
check('saved', out.ok, out);
check("customer's own account -> Anik Sir now", JSON.stringify(cc.accountApprovers({ byName: null, phone: '919811100000' })) === JSON.stringify([ANIK]));
check("...its decision told to Arun Sir", JSON.stringify(keys(cc.accountRoute({ byName: null }).notify)) === JSON.stringify([ARUN]));
check('agent account still Arun Sir; decision to Prateek Sir (category)', JSON.stringify(cc.accountApprovers({ byName: 'Ronak', phone: RONAK })) === JSON.stringify([ARUN]) && JSON.stringify(keys(cc.accountRoute({ byName: 'Ronak', phone: RONAK }).notify)) === JSON.stringify([PRATEEK]));
check('Anik may now answer an account', cc.isApprover(ANIK));
check("agent's loss order -> Arun Sir", JSON.stringify(keys(lb.approvers({ id: 'ORD-2', chatId: RONAK + '@cloud', punchedBy: RONAK }))) === JSON.stringify([ARUN]));
check("customer's own loss order -> Prateek Sir", JSON.stringify(keys(lb.approvers({ id: 'ORD-3', chatId: '919811100000@cloud' }))) === JSON.stringify([PRATEEK]));
check('loss: Prateek may not decide an agent order', !lb.isApprover(PRATEEK, { id: 'ORD-2', chatId: RONAK + '@cloud', punchedBy: RONAK }) && lb.isApprover(PRATEEK));
check('loss decision told to Anik Sir', JSON.stringify(keys(lb.routeOf({ id: 'ORD-3', chatId: '919811100000@cloud' }).notify)) === JSON.stringify([ANIK]));
check('credit -> two deciders', cx.deciders().length === 2 && cx.isDecider(ARUN));
check("Ronak's discounts -> Prateek Sir (his sub-category)", JSON.stringify(keys(R.route('discount', { agent: RONAK }).approvers)) === JSON.stringify([PRATEEK]));
check('new category kept, not wired', R.all().warranty && R.all().warranty.wired === false && keys(R.route('warranty', { sub: 'big' }).approvers)[0] === PRATEEK);
check('kept in the file', fs.existsSync(path.join(process.env.DATA_DIR, 'approval-routes.json')));
check('names known for team-name hiding', R.nameOf(ANIK) === 'Anik Sir');

// 3. Refused.
const bad = JSON.parse(JSON.stringify(R.all()));
delete bad.credit_control;
check('a built-in category cannot be removed', /cannot be removed/.test(R.save(bad).error || ''));
const bad2 = JSON.parse(JSON.stringify(R.all()));
bad2.credit_control.approvers = {};
check('a built-in category with no approver is refused', /no approver/.test(R.save(bad2).error || ''), R.save(bad2));
const bad3 = JSON.parse(JSON.stringify(R.all()));
bad3.discount.notify = { 12345: 'x' };
check('a wrong number is refused', /not a 10-digit/.test(R.save(bad3).error || ''));

// 4. Reset.
R.reset({ by: 'test' });
check('reset: back to the .env lists', JSON.stringify(cc.accountApprovers({ byName: null })) === JSON.stringify([PRATEEK]) && !R.all().warranty);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
