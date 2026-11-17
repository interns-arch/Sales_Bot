'use strict';
// SMART PART SEARCH, MODULE 5 (founder, 3 Nov). In shadow: for each part asked, in a group or a 1:1
// chat alike, what the rules would show, set beside what the bot did show. Sends nothing.
//
//   A  exact number, in stock      that part only, with its other revisions under `exactPolicy`
//   B  exact number, no stock      said so, then alternatives marked as alternatives
//   -  a number nobody has         never the same as out of stock; close numbers are only that
//   C  a piece of a number         every number holding it, and how many there are
//   D  words                       what the part and car are, the matches, or the one question
//
// THE PORTAL'S PLAIN SEARCH ONLY (GET /search, tried live on 4 Nov). Its price check adds a row to the
// portal's enquiry log on every call, so it is never called from here. Search has a row for a part
// with no stock, none for a number that does not exist, and an error when it cannot be reached: then
// the answer is `unverified`, never "not found". It takes no customer: its price is not their price,
// so a proposed reply carries none. A web or vector search costs credit, so they are named, not run.
//
// NOTHING IS INVENTED. Every number shown came back from the portal or the catalogue. An alternative
// is another revision of the same Maruti number (core/partFamily, founder, 2 Nov). The same name on
// the same car is `related`, marked as a fit nobody has confirmed: the catalogue has no such data.
const config = require('../../config');

const ROWS = 200; // the search is sorted by stock: a short read can lose the exact row behind others
const SHOW = 30;
const RELATED = 5;
const MAX_ASKED = 4;
const WAIT_MS = 10000;
const ANSWER_MS = 30 * 60 * 1000;
const FOR_INTENTS = ['part_search', 'availability', 'quotation'];
const NOT_FOR_TASKS = ['payment', 'approval', 'complaint'];

const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const enabled = () => config.conversationEngine.partSearch === 'shadow';
const policy = () => config.conversationEngine.partExact;

let gate = Promise.resolve();
// One at a time for all chats, and given up on in time: this must not lean on a slow portal.
function portalSearch(query, limit) {
  const run = () => {
    const portal = require('../../integrations/dealerPortal');
    if (!portal.enabled()) return { total: 0, top: [], error: 'not configured' };
    return Promise.race([portal.searchByName(query, limit), new Promise((res) => setTimeout(() => res({ total: 0, top: [], error: 'timed out' }), WAIT_MS))]);
  };
  const out = gate.then(run, run);
  gate = out.catch(() => {});
  return out;
}

const defaults = () => {
  const family = require('../partFamily');
  return {
    search: portalSearch,
    twinsOf: (no) => family.twinsOf(no),
    stemOf: family.stemOf,
    nearNumbers: (no) => require('../parts').nearNumbers(no, 5),
  };
};

// THE SEARCH'S ANSWER AGAINST WHAT WAS ASKED (founder's list, "wrong-car options"): a row naming another
// car, or the opposite side, is another part. A row naming neither is no conflict: the catalogue may
// simply not say. Words of the row and of the search only: nothing here reads a customer's message.
const OPPOSITE = [
  [['lh', 'left'], ['rh', 'right']],
  [['front', 'fr', 'frt'], ['rear', 'rr']],
];
const tokens = (v) => String(v || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
function conflictsWithAsk(asked, candidate) {
  const partish = require('../partish');
  const theirs = tokens(asked);
  const name = tokens(candidate && candidate.name);
  if (!theirs.length || !name.length) return null;
  const carsIn = (list) => list.filter((w) => !/^\d+$/.test(w) && partish.isCarWord(w) && !partish.isMaker(w));
  const wanted = carsIn(theirs);
  const named = carsIn(name);
  if (wanted.length && named.length && !wanted.some((w) => named.includes(w))) return `names ${named[0]}, not ${wanted[0]}`;
  // ANOTHER MAKER'S PART (founder, 13 Nov, "Fix all"; live, Sales Order: "ARM REST FRONX" — a Maruti — was offered a
  // HYUNDAI arm-rest damper). The car asked for has a maker; a row that names a different maker is not for it.
  if (wanted.length) {
    let maker = null;
    try {
      maker = require('../../agent/tools/web')._internals.makerOf(wanted[0]);
    } catch (_) {
      maker = null;
    }
    const makers = name.filter((w) => partish.isMaker(w));
    if (maker && makers.length && !makers.some((w) => String(maker).toLowerCase().includes(w))) return `a ${makers[0]} part, not for ${wanted[0]}`;
  }
  for (const [a, b] of OPPOSITE) {
    const has = (list, set) => list.some((w) => set.includes(w));
    if (has(theirs, a) && !has(theirs, b) && has(name, b) && !has(name, a)) return 'the other side';
    if (has(theirs, b) && !has(theirs, a) && has(name, a) && !has(name, b)) return 'the other side';
  }
  return null;
}

// A NUMBER THAT IS ONLY THE START OF ONE (4 Nov, live: "SIL-ZS-GP-CLEAR260" got an enquiry while the portal
// has SIL-ZS-GP-CLEAR260-24). -> { matches, more, options } or null. The plain search: no enquiry row.
async function piecesOf(asked, deps = null) {
  const use = deps || defaults();
  const res = await use.search(asked, ROWS);
  if (!res || res.error) return null;
  const want = norm(asked);
  const rows = res.top || [];
  if (!want || rows.some((r) => norm(r.partNo) === want)) return null;
  const holding = rows.filter((r) => norm(r.partNo).includes(want));
  return holding.length ? { matches: holding.length, more: Math.max(0, Number(res.total || 0) - rows.length), options: holding.slice(0, SHOW).map(row) } : null;
}

const row = (r) => ({ partNo: r.partNo, name: r.name || null, stock: r.available == null ? null : Number(r.available), listPrice: r.price == null ? null : r.price });

// Other revisions, with stock when the portal gave it; null is unknown, not none.
async function familyOf(exact, deps) {
  const twins = (await deps.twinsOf(exact.partNo).catch(() => [])) || [];
  if (!twins.length) return [];
  const res = await deps.search(deps.stemOf(exact.partNo), ROWS);
  const found = new Map(((res && res.top) || []).map((r) => [norm(r.partNo), r]));
  return twins.map((no) => ({ ...row(found.get(norm(no)) || { partNo: no, available: null }), basis: 'the same part under another revision' }));
}

async function relatedTo(exact, skip, deps) {
  const { carIn } = require('./tasks');
  const name = String(exact.name || '');
  const head = name.split('|')[0].trim();
  const car = carIn(name);
  if (!head || !car) return [];
  const res = await deps.search(`${head} ${car}`, ROWS);
  const first = (car.split(' ')[0] || '').toLowerCase();
  return ((res && res.top) || [])
    .filter((r) => !skip.has(norm(r.partNo)) && Number(r.available) > 0)
    .filter((r) => String(r.name || '').split('|')[0].trim().toLowerCase() === head.toLowerCase() && String(r.name || '').toLowerCase().includes(first))
    .slice(0, RELATED)
    .map((r) => ({ ...row(r), basis: 'same part name and car in the catalogue', fitClaimed: false }));
}

// -> { case, ... } for a number, whole or a piece.
async function lookupNumber(asked, deps, exactPolicy) {
  const res = await deps.search(asked, ROWS);
  if (!res || res.error) return { case: 'unverified', asked, why: 'the portal could not be read' };
  const want = norm(asked);
  const rows = res.top || [];
  const exact = rows.find((r) => norm(r.partNo) === want);
  if (exact) {
    const family = await familyOf(exact, deps);
    if (Number(exact.available) > 0) {
      return { case: 'exact_in_stock', asked, exact: row(exact), sameFamily: exactPolicy === 'family' ? family : [], familyLeftOut: exactPolicy === 'family' ? 0 : family.length };
    }
    const alternatives = family.filter((f) => f.stock > 0);
    const related = await relatedTo(exact, new Set([want, ...family.map((f) => norm(f.partNo))]), deps);
    return { case: 'exact_out_of_stock', asked, exact: row(exact), alternatives, related };
  }
  const holding = rows.filter((r) => norm(r.partNo).includes(want));
  if (holding.length) {
    return { case: 'incomplete', asked, matches: holding.length, more: Math.max(0, Number(res.total || 0) - rows.length), options: holding.slice(0, SHOW).map(row) };
  }
  const near = ((await deps.nearNumbers(asked).catch(() => null)) || []).filter((n) => norm(n.partNo) !== want);
  return { case: 'not_found', asked, closeNumbers: near.map((n) => ({ partNo: n.partNo, name: n.name })), next: 'the web search the bot runs today' };
}

const NOISE = /\b(chahiye|chaiye|required|need|please|plz|pls|ka|ki|ke|hai|bhi|aur|bhejo|dena|sir|ji|stock|price|rate|available|kya)\b/gi;

// Words: what they named, then the matches, or the question that comes first.
async function lookupWords(text, task, deps) {
  const { nounIn, carIn } = require('./tasks');
  const partish = require('../partish');
  const hunt = require('../partHunt');
  const cars = require('../vehicle');
  const said = String(text || '').trim();
  const part = nounIn(said) || (task && task.noun) || null;
  const vehicle = carIn(said) || (task && task.vehicle) || null;
  const year = said.split(/\s+/).find((w) => partish.isYear(w)) || null;
  const make = said.split(/\s+/).find((w) => partish.isMaker(w)) || null;
  const known_ = { part, vehicle, year, make };
  const subject = said.replace(NOISE, ' ').replace(/[^\w\s.-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!subject || partish.isVehicle(subject)) return { case: 'name', asked: said.slice(0, 80), known: known_, ask: ['which part'], options: [] };
  if (part && !vehicle && !cars.partFitsAnyCar(said) && !cars.namesACar(said)) return { case: 'name', asked: subject, known: known_, ask: ['which car'], options: [] };
  const res = await deps.search([subject, !carIn(said) && vehicle].filter(Boolean).join(' '), ROWS);
  if (!res || res.error) return { case: 'unverified', asked: subject, known: known_, why: 'the portal could not be read' };
  const rows = res.top || [];
  // Its search drops words until something matches ("GST kitna lagega" became a part).
  const every = rows.filter((r) => hunt._carriesEveryWord(subject, r));
  const shown = part ? rows : every;
  return { case: 'name', asked: subject, known: known_, ask: [], matches: shown.length, more: Math.max(0, Number(res.total || 0) - rows.length), options: shown.slice(0, SHOW).map(row), ...(shown.length ? {} : { next: 'the catalogue and web search the bot runs today' }) };
}

// What it would say. Stock and names only: no price, no reason from the system.
function proposedText(s) {
  const line = (p) => `${p.partNo}${p.name ? ' ' + p.name : ''}: ${p.stock > 0 ? `in stock (${p.stock})` : p.stock === 0 ? 'out of stock' : 'stock to be checked'}`;
  if (s.case === 'exact_in_stock') return [line(s.exact), ...s.sameFamily.map((f) => `Same part, other number: ${line(f)}`)].join('\n');
  if (s.case === 'exact_out_of_stock') {
    return [line(s.exact), ...s.alternatives.map((f) => `Alternative, same part under another number: ${line(f)}`), ...s.related.map((f) => `Similar part, please check the fit: ${line(f)}`)].join('\n');
  }
  if (s.case === 'not_found') return [`${s.asked} is not a number we can find.`, ...(s.closeNumbers.length ? ['Close numbers, not the one you wrote:', ...s.closeNumbers.map((n) => `${n.partNo}${n.name ? ' ' + n.name : ''}`)] : [])].join('\n');
  if (s.case === 'incomplete' || (s.case === 'name' && s.options.length)) return [`Found ${s.matches + (s.more || 0)} for ${s.asked}:`, ...s.options.slice(0, 10).map(line)].join('\n');
  if (s.case === 'name' && s.ask.includes('which car')) return `Which car is the ${s.known.part} for?`;
  if (s.case === 'name' && s.ask.includes('which part')) return 'Which part do you need?';
  return null;
}

// -> what was asked in this message. A number comes before any words around it.
function askedIn(text) {
  const { partsIn, OUR_REF, notAPart } = require('./tasks');
  const words = String(text || '').replace(new RegExp(OUR_REF.source, 'gi'), ' ').split(/\s+/).filter((w) => !notAPart(w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')));
  const said = require('../ai')._internals.joinSpacedPartNumbers(words.join(' '));
  const numbers = partsIn(said);
  if (numbers.length) return { numbers };
  const piece = require('../partHunt').fragmentIn(said);
  return piece ? { numbers: [piece.fragment] } : { numbers: [] };
}

async function learn(r, msg, insight, task, { deps = null, exactPolicy = policy() } = {}) {
  if (!enabled() || msg.dir !== 'in' || !String(msg.text || '').trim()) return [];
  if (!insight || !FOR_INTENTS.includes(insight.intent)) return [];
  if (task && NOT_FOR_TASKS.includes(task.kind)) return [];
  const { numbers } = askedIn(msg.text);
  if (!numbers.length && msg.is_caption) return [];
  // No number and no part named: not a search ("list n catlog", "MRP pe sale karna h", 4 Nov).
  if (!numbers.length && !require('./tasks').nounIn(msg.text) && !require('./tasks').carIn(msg.text)) return [];
  const use = deps || defaults();
  const found = [];
  if (numbers.length) for (const n of numbers.slice(0, MAX_ASKED)) found.push(await lookupNumber(n, use, exactPolicy));
  else found.push(await lookupWords(msg.text, task, use));
  for (const s of found) {
    const result = numbers.length > MAX_ASKED ? { ...s, askedInAll: numbers.length } : s;
    await r.insertPartSearch({ msg_key: msg.msg_key, chat_key: msg.chat_key, customer_id: msg.customer_id || null, at: msg.at, sender: msg.sender_name || msg.sender_phone || null, asked: s.asked, search_case: s.case, result, proposed: proposedText(s), exact_policy: exactPolicy });
  }
  return found;
}

const numbersOf = (list) => (list || []).map((p) => norm(p.partNo));

// Could this reply be about this search? -> every number the search would stand behind.
function known(result) {
  return new Set([result.asked, result.exact && result.exact.partNo, ...numbersOf(result.sameFamily), ...numbersOf(result.alternatives), ...numbersOf(result.related), ...numbersOf(result.options), ...numbersOf(result.closeNumbers)].filter(Boolean).map(norm));
}

// The rules beside the bot. A measure to read, not a judgement on who is right.
function verdictOf(s, shownNumbers) {
  const res = s.result || {};
  const shown = shownNumbers.map(norm);
  const allowed = known(res);
  const extra = shown.filter((n) => !allowed.has(n));
  if (s.search_case === 'unverified') return 'not_compared';
  if (res.exact) {
    if (!shown.includes(norm(res.exact.partNo))) return 'bot_left_out_exact';
    return extra.length ? 'bot_showed_more' : 'same';
  }
  if (s.search_case === 'not_found') {
    if (extra.length) return 'bot_showed_other';
    return numbersOf(res.closeNumbers).some((n) => shown.includes(n)) ? 'bot_offered_close' : 'same';
  }
  const wanted = numbersOf(res.options);
  const hit = wanted.filter((n) => shown.includes(n));
  if (!hit.length) return 'bot_showed_other';
  return hit.length < wanted.length ? 'bot_showed_fewer' : extra.length ? 'bot_showed_more' : 'same';
}

// A reply naming part numbers settles the searches it is about; in a group, only those it names.
async function compare(r, msg) {
  // A message that never arrived, or one a person sent, says nothing of what the bot showed.
  if (!enabled() || msg.dir !== 'out' || msg.sender_kind !== 'bot' || msg.delivery === 'failed') return 0;
  const shown = require('./tasks').partsIn(msg.text);
  if (!shown.length) return 0;
  const open = await r.openPartSearches(msg.chat_key, msg.at - ANSWER_MS);
  let n = 0;
  for (const s of open) {
    const about = shown.some((no) => known(s.result || {}).has(norm(no)));
    if (!about && open.length > 1) continue;
    await r.settlePartSearch({ id: s.id, shown, verdict: verdictOf(s, shown), at: msg.at });
    n++;
  }
  return n;
}

module.exports = { enabled, learn, compare, lookupNumber, lookupWords, proposedText, verdictOf, askedIn, conflictsWithAsk, piecesOf, ROWS };
