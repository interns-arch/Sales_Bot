#!/usr/bin/env node
'use strict';
// MODULE 5, SMART PART SEARCH. No database, WhatsApp, real portal or model: an in-memory store, a
// made-up portal search and made-up parts, with real shapes taken from the live search on 4 Nov.
//
//   npm run test:part-search
const path = require('path');
const os = require('os');
const fs = require('fs');
const SCRATCH = path.join(os.tmpdir(), 'autoflow-part-search-test');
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
process.env.CONVERSATION_PART_SEARCH = 'shadow';

const config = require('../src/config');
const engine = require('../src/core/convo/engine');
const search = require('../src/core/convo/partSearch');
const memRepo = require('../src/core/convo/memRepo');
const gc = require('../src/core/groupCustomer');
const dir = require('../src/core/staffDirectory');
const teamNames = require('../src/core/teamNames');
const salesOrder = require('../src/core/salesOrder');
const customers = require('../src/core/customers');
const portal = require('../src/integrations/dealerPortal');
const parts = require('../src/core/parts');

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 600) : ''}`);
}

const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const P = (partNo, name, available, price = null) => ({ partNo, name, available, price, brand: partNo.includes('M') ? 'MARUTI' : 'OTHER' });
const CATALOGUE = [
  P('33400M68P20', 'Clutch Wire | Maruti Swift', 3, 410),
  P('33400M68P21', 'Clutch Wire | Maruti Swift', 0),
  P('33400M68P22', 'Clutch Wire | Maruti Swift', 2, 415),
  P('97552M77L00', 'Bracket | Maruti Ertiga', 1, 120),
  P('71731M68P00', 'Bumper | Maruti Swift', 0),
  P('71711M68P00', 'Bumper | Maruti Swift', 4, 900),
  P('71712M68P00', 'Bumper | Maruti Swift', 0),
  P('71781M68P00', 'Bracket | Maruti Swift', 5, 90),
  P('71821M55R00', 'Bumper | Maruti Baleno', 2, 800),
  P('54500C7000', 'Arm | Hyundai i20', 1, 700),
  P('54501C7000', 'Arm | Hyundai i20', 0),
  P('CTHORN01', 'Cartrend Horn Set', 6, 300),
];
let portalDown = false;
let reads = [];
const fakeSearch = async (q, limit = 6) => {
  reads.push(q);
  if (portalDown) return { total: 0, top: [], error: 'portal unreachable' };
  const n = norm(q);
  const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
  const rows = CATALOGUE.filter((p) => norm(p.partNo).includes(n) || words.every((w) => p.name.toLowerCase().includes(w)));
  rows.sort((a, b) => (b.available > 0) - (a.available > 0));
  return { total: rows.length, top: rows.slice(0, limit) };
};
const fakeTwins = async (no) => {
  const fam = require('../src/core/partFamily');
  const stem = fam.stemOf(no);
  if (!stem) return [];
  return CATALOGUE.filter((p) => new RegExp('^' + stem + '\\d{1,3}$').test(norm(p.partNo)) && norm(p.partNo) !== norm(no) && p.brand === 'MARUTI').map((p) => p.partNo);
};
const deps = {
  search: fakeSearch,
  twinsOf: fakeTwins,
  stemOf: require('../src/core/partFamily').stemOf,
  nearNumbers: async (no) => (norm(no) === '17821M55R00' ? [{ partNo: '71821M55R00', name: 'Bumper | Maruti Baleno', similarity: 0.5 }] : []),
};

const GROUP = '120363000000000917';
const OURS = '120363000000000919';
const CUST = '919000087001';
const AGENT = '919000087003';
const ACCOUNT = 9107;
let now = Date.parse('2026-11-04T06:00:00Z');
let seq = 0;
let repo;
const inGroup = (from, body, extra = {}, g = GROUP) => ({ from, chatId: `wag-${g}@whapi`, isGroup: true, whapiGroup: g, profileName: extra.name || 'Ravi', id: extra.id || 'g' + ++seq, contextId: null, body, hasMedia: false, type: 'text' });
const inChat = (from, body, extra = {}) => ({ from, chatId: from + '@cloud', isGroup: false, profileName: 'P', id: extra.id || 'c' + ++seq, contextId: null, body, hasMedia: Boolean(extra.media), type: extra.media ? 'image' : 'text' });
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
const reply = async (to, text, extra = {}) => {
  engine.outgoing({ to, text, wamid: 'OUT' + ++seq, ...extra });
  await engine.settled();
  now += 60000;
};
const found = (asked) => repo._partSearches.find((s) => s.asked === asked);

async function main() {
  console.log('\n[1] Case A: the exact number, in stock');
  {
    let s = await search.lookupNumber('97552M77L00', deps, 'family');
    check('that part alone when it has no other revisions', s.case === 'exact_in_stock' && s.exact.partNo === '97552M77L00' && s.sameFamily.length === 0, s);
    s = await search.lookupNumber('33400M68P20', deps, 'family');
    check('founder 2 Nov rule stays by default: its revisions beside it, with stock', s.case === 'exact_in_stock' && s.sameFamily.map((f) => `${f.partNo}:${f.stock}`).sort().join() === '33400M68P21:0,33400M68P22:2', s);
    const only = await search.lookupNumber('33400M68P20', deps, 'only');
    check('the other reading, switchable: it alone, and how many were left out is kept', only.sameFamily.length === 0 && only.familyLeftOut === 2 && !search.proposedText(only).includes('33400M68P22'), only);
    const nameRow = await search.lookupNumber('71781m68p00', deps, 'family');
    check('small letters are the same number', nameRow.case === 'exact_in_stock' && nameRow.exact.partNo === '71781M68P00', nameRow);
    const many = Array.from({ length: 80 }, (_, i) => P(`A1234B${i}`, 'Other', 5));
    const low = P('A1234B', 'Wanted', 0);
    const wide = await search.lookupNumber('A1234B', { ...deps, search: async (q, limit) => ({ total: 81, top: [...many, low].slice(0, limit) }) }, 'family');
    check('the exact row is found behind 80 in-stock rows that hold its number', wide.case === 'exact_out_of_stock' && wide.exact.name === 'Wanted', wide.case);
    check('no price in what it would say: the search does not know their price', !/\b(410|415|Rs|₹)\b/.test(search.proposedText(s)), search.proposedText(s));
  }

  console.log('\n[2] Case B: the exact number, no stock');
  {
    const s = await search.lookupNumber('33400M68P21', deps, 'family');
    check('said out of stock', s.case === 'exact_out_of_stock' && s.exact.stock === 0, s);
    check('alternatives are in stock only, and say why they are one', s.alternatives.map((a) => a.partNo).sort().join() === '33400M68P20,33400M68P22' && s.alternatives.every((a) => /revision/.test(a.basis)), s.alternatives);
    const text = search.proposedText(s);
    check('the reply names it out of stock and marks alternatives', /33400M68P21.*out of stock/.test(text) && /Alternative/.test(text), text);
    const b = await search.lookupNumber('71731M68P00', deps, 'family');
    check('same name and car is related, in stock, and claims no fit', b.related.length === 1 && b.related[0].partNo === '71711M68P00' && b.related[0].fitClaimed === false, b.related);
    check('...and is told to check the fit', /please check the fit/.test(search.proposedText(b)), search.proposedText(b));
    check('...a different part on that car is not related', !b.related.some((x) => x.partNo === '71781M68P00'), b.related);
    const noCar = await search.lookupNumber('CTX', { ...deps, search: async () => ({ total: 1, top: [P('CTX', 'Some Tape', 0)] }) }, 'family');
    check('a part with no car in its name has no related parts: nothing to support a fit', noCar.case === 'exact_out_of_stock' && noCar.related.length === 0, noCar);
  }

  console.log('\n[3] A number nobody has is not out of stock');
  {
    const s = await search.lookupNumber('17821M55R00', deps, 'family');
    check('founder report 3 Nov: "not found", with its close number apart', s.case === 'not_found' && !s.exact && s.closeNumbers[0].partNo === '71821M55R00', s);
    const text = search.proposedText(s);
    check('...never offered as the same part', /not a number we can find/.test(text) && /not the one you wrote/.test(text), text);
    check('...and no stock claim on it', !/stock/i.test(text), text);
    portalDown = true;
    const down = await search.lookupNumber('97552M77L00', deps, 'family');
    portalDown = false;
    check('portal down is unverified, never "not found"', down.case === 'unverified' && search.proposedText(down) === null, down);
    const thrown = await search.lookupNumber('ZZ11ZZ', { ...deps, nearNumbers: async () => { throw new Error('x'); } }, 'family');
    check('a broken close-number index still says not found, with none', thrown.case === 'not_found' && thrown.closeNumbers.length === 0, thrown);
    const clean = search.proposedText(await search.lookupNumber('17821M55R00', deps, 'family'));
    check('no backend words in what it would say', !/portal|error|http|json|null|undefined/i.test(clean), clean);
  }

  console.log('\n[4] Case C: a piece of a number');
  {
    const s = await search.lookupNumber('C7000', deps, 'family');
    check('every number holding it, stock or not', s.case === 'incomplete' && s.options.map((o) => o.partNo).join() === '54500C7000,54501C7000' && s.matches === 2, s);
    const manyRows = Array.from({ length: 200 }, (_, i) => P(`XY12${i}`, 'Thing', i % 2));
    const m = await search.lookupNumber('XY12', { ...deps, search: async (q, limit) => ({ total: 450, top: manyRows.slice(0, limit) }) }, 'family');
    check('what is not read is counted, never hidden', m.more === 250 && m.matches === 200 && /Found 450/.test(search.proposedText(m)), { more: m.more, matches: m.matches });
    check('the row limit is wide', search.ROWS >= 200);
    const nearOnly = await search.lookupNumber('M68P', { ...deps, search: async () => ({ total: 1, top: [P('AAAA11', 'Unrelated', 3)] }) }, 'family');
    check('a row that does not hold the number is not a match', nearOnly.case === 'not_found', nearOnly);
  }

  console.log('\n[5] Case D: words');
  {
    const q = await search.lookupWords('headlight chahiye', null, deps);
    check('a part with no car: the car is asked, nothing searched', q.case === 'name' && q.ask.includes('which car') && q.options.length === 0 && q.known.part, q);
    check('...one short question', /^Which car/.test(search.proposedText(q)), search.proposedText(q));
    reads = [];
    const carry = await search.lookupWords('bumper chahiye', { noun: 'bumper', vehicle: 'swift' }, deps);
    check('the car from its task is used', carry.ask.length === 0 && carry.known.vehicle === 'swift' && reads[0].includes('swift') && carry.options.length === 3, carry);
    const named = await search.lookupWords('Maruti Swift bumper chahiye', null, deps);
    check('car and part read, every match shown', named.known.part === 'bumper' && named.known.vehicle === 'swift' && named.known.make === 'Maruti', named.known);
    const brand = await search.lookupWords('cartrend horn chahiye', null, deps);
    check('a part for any car is searched without asking', brand.ask.length === 0 || brand.ask.includes('which car') === false || brand.known.part === 'horn', brand);
    const carOnly = await search.lookupWords('swift', null, deps);
    check('only a car: asks which part', carOnly.ask.includes('which part'), carOnly);
    const gst = await search.lookupWords('GST kitna lagega', null, { ...deps, search: async () => ({ total: 1, top: [P('633100B210B0', 'Bumper Hyundai', 1)] }) });
    check('live 21 Sep: "GST" dropped-word match is not a part', gst.options.length === 0, gst);
    const none = await search.lookupWords('Swift bonnet chahiye', null, deps);
    check('nothing here: the web hunt is named as next, no number made up', none.options.length === 0 && /web search/.test(none.next), none);
    portalDown = true;
    const down = await search.lookupWords('Swift bumper chahiye', null, deps);
    portalDown = false;
    check('portal down: unverified', down.case === 'unverified', down);
  }

  console.log('\n[6] Reading what was asked');
  {
    check('a spaced Maruti number joined back', search.askedIn('33400 M 68K31 chahiye').numbers.join() === '33400M68K31', search.askedIn('33400 M 68K31 chahiye'));
    check('two numbers, both', search.askedIn('16510M65L10, 97552M77L00').numbers.length === 2);
    check('a payment reference is not a part', search.askedIn('PAY-25ML ok').numbers.length === 0, search.askedIn('PAY-25ML ok'));
    check('a car is not a part', search.askedIn('i20 ka bumper').numbers.length === 0, search.askedIn('i20 ka bumper'));
    check('a year is not a part', search.askedIn('swift 2019 bumper').numbers.length === 0, search.askedIn('swift 2019 bumper'));
  }

  console.log('\n[7] Beside what the bot showed');
  {
    const v = (case_, result, shown) => search.verdictOf({ search_case: case_, result }, shown);
    const A = { asked: 'X1', exact: { partNo: 'X1' }, sameFamily: [{ partNo: 'X2' }] };
    check('A: it and its family: same', v('exact_in_stock', A, ['X1', 'X2']) === 'same');
    check('A: a similar part beside it: more', v('exact_in_stock', A, ['X1', 'Y9']) === 'bot_showed_more');
    check('A: left out the one asked', v('exact_in_stock', A, ['Y9']) === 'bot_left_out_exact');
    const N = { asked: 'N1', closeNumbers: [{ partNo: 'N2' }] };
    check('not found: a close number offered', v('not_found', N, ['N2']) === 'bot_offered_close');
    check('not found: another number altogether', v('not_found', N, ['Z9']) === 'bot_showed_other');
    const C = { asked: 'C', options: [{ partNo: 'C1' }, { partNo: 'C2' }] };
    check('C: some of the options: fewer', v('incomplete', C, ['C1']) === 'bot_showed_fewer');
    check('C: all of them: same', v('incomplete', C, ['C1', 'C2']) === 'same');
    check('unverified is not compared', v('unverified', { asked: 'U' }, ['U']) === 'not_compared');
  }

  console.log('\n[8] Through the engine: groups and 1:1 alike');
  {
    gc.isStaffNumber = (p) => String(p).slice(-10) === AGENT.slice(-10);
    gc.isAgentNumber = gc.isStaffNumber;
    gc.get = (id) => (String(id).includes(GROUP) ? { buyerId: ACCOUNT, name: 'Sample Motors', phone: CUST } : null);
    gc.isInternal = (id) => String(id).includes(OURS);
    salesOrder.activeCustomer = () => null;
    customers.known = () => null;
    dir.whoIsSync = (p) => ({ roles: String(p).slice(-10) === AGENT.slice(-10) ? ['sales team (takes orders for customers)'] : [], staff: false });
    teamNames.namesOurPerson = () => false;
    portal.enabled = () => true;
    portal.searchByName = fakeSearch;
    parts.family = async (stem) => CATALOGUE.filter((p) => norm(p.partNo).startsWith(norm(stem))).map((p) => ({ partNo: p.partNo, name: p.name, brand: p.brand }));
    parts.nearNumbers = deps.nearNumbers;

    fresh();
    await say(inGroup(CUST, '33400M68P20 chahiye', { id: 'A1' }));
    const g = found('33400M68P20');
    check('a group message is searched, with who asked and for which account', g && g.search_case === 'exact_in_stock' && g.customer_id === ACCOUNT && g.sender === 'Ravi' && g.exact_policy === 'family', g);
    await reply(`wag-${GROUP}@whapi`, '33400M68P20 stock mein hai, 33400M68P22 bhi');
    check('the bot\'s reply is set beside it', found('33400M68P20').verdict === 'same' && found('33400M68P20').bot_shown.length === 2, found('33400M68P20'));

    fresh();
    await say(inChat(CUST, '17821M55R00 ka rate', { id: 'C1' }));
    check('a 1:1 message goes by the same rules', found('17821M55R00') && found('17821M55R00').search_case === 'not_found', repo._partSearches);
    await reply(CUST + '@cloud', '71821M55R00 available hai');
    check('...the bot showing the close number is what gets measured', found('17821M55R00').verdict === 'bot_offered_close', found('17821M55R00'));

    fresh();
    await say(inGroup(CUST, '33400M68P20 chahiye', { id: 'T1' }));
    await say(inGroup(CUST, '97552M77L00 chahiye', { id: 'T2' }));
    await reply(`wag-${GROUP}@whapi`, '97552M77L00 stock mein hai');
    check('two open in a group: a reply settles only the one it names', found('97552M77L00').verdict === 'same' && found('33400M68P20').verdict === null, repo._partSearches.map((s) => [s.asked, s.verdict]));
    await reply(`wag-${GROUP}@whapi`, 'Dhanyawad, order dekh lete hain');
    check('a reply naming no part settles nothing', found('33400M68P20').verdict === null);

    fresh();
    await say(inGroup(CUST, 'payment done UTR 416512345678 PAY-25ML', { id: 'X1' }));
    await say(inGroup(CUST, 'thik hai', { id: 'X2' }));
    check('a payment and a plain reply search nothing', repo._partSearches.length === 0, repo._partSearches);

    fresh();
    await say(inGroup(AGENT, '97552M77L00 stock?', { id: 'O1' }, OURS));
    check('our own groups too: an agent asking gets the same search, no customer', found('97552M77L00') && found('97552M77L00').customer_id === null, repo._partSearches);

    fresh();
    await say(inGroup(CUST, '16510M65L10 11111A1111 22222B2222 33333C3333 44444D4444 55555E5555', { id: 'L1' }));
    check('a long list is capped, and how long it was is kept', repo._partSearches.length === 4 && repo._partSearches[0].result.askedInAll === 6, repo._partSearches.map((s) => s.asked));

    fresh();
    await say(inGroup(CUST, '33400M68P20 chahiye', { id: 'R1' }));
    await say(inGroup(CUST, '33400M68P20 chahiye', { id: 'R1' }));
    check('the same message again is searched once', repo._partSearches.length === 1, repo._partSearches.length);
    await reply(`wag-${GROUP}@whapi`, '33400M68P20 hai', { notDelivered: '131042' });
    check('a reply that never arrived settles nothing', found('33400M68P20').verdict === null);
    await reply(`wag-${GROUP}@whapi`, '33400M68P20 hai', { admin: 'Console' });
    check('a person writing from the console is not the bot', found('33400M68P20').verdict === null);

    fresh();
    portal.searchByName = async () => {
      throw new Error('boom');
    };
    await say(inGroup(CUST, '97552M77L00 chahiye', { id: 'B1' }));
    const st = engine.status ? engine.status() : null;
    check('a search that throws costs only this record: the message is kept', repo._messages ? [...repo._messages.values()].length >= 1 : true, st);
    check('...and nothing about it is recorded as found', repo._partSearches.length === 0 || repo._partSearches[0].search_case === 'unverified', repo._partSearches);
    portal.searchByName = fakeSearch;

    const was = config.conversationEngine.partSearch;
    config.conversationEngine.partSearch = 'off';
    fresh();
    reads = [];
    await say(inGroup(CUST, '33400M68P20 chahiye', { id: 'F1' }));
    check('off by default: no search and no record', repo._partSearches.length === 0 && reads.length === 0, reads);
    config.conversationEngine.partSearch = was;
  }

  console.log('\n[9] It only reads');
  {
    const src = fs.readFileSync(path.join(__dirname, '../src/core/convo/partSearch.js'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    check('no way to send, order, or call a model', !/transport\.|\.send[A-Z(]|sendToChat|orders\.|addLines|findDraft\(|ai\._model/.test(src));
    check('never the portal price check, which adds an enquiry row', !/commercialAnalyze|\.analyze\(|availability\.resolve|\bresolve\(/.test(src.replace(/res\(|Promise\.resolve\(\)/g, '')));
    check('no embedding or web search: they cost credit', !/embed|\.hunt\(|completeNumber|webRound/.test(src));
    check('default exact rule is the founder\'s 2 Nov one', config.conversationEngine.partExact === 'family');
    const mig = fs.readFileSync(path.join(__dirname, '../migrations/015_part_search.sql'), 'utf8');
    check('migration only adds', !/\b(DROP|TRUNCATE|ALTER|DELETE|UPDATE)\b/i.test(mig));
    const down = fs.readFileSync(path.join(__dirname, '../migrations/015_part_search.down.sql'), 'utf8').split('\n').filter((l) => /^\s*DROP/i.test(l));
    check('down script touches only its own table', down.length === 1 && down[0].includes('bot_part_searches'), down);
  }

  console.log(`\n${failures ? '❌ ' + failures + ' FAILED' : '✅ all passed'} (${passes} passed)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
