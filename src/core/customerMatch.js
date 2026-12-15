'use strict';
// FINDING THE CUSTOMER HOWEVER THE AGENT SPELT IT (founder, 4 Nov: "think as a
// common poor sales agent ... he 80-90% time can give wrong spelling but i want
// bot find that customer anyways"; live: Mukesh Bhagat's "Max automobiles" found
// nobody for M/S MAX AUTOMOBILE, and 147 of 1,123 searches in 28 days failed).
//
// The closest names come from the bot's own copy of the customer list
// (core/agentMap), so a slow portal is not a "no such customer". Letters and
// sounds are compared, not meanings: a shop's name has none. The portal is asked
// beside it for accounts newer than the copy, and the account the agent picks is
// opened by its id. The result is a short list: the agent says which one.
//
//   find(name, { phone })  -> { top, exact } the rows to offer, best first
//   rank(name, { phone })  -> every close row with its score, no model, no portal
//   remember(typed, id, phone)  a pick: this spelling means this account next time
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const salesOrder = () => require('./salesOrder');
const SHOW = 5;
// A name this close, and this far ahead of the next one, needs no second opinion.
const CLEAR_SCORE = 0.85;
const CLEAR_GAP = 0.04;
const OFFER_SCORE = 0.6;
const ASK_MODEL_FROM = 0.45;
const ASK_MODEL_ROWS = 30;
const OWN_BOOST = 0.06;
const RECENT_BOOST = 0.04;
const REMEMBERED_BOOST = 0.5;
const RECENT_PER_AGENT = 30;
const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);

// "R.S.M. Battery" and "rsm battery" are the same words; "s s g" is "ssg".
function nameWords(s) {
  const out = [];
  let run = '';
  for (const w of salesOrder()._words(s)) {
    if (w.length === 1) {
      run += w;
      continue;
    }
    if (run) out.push(run);
    run = '';
    out.push(w);
  }
  if (run) out.push(run);
  return out.length > 1 && out[0] === 'ms' ? out.slice(1) : out;
}
const coreOf = (w) => {
  const core = w.filter((x) => !salesOrder()._isGenericWord(x));
  return core.length ? core : w;
};

// How a word sounds, the way our agents write Hindi names in English letters:
// Shaukeen / Shokeen, Khalsa / Khlasa, Puneet / Punnet, Sauqeen / Saukeen.
const sounds = new Map();
function sound(w) {
  let s = sounds.get(w);
  if (s === undefined) {
    s = w
      .replace(/ph/g, 'f')
      .replace(/sh|ch/g, 's')
      .replace(/kh|q|c/g, 'k')
      .replace(/gh/g, 'g')
      .replace(/th/g, 't')
      .replace(/dh/g, 'd')
      .replace(/bh/g, 'b')
      .replace(/w/g, 'v')
      .replace(/z/g, 'j')
      .replace(/h/g, '')
      .replace(/[aeiouy]+/g, '')
      .replace(/(.)\1+/g, '$1');
    sounds.set(w, s);
  }
  return s;
}
function close(a, b) {
  if (a === b) return 1;
  const distance = salesOrder()._editDistance;
  let best = 1 - distance(a, b) / Math.max(a.length, b.length);
  if (a.length >= 3 && b.startsWith(a)) best = Math.max(best, 0.9);
  const x = sound(a);
  const y = sound(b);
  // Too few sounds say nothing: "boat" and "Bhatia" are both b-t.
  if (x.length >= 3 && y.length >= 3 && x[0] === y[0]) {
    best = Math.max(best, x === y ? 0.92 : (1 - distance(x, y) / Math.max(x.length, y.length)) * 0.9);
  }
  return best;
}
const bestOf = (w, list) => list.reduce((m, n) => Math.max(m, close(w, n)), 0);

// The list as words, once per read of the map.
let index = null;
function entries() {
  const m = require('./agentMap').load();
  if (!m || !m.byAccount) return [];
  if (!index || index.map !== m) {
    const rows = Object.values(m.byAccount)
      .filter((e) => e && e.name)
      .map(toEntry);
    index = { map: m, rows };
  }
  return index.rows;
}
function toEntry(e) {
  const words = nameWords(e.name);
  return { row: e, words, core: coreOf(words), place: nameWords([e.addr, e.address, e.city, e.state, e.state_name, e.pin].filter(Boolean).join(' ')) };
}

// How close a row is to what was typed, 0 to 1.
function scoreOf(typedWords, typedCore, e) {
  if (!e.core.length) return 0;
  const run = e.core.join('');
  let total = 0;
  let weight = 0;
  let inName = false;
  for (const w of typedCore) {
    // Their words run together: "gurukripa" is "Guru Kirpa".
    const name = Math.max(bestOf(w, e.core), w.length >= 6 ? close(w, run.slice(0, w.length)) : 0);
    if (name >= 0.75) inName = true;
    // A word that is the shop's area, not its name: "Naveen Najafgarh".
    const hit = Math.max(name, e.place.length ? bestOf(w, e.place) * 0.85 : 0);
    // A word found nowhere may be an area we do not have: it costs, it does not rule out.
    total += hit >= 0.6 ? hit : hit * 0.5;
    weight += hit >= 0.6 ? 1 : 0.5;
  }
  const joined = close(typedCore.join(''), run);
  // The whole name run together: "max auto mobile" is "Max Automobile".
  const whole = close(typedWords.join(''), e.words.join(''));
  if (!inName && joined < 0.75 && whole < 0.8) return 0;
  let score = Math.max(total / weight, joined);
  const generic = typedWords.filter((w) => !typedCore.includes(w));
  if (generic.length) score = score * 0.8 + 0.2 * (generic.filter((w) => bestOf(w, e.words) > 0.7).length / generic.length);
  score = Math.max(score, whole);
  return score - Math.min(0.05, Math.max(0, e.core.length - typedCore.length) * 0.01);
}
const isExact = (typedWords, e) => typedWords.join(' ') === e.words.join(' ');

// ---------------------------------------------------------------- what agents picked
const picksFile = () => path.join(config.dataDir, 'customer-picks.json');
let picks = null;
function loadPicks() {
  if (picks) return picks;
  try {
    picks = JSON.parse(fs.readFileSync(picksFile(), 'utf8'));
  } catch (_) {
    picks = { spellings: {}, recent: {} };
  }
  return picks;
}
// The agent said which one: their spelling means that account from now on, and
// it counts among the customers they work with.
function remember(typed, accountId, phone) {
  const id = Number(accountId);
  if (!id) return;
  const p = loadPicks();
  const who = ten(phone);
  if (who) {
    const mine = (p.recent[who] = p.recent[who] || {});
    mine[id] = Date.now();
    const old = Object.entries(mine).sort((a, b) => b[1] - a[1]).slice(RECENT_PER_AGENT);
    for (const [k] of old) delete mine[k];
  }
  const key = typed ? nameWords(typed).join(' ') : '';
  if (key) {
    const s = (p.spellings[key] = p.spellings[key] || {});
    s[id] = (s[id] || 0) + 1;
  }
  try {
    fs.mkdirSync(path.dirname(picksFile()), { recursive: true });
    fs.writeFileSync(picksFile() + '.tmp', JSON.stringify(p));
    fs.renameSync(picksFile() + '.tmp', picksFile());
  } catch (e) {
    store.log('sales', 'customer pick not saved: ' + String((e && e.message) || e).slice(0, 100));
  }
}

// ---------------------------------------------------------------- the search
// Is this account the agent's own? The agent mapping says so.
function isOwn(row, phone) {
  const who = ten(phone);
  if (!who) return false;
  const m = require('./agentMap').forAccount(row && row.id);
  return ten((m && m.agentPhone) || (row && row.agentPhone)) === who;
}

function rank(name, { phone, extra = [] } = {}) {
  const typedWords = nameWords(name);
  if (!typedWords.length) return [];
  const typedCore = coreOf(typedWords);
  const p = loadPicks();
  const spelt = p.spellings[typedWords.join(' ')] || {};
  const recent = p.recent[ten(phone)] || {};
  const seen = new Set();
  const out = [];
  for (const e of [...extra.map(toEntry), ...entries()]) {
    const id = Number(e.row.id);
    if (seen.has(id)) continue;
    seen.add(id);
    const closeness = scoreOf(typedWords, typedCore, e);
    const remembered = Boolean(spelt[id]);
    if (closeness < ASK_MODEL_FROM && !remembered) continue;
    const exact = isExact(typedWords, e);
    const score = closeness + (remembered ? REMEMBERED_BOOST : 0) + (isOwn(e.row, phone) ? OWN_BOOST : 0) + (recent[id] ? RECENT_BOOST : 0);
    out.push({ row: e.row, score, closeness, exact, remembered });
  }
  return out.sort((a, b) => b.score - a.score);
}

const placeOf = (r) => r.city || r.city_name || r.state_name || r.state || r.pin || '';
// A name in Hindi letters, in the English letters the list is kept in.
async function inEnglishLetters(typed) {
  if (!/[^\x00-\x7f]/.test(typed)) return typed;
  const ai = require('./ai');
  if (!ai.modelAvailable()) return typed;
  const got = await ai
    ._model('Write this Indian shop or person name in plain English letters, as it would be spelt on a business account. Reply as JSON: {"name":"..."}.', typed, { timeoutMs: 8000, feature: 'customer search' })
    .catch(() => null);
  return (got && String(got.name || '').trim()) || typed;
}
// The model reads the closest names only when the letters and sounds leave it
// open. -> the rows it picked, or null when it could not be asked.
async function modelPicks(typed, close30) {
  const ai = require('./ai');
  if (!ai.modelAvailable()) return null;
  const lines = close30.map((x) => `${x.row.id} | ${x.row.name}${placeOf(x.row) ? ' | ' + placeOf(x.row) : ''}`).join('\n');
  const system =
    'A sales agent in India typed a customer name on WhatsApp, often misspelt, sometimes with the shop\'s area. From the accounts listed, choose the ones it could really be: at most 5, the likeliest first. ' +
    'Words every shop has (auto, motors, parts, spare, traders) say little: the distinctive word decides. If the text is not a shop or person name, or none could be it, choose none. Reply as JSON: {"ids":[123,456]}.';
  const got = await ai._model(system, `Typed: ${typed}\n\nAccounts:\n${lines}`, { timeoutMs: 8000, feature: 'customer search' }).catch((e) => {
    store.log('sales', 'customer search: the model could not be asked: ' + String((e && e.message) || e).slice(0, 80));
    return null;
  });
  if (!got || !Array.isArray(got.ids)) return null;
  return got.ids.map((id) => close30.find((x) => Number(x.row.id) === Number(id))).filter(Boolean);
}

// TWO ACCOUNTS, ONE NUMBER: THE ONE LINKED TO ODOO (founder, 10 Nov; live, Goel Auto Spares: account 182, the old
// one the portal refuses to bill ("dealer mapping is ambiguous", ORD-1737), and 6923, the one the portal's own order
// screen shows, both on 9350108021 — the agent was asked to choose, and picked 182). Where accounts share a phone
// and some carry an Odoo partner, only those are offered; accounts with different numbers are untouched.
const odooOf = (r) => Number((r && (r.odoo_partner_id || r.odooPartnerId || (r.raw && r.raw.odoo_partner_id))) || 0);
const tenOf = (r) => String((r && (r.phone || r.mobile || (r.raw && (r.raw.phone || r.raw.mobile)))) || '').replace(/\D/g, '').slice(-10);
function oneOfTwins(rows) {
  const byPhone = new Map();
  for (const r of rows) {
    const p = tenOf(r);
    if (p.length === 10) byPhone.set(p, [...(byPhone.get(p) || []), r]);
  }
  const drop = new Set();
  for (const [p, same] of byPhone) {
    if (same.length < 2 || !same.some((r) => odooOf(r) > 0)) continue;
    for (const r of same) {
      if (odooOf(r) > 0) continue;
      drop.add(r);
      store.log('sales', `customer search: account ${r.id} (${r.name}) left out — ${p} is also account ${same.filter((x) => odooOf(x) > 0).map((x) => x.id).join(', ')}, the one linked to Odoo`);
    }
  }
  return drop.size ? rows.filter((r) => !drop.has(r)) : rows;
}

async function find(name, { phone } = {}) {
  const typed = await inEnglishLetters(String(name || '').trim());
  // The portal beside the list: an account opened after the list was read.
  const live = await salesOrder()
    .findCustomers(typed)
    .catch(() => ({ top: [] }));
  const ranked = rank(typed, { phone, extra: live.top || [] });
  const exact = ranked.filter((x) => x.exact);
  let shown;
  // AN EXACT NAME AND OTHERS JUST AS CLOSE ARE ALL SHOWN (founder, 13 Nov: "when he search customer ganga motor it show
  // only one customer but it has multiple"; live: "ganga motor" opened Ganga Motor #6376 by itself, while Ganga Motors
  // #169 reads the same). Only a name nothing else comes close to opens alone.
  if (exact.length) {
    const best = Math.min(1, Math.max(...exact.map((x) => x.score || 0)));
    shown = [...exact, ...ranked.filter((x) => !x.exact && (x.score || 0) >= best)];
  }
  else {
    const [a, b] = ranked;
    const clear = a && (a.remembered || (a.score >= CLEAR_SCORE && (!b || a.score - b.score >= CLEAR_GAP)));
    const picked = a && !clear ? await modelPicks(typed, ranked.slice(0, ASK_MODEL_ROWS)) : null;
    shown = picked || (clear ? [a] : ranked.filter((x) => x.score >= OFFER_SCORE));
    // EVERY NAME AS CLOSE AS THE BEST IS SHOWN (founder, 5 Dec: "if two or more customers have the same or similar
    // names, the bot should display all matching customer details"; "Prince Motor" reads the same as M/S Prince Motors
    // #352, Prince Motors #4192 and PRINCE MOTOR COMPANY #7004). The model's pick may narrow the rest, never these.
    // ...and a REMEMBERED pick no longer hides them (founder, 7 Dec; live, Ronak: "Prince Motor" opened #4192 alone
    // every time — he had picked it 11 times, so the pick counted as certain and the twins were never looked at). Judged
    // by the names alone, before the remembered / own / recent boosts; the remembered one stays first.
    const bestName = ranked.length ? Math.max(...ranked.map((x) => x.closeness || 0)) : 0;
    const twins = ranked.filter((x) => (x.closeness || 0) >= CLEAR_SCORE && bestName - (x.closeness || 0) < CLEAR_GAP);
    if (a && clear && twins.length > 1) shown = [a, ...twins.filter((x) => x !== a)];
    else if (a && !clear) shown = [...twins, ...shown.filter((x) => !twins.includes(x))];
  }
  shown = shown.slice(0, SHOW);
  // Their own customers first.
  const own = shown.filter((x) => isOwn(x.row, phone));
  const top = oneOfTwins([...own, ...shown.filter((x) => !own.includes(x))].map((x) => x.row));
  return { top, exact: exact.length > 0, hidden: live.hidden || [] };
}

// The same copy of the list, for a phone or GST number the portal did not answer.
function byKey({ phone, gst } = {}) {
  const t = ten(phone);
  const g = String(gst || '').trim().toUpperCase();
  return entries()
    .map((e) => e.row)
    .filter((r) => (t.length === 10 && ten(r.phone) === t) || (g && String(r.gst || '').toUpperCase() === g));
}

module.exports = { find, rank, remember, byKey, isOwn, _oneOfTwins: oneOfTwins, _reset: () => { index = null; picks = null; } };
