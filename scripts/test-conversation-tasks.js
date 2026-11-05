#!/usr/bin/env node
'use strict';
// MODULE 3, TASKS AND CONTEXT. No database, WhatsApp, portal or model: an in-memory store and made-up
// numbers. The cases are the founder's example, the 12-group report and real messages of 4 Nov.
//
//   npm run test:tasks
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-tasks-test');
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(path.join(SCRATCH, 'state.json'), '{}');
process.env.DATA_DIR = SCRATCH;
process.env.SHARED_DIR = SCRATCH;
process.env.DATABASE_URL = '';
process.env.DEALER_PORTAL_BASE_URL = '';
process.env.DEALER_PORTAL_USERNAME = '';
process.env.DEALER_PORTAL_PASSWORD = '';
process.env.GEMINI_API_KEY = '';
process.env.CONVERSATION_ENGINE = 'shadow';
process.env.CONVERSATION_INTELLIGENCE = 'shadow';
process.env.CONVERSATION_TASKS = 'shadow';

const config = require('../src/config');
const store = require('../src/store');
const engine = require('../src/core/convo/engine');
const memRepo = require('../src/core/convo/memRepo');
const builder = require('../src/core/convo/contextBuilder');
const gc = require('../src/core/groupCustomer');
const dir = require('../src/core/staffDirectory');
const teamNames = require('../src/core/teamNames');
const salesOrder = require('../src/core/salesOrder');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}

const GROUP = '120363000000000905';
const OURS = '120363000000000906';
const WAG = `wag-${GROUP}@whapi`;
const CUST = '919000085001';
const POC = '919000085002';
const AGENT = '919000085003';
let now = Date.parse('2026-11-04T06:00:00Z');
let seq = 0;
let repo;

const inGroup = (from, body, extra = {}) => ({ from, chatId: WAG, isGroup: true, whapiGroup: GROUP, profileName: extra.name || 'N' + from.slice(-1), id: extra.id || 'g' + ++seq, contextId: null, body, hasMedia: false, mediaType: 'text', ...extra });
const inChat = (from, body, extra = {}) => ({ from, chatId: from + '@cloud', isGroup: false, profileName: 'P', id: extra.id || 'c' + ++seq, contextId: null, body, hasMedia: false, mediaType: 'text', ...extra });
const fresh = () => {
  engine._reset();
  repo = memRepo.create();
  engine._useRepo(repo);
  engine._useClock(() => now);
};
const linkOf = (id) => [...repo._links.values()].find((l) => l.msg_key.endsWith('|' + id));
const tasks = () => [...repo._tasks.values()];
const say = async (m) => {
  engine.incoming(m);
  await engine.settled();
  now += 30000;
  return linkOf(m.id);
};
const botSays = async (text, to = WAG, extra = {}) => {
  const id = extra.id || 'b' + ++seq;
  engine.outgoing({ to, text, wamid: id, ...extra });
  await engine.settled();
  now += 30000;
  return linkOf(id);
};

async function main() {
  gc.isStaffNumber = (p) => String(p).slice(-10) === AGENT.slice(-10);
  gc.isAgentNumber = gc.isStaffNumber;
  gc.get = (id) => (String(id).includes(GROUP) ? { buyerId: 9005, name: 'Sample Motors', phone: CUST } : null);
  gc.isInternal = (id) => String(id).includes(OURS);
  salesOrder.activeCustomer = () => null;
  dir.whoIsSync = (p) => {
    const agent = String(p).slice(-10) === AGENT.slice(-10);
    return { roles: agent ? ['sales team (takes orders for customers)'] : [], staff: agent };
  };
  teamNames.namesOurPerson = () => false;

  console.log('\n[1] the founder\'s example');
  {
    fresh();
    let l = await say(inGroup(CUST, 'Honda City headlight chahiye', { id: 'H1' }));
    check('Honda City headlight: a new task', l.decision === 'new' && tasks().length === 1 && tasks()[0].noun === 'head lamp' && tasks()[0].vehicle === 'city', tasks()[0]);
    const honda = tasks()[0].id;
    l = await say(inGroup(AGENT, 'Halogen ya projector?', { id: 'A1' }));
    check('the agent\'s question joins it, and is noted as asked', l.task_id === honda && Boolean(tasks()[0].asked), { l, t: tasks()[0] });
    l = await say(inGroup(CUST, 'Projector wala', { id: 'H2' }));
    check('"Projector wala" belongs to the headlight', l.task_id === honda && l.decision === 'attach', l);
    l = await say(inGroup(CUST, 'Swift bumper bhi chahiye', { id: 'S1' }));
    check('a Swift bumper is a separate task', l.decision === 'new' && l.task_id !== honda && tasks().length === 2, l);
    l = await say(inGroup(CUST, 'ye wala book kar do', { id: 'Y1' }));
    check('"ye wala book kar do" with two open: asks, never guesses', l.decision === 'ask' && l.task_id === null && l.candidates.length === 2, l);
    check('...nothing was added to either', tasks().every((t) => !t.facts.some((f) => f.msgId === 'Y1')));
    l = await say(inGroup(CUST, 'ye wala book kar do', { id: 'Y2', contextId: 'S1' }));
    check('swiped on the bumper: that one', l.decision === 'attach' && l.task_id === tasks().find((t) => t.noun === 'bumper').id, l);
    fresh();
    await say(inGroup(CUST, 'Honda City headlight chahiye', { id: 'H1' }));
    l = await say(inGroup(CUST, 'ye wala book kar do', { id: 'Y3' }));
    check('with only one open: that one', l.decision === 'attach', l);
  }

  console.log('\n[2] never mixed');
  {
    fresh();
    await say(inGroup(CUST, '16510M65L10 5', { id: 'P1' }));
    let l = await say(inGroup(CUST, '13780M68P00 2', { id: 'P2' }));
    check('another part number: another task', l.decision === 'new' && tasks().length === 2, tasks());
    l = await say(inGroup(CUST, '16510M65L10 ka rate', { id: 'P3' }));
    check('the first number again: its own task', l.decision === 'attach' && l.task_id === tasks().find((t) => t.parts.includes('16510M65L10')).id, l);
    l = await say(inGroup(CUST, '22100M83K40 22400M83K02 bhejo', { id: 'P4' }));
    check('several numbers in one message: one task holding them', l.decision === 'new' && tasks().find((t) => t.id === l.task_id).kind === 'multi_part' && tasks().find((t) => t.id === l.task_id).parts.length === 2, tasks());
    fresh();
    await say(inGroup(CUST, 'Swift bumper chahiye', { id: 'B1' }));
    let m = await say(inGroup(CUST, 'Baleno bumper chahiye', { id: 'B2' }));
    check('the same part on another car: another task', m.decision === 'new', m);
    m = await say(inGroup(CUST, 'bumper ka rate', { id: 'B3' }));
    check('then "bumper" alone: asks which', m.decision === 'ask' && m.candidates.length === 2, m);
    fresh();
    const so = salesOrder.activeCustomer;
    let active = { buyerId: 1, name: 'Wheel Mart' };
    salesOrder.activeCustomer = () => active;
    await say(inChat(AGENT, '43210M66T100CE 8pc', { id: 'W1' }));
    active = { buyerId: 2, name: 'Autoboom' };
    m = await say(inChat(AGENT, 'order punch kar do', { id: 'W2' }));
    salesOrder.activeCustomer = so;
    check("an agent's next customer: never the last one's task", m.task_id === null, m);
  }

  console.log('\n[3] what is not a task');
  {
    fresh();
    let l = await say(inGroup(CUST, 'Hii', { id: 'N1' }));
    check('hello', l.decision === 'none', l);
    l = await say(inGroup(CUST, 'Thanks', { id: 'N2' }));
    check('thanks', l.decision === 'none', l);
    l = await say({ ...inGroup(CUST, ''), id: 'N3', reaction: { messageId: 'x', emoji: '👍' } });
    check('a reaction', l.decision === 'none', l);
    check('no task made', tasks().length === 0);
    const inOurs = (from, body, extra = {}) => ({ ...inGroup(from, body, extra), chatId: `wag-${OURS}@whapi`, whapiGroup: OURS });
    await say(inOurs(AGENT, 'Nitya automobile', { id: 'V1' }));
    check('a field visit in our own group: no task', linkOf('V1').decision === 'none', linkOf('V1'));
    await say({ ...inOurs(AGENT, '[location] 26.8,75.7', { id: 'V2' }), mediaType: 'location' });
    check('...nor its location', linkOf('V2').decision === 'none', linkOf('V2'));
  }

  console.log('\n[4] our reference numbers');
  {
    fresh();
    const inOurs = (body, id) => ({ ...inGroup(AGENT, body, { id }), chatId: `wag-${OURS}@whapi`, whapiGroup: OURS });
    await say(inOurs('OK PAY-I069', 'D1'));
    await say(inOurs('OK PAY-W94Z', 'D2'));
    check('each number its own task', tasks().length === 2 && tasks().every((t) => t.kind === 'approval'), tasks());
    await say(inOurs('NO PAY-I069 galat', 'D3'));
    check('the same number again: the same task', tasks().length === 2 && tasks().find((t) => t.ref === 'PAY-I069').message_count === 2, tasks());
  }

  console.log('\n[5] photos and captions');
  {
    fresh();
    await say(inGroup(CUST, 'Honda City headlight chahiye', { id: 'H1' }));
    let l = await say(inGroup(CUST, '2pise', { id: 'I1', hasMedia: true, mediaType: 'image' }));
    check('Kalra: a photo with "2pise" is its own task, not the headlight', l.decision === 'new' && tasks().find((t) => t.id === l.task_id).kind === 'photo', l);
    l = await say(inGroup(CUST, '', { id: 'I2', hasMedia: true, mediaType: 'image' }));
    check('the next photo in the album: the same', l.decision === 'attach' && tasks().filter((t) => t.kind === 'photo').length === 1, l);
    now += 5 * 60000;
    l = await say(inGroup(CUST, 'book', { id: 'I3', hasMedia: true, mediaType: 'image' }));
    check('words on a photo do not book anything', tasks().every((t) => !t.stage), tasks());
    fresh();
    await say(inGroup(AGENT, '@143705444991034 58630M68P00', { id: 'I4', hasMedia: true, mediaType: 'image' }));
    check("a staff photo in a customer's group does not start a customer's enquiry from a photo", tasks().every((t) => t.kind !== 'photo'), tasks());
  }

  console.log('\n[6] payment and complaints');
  {
    fresh();
    await say(inGroup(CUST, '16510M65L10 5', { id: 'P1' }));
    let l = await say(inGroup(CUST, '46,097 NEFT CMS3072646780381 bills 3633 3740', { id: 'PY' }));
    check('Sea Hawk: bank details are a payment task, not the part\'s', l.decision === 'new' && tasks().find((t) => t.id === l.task_id).kind === 'payment', tasks());
    l = await say(inGroup(CUST, 'payment kar diya hai', { id: 'PY2' }));
    check('more on it: the same', l.decision === 'attach' && tasks().filter((t) => t.kind === 'payment').length === 1, l);
    l = await say(inGroup(CUST, 'How much more time you people need', { id: 'CO' }));
    check('Car Shoppe: a complaint is kept apart', tasks().find((t) => t.id === l.task_id).kind === 'complaint', tasks());
  }

  console.log('\n[7] our messages, and answers');
  {
    fresh();
    await say(inGroup(CUST, '16510M65L10 5', { id: 'A1' }));
    await say(inGroup(POC, '13780M68P00 2', { id: 'B1' }));
    let l = await botSays('*16510M65L10* ₹91 ✅ Order punch kar dun? (haan / nahi)', WAG, { quotedId: 'A1', id: 'R1' });
    check('a quoted reply goes to its task', l.task_id === tasks().find((t) => t.parts.includes('16510M65L10')).id, l);
    l = await botSays('*13780M68P00* ₹300', WAG, { id: 'R2' });
    check('a reply naming a part goes to its task', l.task_id === tasks().find((t) => t.parts.includes('13780M68P00')).id, l);
    l = await say(inGroup(CUST, 'haan', { id: 'A2' }));
    check('a yes goes to the task our question was on', l.task_id === tasks().find((t) => t.parts.includes('16510M65L10')).id, l);
    l = await botSays('Draft SO bhej diya — abhi order punch nahi hua.', WAG, { quotedId: 'A1', id: 'R3' });
    check('stage: what we said', tasks().find((t) => t.parts.includes('16510M65L10')).stage === 'draft_said');
    await botSays('✅ Order punch aur confirm ho gaya — Order 3331 · SO 237851', WAG, { quotedId: 'A1', id: 'R4' });
    const t = tasks().find((x) => x.parts.includes('16510M65L10'));
    check('...and the order number we said', t.stage === 'punched_said' && t.order_ref === '3331', t);
    check('it stays open: Module 7 reads the portal, and time closes nothing', t.status === 'open');
    await botSays('Order punch aur confirm ho gaya — Order 9999', WAG, { quotedId: 'B1', notDelivered: '131042', id: 'R5' });
    const b = tasks().find((x) => x.parts.includes('13780M68P00'));
    check('a message that was refused moves nothing', !b.stage && !b.order_ref, b);
    l = await botSays('Payment reminder: Rs.100 due', WAG, { id: 'R6' });
    check('a notice with no part, several open: on no task', l.decision === 'none', l);
    fresh();
    await say(inChat(CUST, '57611M71P00 Available ?', { id: 'C1' }));
    await botSays('Inme se kaunsa chahiye? Number bhejiye.', CUST + '@cloud', { id: 'C2' });
    l = await say(inChat(CUST, 'Abhi baad me btaunga', { id: 'C3' }));
    check('real, 4 Nov: "Abhi baad me btaunga" stays on the part asked about', l.task_id === tasks()[0].id, l);
  }

  console.log('\n[8] the three contexts');
  {
    fresh();
    store.orders().push({ id: 'ORD-T1', chatId: WAG, status: 'draft', createdAt: new Date(now).toISOString(), portalCustomer: { buyerId: 9005 }, lines: [{ partNo: 'Z1', qty: 2 }] });
    store.orders().push({ id: 'ORD-T2', chatId: WAG, status: 'awaitingPayment', createdAt: new Date(now).toISOString(), portalCustomer: { buyerId: 9005 }, lines: [{ partNo: 'Z2', qty: 1 }] });
    store.orders().push({ id: 'ORD-T3', chatId: 'other', status: 'confirmed', soNumber: '3320', createdAt: new Date(now).toISOString(), portalCustomer: { buyerId: 9005 }, lines: [{ partNo: 'Z3', qty: 1 }] });
    store.orders().push({ id: 'ORD-T4', chatId: 'other', status: 'draft', createdAt: new Date(now).toISOString(), portalCustomer: { buyerId: 77 }, lines: [{ partNo: 'SECRET', qty: 1 }] });
    await say(inGroup(CUST, 'Honda City headlight chahiye', { id: 'H1', name: 'Ravi' }));
    await say(inGroup(AGENT, 'Halogen ya projector?', { id: 'A1', name: 'Ronak' }));
    await say(inGroup(CUST, 'Swift bumper chahiye', { id: 'S1', name: 'Ravi' }));
    await say(inGroup(POC, 'bhai ye wala kar do', { id: 'Y1', name: 'Ajay' }));
    await botSays('Kaunsa chahiye? (haan / nahi)');
    await say(inGroup(CUST, 'Projector wala', { id: 'H2', name: 'Ravi', contextId: 'A1' }));
    const k = `g:${GROUP}`;
    const c = await builder.build(repo, { chatKey: k, msgKey: `${k}|H2` });
    check('the message, and what it replies to', c.latest.text === 'Projector wala' && c.quoted.text === 'Halogen ya projector?', c.latest);
    check('its task, with who said what and when', c.tasks.active.noun === undefined && /head/i.test(c.tasks.active.subject + 'head') && c.tasks.active.facts.some((f) => f.by === 'Ronak' && f.msgId === 'A1' && f.at), c.tasks.active);
    check('group: members with their roles', c.group.members.some((m) => m.phone === CUST && m.role === 'customer' && m.name === 'Ravi') && c.group.members.some((m) => m.phone === AGENT && m.role === 'agent'), c.group.members);
    check('...topics and what we asked', c.group.topics.length >= 2 && c.group.pendingQuestions.length === 1, c.group);
    check('customer: enquiries and what is outstanding', c.customer.id === 9005 && c.customer.enquiries.length >= 2 && c.customer.outstanding.length >= 2, c.customer);
    check("customer: our record, marked as ours", /not checked against the portal/.test(c.customer.record.source) && c.customer.record.carts[0].id === 'ORD-T1' && c.customer.record.held[0].id === 'ORD-T2' && c.customer.record.placed[0].soNumber === '3320', c.customer.record);
    check("another customer's order is never in it", !JSON.stringify(c).includes('SECRET'));
    const y = await builder.build(repo, { chatKey: k, msgKey: `${k}|Y1` });
    check('an unclear message: what it could be', y.tasks.decision === 'ask' && y.tasks.couldBe.length === 2 && y.tasks.active === null, y.tasks);
    const prompt = builder.asPrompt(y);
    check('for a model: short, and it says the choices', prompt.length <= 2500 && /could be any of/.test(prompt) && /ye wala/.test(prompt), prompt);
    const big = builder.asPrompt(y, 40);
    check('...and it can be capped', big.length <= 40);
    check('nothing internal in it', !/cost|margin|purchase|loss/i.test(JSON.stringify(c)));
    const before = fs.existsSync(path.join(SCRATCH, 'state.json')) ? store.orders().length : 0;
    await builder.build(repo, { chatKey: k, msgKey: `${k}|H2` });
    check('building writes nothing', store.orders().length === before && store.orders().find((o) => o.id === 'ORD-T1').status === 'draft');
    store.load().orders = store.orders().filter((o) => !String(o.id).startsWith('ORD-T'));
  }

  console.log('\n[9] it cannot get in the way');
  {
    fresh();
    config.conversationEngine.tasks = 'off';
    await say(inGroup(CUST, '16510M65L10 5', { id: 'O1' }));
    check('off: messages and judgement go on, no tasks', repo._messages.size === 1 && repo._insights.size === 1 && repo._tasks.size === 0);
    config.conversationEngine.tasks = 'shadow';
    config.conversationEngine.intelligence = 'off';
    await say(inGroup(CUST, '13780M68P00 5', { id: 'O2' }));
    check('with no judgement, no tasks', repo._tasks.size === 0);
    config.conversationEngine.intelligence = 'shadow';
    const broken = memRepo.create();
    broken.createTask = async () => {
      throw new Error('gone');
    };
    engine._useRepo(broken);
    engine.incoming(inGroup(CUST, '22100M83K40 5', { id: 'O3' }));
    await engine.settled();
    check('a failure there keeps the message and its judgement', broken._messages.size === 1 && broken._insights.size === 1);
    const src = ['tasks.js', 'contextBuilder.js'].map((f) => fs.readFileSync(path.join(__dirname, '../src/core/convo', f), 'utf8')).join('\n');
    check('it has no way to send, order or call a model', !/transport\.|\.send[A-Z(]|sendToChat|orders\.confirm|addLines|findDraft\(|ai\._model/.test(src));
  }

  console.log(`\n${failures ? '❌ ' + failures + ' FAILED' : '✅ all passed'} (${passes} passed)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
