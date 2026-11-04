#!/usr/bin/env node
'use strict';
// MODULE 4, CUSTOMER MEMORY. No database, WhatsApp, portal or model: an in-memory store and made-up
// numbers. Embeddings are a fake here, and off unless switched on.
//
//   npm run test:memory
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-memory-test');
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
process.env.CONVERSATION_MEMORY = 'shadow';

const config = require('../src/config');
const store = require('../src/store');
const engine = require('../src/core/convo/engine');
const memory = require('../src/core/convo/memory');
const memRepo = require('../src/core/convo/memRepo');
const builder = require('../src/core/convo/contextBuilder');
const gc = require('../src/core/groupCustomer');
const dir = require('../src/core/staffDirectory');
const teamNames = require('../src/core/teamNames');
const salesOrder = require('../src/core/salesOrder');
const customers = require('../src/core/customers');
const behavior = require('../src/core/behavior');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 500) : ''}`);
}

const GROUP = '120363000000000907';
const OTHER_GROUP = '120363000000000908';
const OURS = '120363000000000909';
const NO_ACCOUNT = '120363000000000910';
const CUST = '919000086001';
const AGENT = '919000086003';
const STRANGER = '919000086009';
const ACCOUNT = 9007;
let now = Date.parse('2026-11-04T06:00:00Z');
let seq = 0;
let repo;

const inGroup = (from, body, extra = {}, g = GROUP) => ({ from, chatId: `wag-${g}@whapi`, isGroup: true, whapiGroup: g, profileName: extra.name || 'Ravi', id: extra.id || 'g' + ++seq, contextId: null, body, hasMedia: false, mediaType: 'text', ...extra });
const inChat = (from, body, extra = {}) => ({ from, chatId: from + '@cloud', isGroup: false, profileName: 'P', id: extra.id || 'c' + ++seq, contextId: null, body, hasMedia: false, mediaType: 'text', ...extra });
const fresh = () => {
  engine._reset();
  repo = memRepo.create();
  engine._useRepo(repo);
  engine._useClock(() => now);
};
const say = async (m) => {
  engine.incoming(m);
  await engine.settled();
  now += 60000;
};
const fact = (kind, key, id = ACCOUNT) => [...repo._memory.values()].find((f) => f.customer_id === id && f.kind === kind && f.key === key);

async function main() {
  gc.isStaffNumber = (p) => String(p).slice(-10) === AGENT.slice(-10);
  gc.isAgentNumber = gc.isStaffNumber;
  gc.get = (id) => {
    if (String(id).includes(GROUP) || String(id).includes(OTHER_GROUP)) return { buyerId: ACCOUNT, name: 'Sample Motors', phone: CUST };
    return null;
  };
  gc.isInternal = (id) => String(id).includes(OURS);
  salesOrder.activeCustomer = () => null;
  customers.known = () => null;
  dir.whoIsSync = (p) => ({ roles: String(p).slice(-10) === AGENT.slice(-10) ? ['sales team (takes orders for customers)'] : [], staff: false });
  teamNames.namesOurPerson = () => false;

  console.log('\n[1] remembered, with where it came from');
  {
    fresh();
    await say(inGroup(CUST, 'Honda City headlight chahiye', { id: 'H1' }));
    await say(inGroup(CUST, 'Honda City bumper chahiye', { id: 'H2' }));
    await say(inGroup(CUST, '16510M65L10 5', { id: 'P1' }));
    now += 3 * 24 * 60 * 60000;
    await say(inGroup(CUST, '16510M65L10 ka rate', { id: 'P2' }));
    const v = fact('vehicle', 'city');
    check('a car, counted, with its messages and who said them', v && v.evidence_count === 2 && v.sources.map((s) => s.msgId).join() === 'H1,H2' && v.sources[0].by === 'Ravi' && v.sources[0].at > 0, v);
    const p = fact('part_enquired', '16510M65L10');
    check('a part asked twice, days apart', p && p.evidence_count === 2 && p.last_at > p.first_at, p);
    check('a part named in words', Boolean(fact('part_named', 'head lamp | city')));
    const m = await memory.recall(repo, ACCOUNT, { now });
    check('recall: frequent cars and repeated parts, each with its evidence', m.frequentVehicles.join() === 'city' && m.repeatedParts[0].key === '16510M65L10' && m.repeatedParts[0].evidence === 2, m);
    check('...and what is still open', m.unresolved.enquiries.length >= 2 && m.unresolved.messages.length >= 1, m.unresolved);
    check('...and past discussions, for when they return', m.discussions.length >= 1 && /16510M65L10/.test(JSON.stringify(m.discussions)) && m.daysSinceLastSeen === 0, m.discussions);
    const count = v.evidence_count;
    engine.incoming(inGroup(CUST, 'x', { id: 'H1' }));
    await engine.settled();
    check('the same message again is not counted again', fact('vehicle', 'city').evidence_count === count);
  }

  console.log('\n[2] only a verified customer');
  {
    fresh();
    await say(inGroup(STRANGER, '16510M65L10 5', { id: 'N1' }, NO_ACCOUNT));
    check('a group with no account: nothing remembered', repo._memory.size === 0, [...repo._memory.values()]);
    await say(inChat(STRANGER, 'Honda City bumper 13780M68P00 chahiye', { id: 'N2' }));
    check('a number with no account: nothing remembered', repo._memory.size === 0);
    await say(inGroup(AGENT, '16510M65L10 Honda City', { id: 'N3' }, OURS));
    check('our own groups: nothing remembered', repo._memory.size === 0);
    customers.known = (p) => (String(p).endsWith('6001') ? { found: true, buyerId: ACCOUNT, name: 'Sample Motors' } : null);
    await say(inChat(CUST, '22100M83K40 chahiye', { id: 'K1' }));
    check('a number on an account: on that account', Boolean(fact('part_enquired', '22100M83K40')));
    await say(inGroup(CUST, '22400M83K02 chahiye', { id: 'K2' }, OTHER_GROUP));
    check('another group of the same account: the same memory', Boolean(fact('part_enquired', '22400M83K02')));
    customers.known = () => null;
    const similar = { buyerId: 9999, name: 'Sample Motors' };
    salesOrder.activeCustomer = () => similar;
    await say(inChat(AGENT, '33400M68P21 chahiye', { id: 'K3' }));
    salesOrder.activeCustomer = () => null;
    check('the same name on another account is another customer', Boolean(fact('part_enquired', '33400M68P21', 9999)) && !fact('part_enquired', '33400M68P21', ACCOUNT));
    const m = await memory.recall(repo, ACCOUNT, { now });
    check("recall never holds another account's facts", !JSON.stringify(m).includes('33400M68P21'), m);
    check('no customer: no recall', (await memory.recall(repo, null)) === null);
  }

  console.log('\n[3] what is not a fact');
  {
    fresh();
    await say(inGroup(CUST, '16510M65L10', { id: 'C1', hasMedia: true, mediaType: 'image' }));
    check('words on a photo are not remembered', !fact('part_enquired', '16510M65L10'), [...repo._memory.values()]);
    await say(inGroup(CUST, '46,097 NEFT CMS3072646780381', { id: 'C2' }));
    check('a bank reference is not a part', [...repo._memory.values()].every((f) => !/CMS/.test(f.key)), [...repo._memory.values()]);
    await say(inGroup(CUST, 'OK PAY-0DG8', { id: 'C3' }));
    check('nor a payment number', [...repo._memory.values()].every((f) => !/PAY/.test(f.key)));
    engine.outgoing({ to: `wag-${GROUP}@whapi`, text: '13780M68P00 Honda City', wamid: 'O1' });
    await engine.settled();
    check('what the bot said is not what they asked', !fact('part_enquired', '13780M68P00'));
  }

  console.log('\n[4] corrections');
  {
    fresh();
    await say(inGroup(CUST, 'Honda City bumper chahiye', { id: 'V1' }));
    let out = await memory.correct(repo, { customerId: ACCOUNT, kind: 'vehicle', key: 'city', by: 'Ronak', note: 'it is an Amaze', replacement: 'amaze', at: now });
    check('corrected, by whom, and why', out.corrected && fact('vehicle', 'city').status === 'corrected' && fact('vehicle', 'city').corrected_by === 'Ronak' && fact('vehicle', 'city').correction_note === 'it is an Amaze', fact('vehicle', 'city'));
    check('the new fact is on their word', fact('vehicle', 'amaze').status === 'active' && fact('vehicle', 'amaze').sources[0].by === 'Ronak' && fact('vehicle', 'amaze').sources[0].correction === true, fact('vehicle', 'amaze'));
    let m = await memory.recall(repo, ACCOUNT, { now });
    check('recall leaves the wrong one out, and shows it was corrected', m.vehicles.map((x) => x.key).join() === 'amaze' && m.corrected[0].key === 'city', m.vehicles);
    await say(inGroup(CUST, 'Honda City bumper chahiye', { id: 'V2' }));
    m = await memory.recall(repo, ACCOUNT, { now });
    check('a new mention does not bring it back', fact('vehicle', 'city').status === 'corrected' && m.vehicles.every((x) => x.key !== 'city'), fact('vehicle', 'city'));
    check('it must say who', (await memory.correct(repo, { customerId: ACCOUNT, kind: 'vehicle', key: 'amaze' })).corrected === false);
    check('and name a fact there', (await memory.correct(repo, { customerId: ACCOUNT, kind: 'vehicle', key: 'nope', by: 'x' })).corrected === false);
    check("and it cannot touch another customer's", (await memory.correct(repo, { customerId: 1, kind: 'vehicle', key: 'amaze', by: 'x' })).corrected === false && fact('vehicle', 'amaze').status === 'active');
  }

  console.log('\n[5] what they bought, and how they write');
  {
    fresh();
    store.orders().push({ id: 'ORD-M1', status: 'confirmed', soNumber: '3320', createdAt: '2026-11-01T06:00:00Z', portalCustomer: { buyerId: ACCOUNT }, lines: [{ partNo: 'BOUGHT1', qty: 2 }] });
    store.orders().push({ id: 'ORD-M2', status: 'confirmed', soNumber: '3321', createdAt: '2026-11-02T06:00:00Z', portalCustomer: { buyerId: ACCOUNT }, lines: [{ partNo: 'BOUGHT1', qty: 1 }, { partNo: 'BOUGHT2', qty: 1 }] });
    store.orders().push({ id: 'ORD-M3', status: 'cancelled', soNumber: '3322', portalCustomer: { buyerId: ACCOUNT }, lines: [{ partNo: 'CANCELLED', qty: 1 }] });
    store.orders().push({ id: 'ORD-M4', status: 'draft', portalCustomer: { buyerId: ACCOUNT }, lines: [{ partNo: 'INCART', qty: 1 }] });
    store.orders().push({ id: 'ORD-M5', status: 'confirmed', soNumber: '3323', portalCustomer: { buyerId: 7 }, lines: [{ partNo: 'THEIRS', qty: 1 }] });
    const was = behavior.profile.cached;
    behavior.profile.cached = () => ({ traits: [{ key: 'language', text: 'Writes in Hindi / Hinglish (8 of 10 messages)', evidence: 10 }] });
    const m = await memory.recall(repo, ACCOUNT, { now });
    behavior.profile.cached = was;
    const parts = m.bought.parts.map((p) => p.partNo);
    check('placed orders only: not a cart, a cancelled order or another account', parts.join() === 'BOUGHT1,BOUGHT2' && m.bought.parts[0].orders === 2 && m.bought.parts[0].orderNo === '3321', m.bought);
    check('...marked as the bot\'s record', /not checked against the portal/.test(m.bought.source));
    check('preferences come with their evidence', m.preferences[0].evidence === 10 && /Hinglish/.test(m.preferences[0].text), m.preferences);
    store.load().orders = store.orders().filter((o) => !String(o.id).startsWith('ORD-M'));
  }

  console.log('\n[6] search by meaning: off, and only within the customer');
  {
    fresh();
    await say(inGroup(CUST, 'Honda City headlight chahiye', { id: 'H1' }));
    const key = 'g:' + GROUP;
    const t = (await repo.recentThreads(key, 1))[0];
    t.last_at = now - 2 * 60 * 60000;
    await repo.saveThread(t);
    let calls = 0;
    const fake = { embed: async (x) => (calls++, x ? [1, 0] : null), toSqlVector: (v) => JSON.stringify(v) };
    check('off: nothing indexed, no credit spent', (await memory.indexDiscussions(repo, { embed: fake, now })) === 0 && calls === 0);
    check('off: nothing searched', (await memory.searchDiscussions(repo, ACCOUNT, 'headlight', { embed: fake })).length === 0 && calls === 0);
    config.conversationEngine.memoryEmbed = true;
    check('on: an idle conversation is indexed', (await memory.indexDiscussions(repo, { embed: fake, now })) === 1 && calls === 1, calls);
    check('...once', (await memory.indexDiscussions(repo, { embed: fake, now })) === 0);
    const hit = await memory.searchDiscussions(repo, ACCOUNT, 'headlamp ka kya hua', { embed: fake });
    check('found by meaning', hit.length === 1 && /headlight/.test(hit[0].summary), hit);
    check("another customer's search finds nothing of theirs", (await memory.searchDiscussions(repo, 1, 'headlamp', { embed: fake })).length === 0);
    const none = await memory.searchDiscussions(repo, ACCOUNT, 'x', { embed: { embed: async () => null, toSqlVector: (v) => v } });
    check('no vector: nothing found, no rough match', none.length === 0);
    const far = await memory.searchDiscussions(repo, ACCOUNT, 'x', { embed: { embed: async () => [0, 1], toSqlVector: (v) => JSON.stringify(v) } });
    check('too far in meaning: not returned', far.length === 0, far);
    config.conversationEngine.memoryEmbed = false;
  }

  console.log('\n[7] in the context, and out of the way');
  {
    fresh();
    await say(inGroup(CUST, '16510M65L10 5', { id: 'M1' }));
    const c = await builder.build(repo, { chatKey: 'g:' + GROUP, msgKey: `g:${GROUP}|M1` });
    check('the customer context carries the memory', c.customer.memory && c.customer.memory.partsAsked[0].key === '16510M65L10', c.customer);
    check('a prompt names what they asked before', /Asked before: 16510M65L10/.test(builder.asPrompt(c)), builder.asPrompt(c));
    check('nothing about cost in it', !/cost|margin|purchase|loss/i.test(JSON.stringify(c.customer.memory)));
    config.conversationEngine.memory = 'off';
    await say(inGroup(CUST, '13780M68P00 5', { id: 'M2' }));
    check('off: tasks go on, nothing remembered', !fact('part_enquired', '13780M68P00') && [...repo._tasks.values()].some((t) => t.parts.includes('13780M68P00')));
    const c2 = await builder.build(repo, { chatKey: 'g:' + GROUP, msgKey: `g:${GROUP}|M2` });
    check('...and none in the context', c2.customer.memory === undefined, c2.customer.memory);
    config.conversationEngine.memory = 'shadow';
    const broken = memRepo.create();
    broken.rememberFact = async () => {
      throw new Error('gone');
    };
    engine._useRepo(broken);
    engine.incoming(inGroup(CUST, '22100M83K40 5', { id: 'M3' }));
    await engine.settled();
    check('a failure there keeps the message, its judgement and its task', broken._messages.size === 1 && broken._insights.size === 1 && broken._tasks.size === 1);
    const src = fs.readFileSync(path.join(__dirname, '../src/core/convo/memory.js'), 'utf8');
    check('it has no way to send, order or call a model', !/transport\.|\.send[A-Z(]|sendToChat|orders\.confirm|addLines|findDraft\(|ai\._model/.test(src));
  }

  console.log(`\n${failures ? '❌ ' + failures + ' FAILED' : '✅ all passed'} (${passes} passed)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
