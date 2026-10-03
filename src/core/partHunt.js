'use strict';
// FIND THE PART YOURSELF BEFORE ASKING ANYONE.
//
// Founder, 3 Oct: "the asked to expert should work like it should search the
// part by itself (max 3 turns it should enable the web search if the bot is
// not able to understand ... (if the bot is not confident in first search it
// can skip the further searches)) it should ask the expert in the end of
// process if the bot is not able to find the part/product (bot should use the
// escalation as the last process if the user is not satisfy with the result)".
//
// THE HUNT — three rounds at most, each only if the one before earned it:
//
//   1. OUR OWN KNOWLEDGE: what a person taught us (exact words, then the same
//      question in other words), the catalogue index, the live portal by
//      name. A part found here is ours — the hunt stops.
//   2. THE WEB, because round 1 could not understand it. The numbers it gives
//      are checked on the portal; one the portal confirms ends the hunt. A web
//      round that gives NOTHING at all ends it too: a search with no signal
//      is not going to get one from rephrasing, and the third round is skipped.
//   3. THE WEB AGAIN, in other words, after a backoff wait — only when round 2
//      gave leads the portal did not know (weak signal, worth one more look).
//
// THE EXPERT IS THE LAST STEP (mayEscalate): a part question reaches a person
// only when the hunt found nothing, or found something the customer has
// since said is not theirs. Everything else the customer is shown first.
const store = require('../store');
const chatState = require('./chatState');

const MAX_ROUNDS = 3;
// Wait before each round: none for our own sources, then doubling for the
// web — a busy search API gets room, and a dead end is not hammered.
const BACKOFF_MS = [0, 1000, 2000];
// A hunt stays valid for the escalation gate this long.
const FRESH_MS = 30 * 60 * 1000;

const hunts = chatState.slot('partHunt'); // chatId -> { at, phrase, status, candidates, rounds, webCandidates }

// ---------------------------------------------------------------- round 1

// -> { confidence: 'high'|'medium'|'none'|'not_carried', candidates: [{ partNo, name, how }] }
async function ourSources(phrase, vehicle) {
  const knowledge = require('./knowledge');
  const availability = require('./availability');
  const partsIndex = require('./parts');
  const one = (partNo, name, how) => ({ confidence: 'high', candidates: [{ partNo, name: name || null, how }] });
  const many = (rows, how) => ({ confidence: 'medium', candidates: rows.slice(0, 5).map((r) => ({ partNo: r.partNo || r.part_no, name: r.name || null, how })) });

  const alias = knowledge.lookupAlias(phrase);
  if (alias) return one(alias, null, 'taught to us before');
  const fam = knowledge.familyFor(phrase);
  if (fam && fam.variant) return one(fam.variant.partNo, fam.family.subject, 'a size of a range we stock');
  if (fam) return many(fam.family.variants.map((v) => ({ partNo: v.partNo, name: fam.family.subject + ' ' + v.label })), 'a range we stock');
  const refused = knowledge.notCarried(phrase);
  if (refused) return { confidence: 'not_carried', candidates: [], since: refused.at };
  const recalled = await partsIndex.recall(phrase).catch(() => null);
  if (recalled && recalled.partNo) return one(recalled.partNo, recalled.name, 'answered before in other words');

  if (partsIndex.enabled()) {
    const hit = await partsIndex.find(phrase).catch(() => null);
    if (hit && hit.partNo) return one(hit.partNo, hit.name, 'catalogue index');
    if (hit && (hit.candidates || []).length) return many(hit.candidates, 'catalogue index');
  }

  const asked = vehicle ? `${vehicle} ${phrase}` : phrase;
  const byName = await availability.byName(asked).catch(() => null);
  const rows = (byName && byName.top) || [];
  if (rows.length === 1 && availability.matchTrustworthy(asked, rows[0])) return one(rows[0].partNo, rows[0].name, 'portal catalogue');
  if (rows.length) return many(rows, 'portal catalogue');
  return { confidence: 'none', candidates: [] };
}

// ---------------------------------------------------------------- the web

// The model with Google behind it (agent/tools/web askGoogle), when there is
// a key. Tests hand in their own.
function defaultWebSearch() {
  const config = require('../config');
  if (!config.gemini || !config.gemini.apiKey) return null;
  return async (query) => (await require('../agent/tools/web')._internals.askGoogle(query)).text;
}

// -> { confidence: 'high'|'low'|'none', confirmed: [...], leads: [...] }
async function webRound(query, webSearch, customer) {
  const { stripFigures, partNumbersIn } = require('../agent/tools/web')._internals;
  let text = '';
  try {
    text = (await webSearch(query)) || '';
  } catch (e) {
    store.log('hunt', 'web round failed: ' + String((e && e.message) || e).slice(0, 80));
    return { confidence: 'none', confirmed: [], leads: [] };
  }
  const leads = partNumbersIn(stripFigures(text));
  if (!leads.length) return { confidence: 'none', confirmed: [], leads: [] };
  // A web number is a LEAD until the portal knows it.
  let lines = [];
  try {
    lines = await require('./availability').resolve(leads.map((p) => ({ item: p, qty: 1 })), customer || null);
  } catch (_) {
    lines = [];
  }
  const confirmed = lines
    .map((l, i) => (l && l.source !== 'unidentified' && l.source !== 'unknown' ? { partNo: l.partNo || leads[i], name: l.name || null, how: 'web, confirmed on the portal' } : null))
    .filter(Boolean);
  return { confidence: confirmed.length ? 'high' : 'low', confirmed, leads };
}

// ---------------------------------------------------------------- the hunt

// -> { status: 'found'|'options'|'not_carried'|'nothing', candidates, rounds, webCandidates }
async function hunt({ chatId, phrase, vehicle, customer, ours = ourSources, webSearch = undefined, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const asked = String(phrase || '').trim();
  const rounds = [];
  const leads = [];
  const finish = (status, candidates = []) => {
    const result = { status, candidates, rounds, webCandidates: [...new Set(leads)].slice(0, 6) };
    if (chatId) hunts.set(chatId, { at: Date.now(), phrase: asked, ...result });
    store.log('hunt', `${chatId || '-'} "${asked.slice(0, 50)}": ${rounds.map((r) => `R${r.round} ${r.source} ${r.confidence}`).join(' → ')} => ${status}${candidates.length ? ' ' + candidates.map((c) => c.partNo).join(', ') : ''}`);
    return result;
  };
  if (!asked) return finish('nothing');

  // Round 1 — ours.
  const t0 = Date.now();
  const r1 = await ours(asked, vehicle);
  rounds.push({ round: 1, source: 'our catalogue', confidence: r1.confidence, found: r1.candidates.length, ms: Date.now() - t0 });
  if (r1.confidence === 'not_carried') return finish('not_carried');
  if (r1.confidence === 'high') return finish('found', r1.candidates);
  if (r1.confidence === 'medium') return finish('options', r1.candidates);

  // We could not understand it ourselves: the web is enabled.
  const search = webSearch === undefined ? defaultWebSearch() : webSearch;
  if (!search) {
    rounds.push({ round: 2, source: 'web', confidence: 'unavailable', found: 0, ms: 0 });
    return finish('nothing');
  }
  const queries = require('../agent/tools/web')._internals.queriesFor(asked, vehicle);
  for (let round = 2; round <= MAX_ROUNDS; round++) {
    if (BACKOFF_MS[round - 1]) await sleep(BACKOFF_MS[round - 1]);
    const t = Date.now();
    const r = await webRound(queries[round - 2], search, customer);
    rounds.push({ round, source: 'web', query: queries[round - 2], confidence: r.confidence, found: r.leads.length, ms: Date.now() - t });
    leads.push(...r.leads);
    if (r.confidence === 'high') return finish(r.confirmed.length === 1 ? 'found' : 'options', r.confirmed);
    // Not a single lead: rephrasing will not find one. The rest is skipped.
    if (r.confidence === 'none') break;
  }
  return finish('nothing');
}

// A hunt done elsewhere — identify_part_from_photo searches with the photo
// itself, and its outcome counts the same for the escalation gate.
function note(chatId, { phrase, status, candidates = [], webCandidates = [], how = 'photo' }) {
  if (!chatId) return;
  hunts.set(chatId, { at: Date.now(), phrase: String(phrase || ''), status, candidates, rounds: [{ round: 1, source: how, confidence: status }], webCandidates });
}

function last(chatId) {
  const h = chatId ? hunts.get(chatId) : null;
  return h && Date.now() - (h.at || 0) < FRESH_MS ? h : null;
}

// "Nahi, ye wala nahi", "galat hai", "not this one", "koi aur dikhao".
const REJECTED = /\b(nahi|nhi|nai|nahin|no|not|galat|glt|wrong|alag|different|dusra|doosra|dusri|other|koi\s+aur|aur\s+(koi|dikhao|batao)|match\s+(nahi|nhi)|same\s+(nahi|nhi)|wo\s+nahi|vo\s+nahi|ye\s+nahi|yeh\s+nahi)\b/i;

// MAY THIS PART QUESTION GO TO THE EXPERT? -> { ok, why, hunt }
//   - not hunted (or long ago): no — search first;
//   - hunted, nothing found: yes;
//   - hunted, something found: only once the customer has said, AFTER the
//     hunt, that it is not theirs.
function mayEscalate(chatId) {
  const h = last(chatId);
  if (!h) {
    return { ok: false, why: 'Search first: call find_part with their words (identify_part_from_photo for a photo). The expert is the last step, only after the bot has searched itself — our catalogue, then the web.' };
  }
  if (h.status === 'nothing') return { ok: true, hunt: h };
  let rejected = false;
  try {
    rejected = require('./conversation')
      .turns(chatId)
      .some((t) => t.role === 'customer' && (t.at || 0) > h.at && REJECTED.test(String(t.text || '')));
  } catch (_) {
    rejected = false;
  }
  if (rejected) return { ok: true, hunt: h };
  const shown = (h.candidates || []).map((c) => c.partNo).join(', ');
  return {
    ok: false,
    hunt: h,
    why:
      h.status === 'not_carried'
        ? 'We were told before that we do not carry this — tell them so; no person needs asking.'
        : `The search found ${shown}. Show it first: check_stock_and_price (its photo goes with it) and ask if it is the part they mean. Only if they say it is not, ask_a_person.`,
  };
}

module.exports = { hunt, note, last, mayEscalate, MAX_ROUNDS, BACKOFF_MS, _ourSources: ourSources, _REJECTED: REJECTED };
