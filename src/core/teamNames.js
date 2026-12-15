'use strict';
// OUR PEOPLE'S NAMES STAY WITH US (founder, 3 Nov: "bot never say prateek sir se puch karke
// bta rha hu also bot never tell internal team name say according to their department like
// finance, management"; live, a week: "Prateek Sir se confirm kar raha hoon", "⏳ 4 with
// Prateek Sir", "Ronak ji aapse baat karenge"). A customer or a customer's group hears the
// department. Our own people, our own groups: as written. The last step before sending, so
// it holds for fixed texts and the model's words alike (cloudTransport). "Main Prateek" is
// the bot's own name, and a bare first name may be anyone: only "<name> Sir/ji" goes.
const config = require('../config');

const MANAGEMENT = 'Management';
const FINANCE = 'Finance';
const WAREHOUSE = 'Warehouse';
const ACCOUNTS = 'Accounts Team';
const SALES = 'Sales Team';
const TITLE = '(?:Sir\\s*ji|Sir|ji|Sahab|Saab)';

const TTL_MS = 5 * 60 * 1000;
let built = null;

const digitsOf = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const plain = (n) => String(n || '').replace(new RegExp(`\\s+${TITLE}\\s*$`, 'i'), '').trim();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function people() {
  const c = config.creation || {};
  const pay = config.payments || {};
  const loss = config.lossBilling || {};
  // First match wins: someone in two lists goes by the first.
  const groups = [
    [MANAGEMENT, [loss.approvers, (() => { try { return require('./approvalRoutes').people(); } catch (_) { return {}; } })(), c.approvers, c.accountApprovers, c.selfAccountApprovers, c.accountDecisionNotify, c.discountApprovers, c.discountSetupNotify, config.pendencyReportTo, config.outstandingReportTo, config.creditNoteApprovers]],
    [FINANCE, [pay.accountants, config.creditNoteAccounts]],
    [WAREHOUSE, [config.creditNoteWarehouse, config.creditNoteMansarovar]],
    [ACCOUNTS, [c.team, c.accountCreatedTeam, (() => { try { return require('./approvalRoutes').tezTeam(); } catch (_) { return {}; } })(), c.mrpTeam]],
  ];
  const names = new Map([['prateek', MANAGEMENT], ['arun', MANAGEMENT]]);
  const numbers = new Set();
  const add = (name, dept) => {
    const n = plain(name).toLowerCase().replace(/\s+/g, ' ');
    if (!/^[a-z]/.test(n)) return;
    if (!names.has(n)) names.set(n, dept);
    const first = n.split(' ')[0];
    if (first.length > 2 && !names.has(first)) names.set(first, dept);
  };
  for (const [dept, maps] of groups) {
    for (const m of maps) {
      for (const [phone, name] of Object.entries(m || {})) {
        numbers.add(digitsOf(phone));
        add(name, dept);
      }
    }
  }
  try {
    const fromLogin = require('./staffDirectory')._nameFromUsername;
    for (const a of require('./salesAgents').list()) add(a.name || fromLogin(a.username), SALES);
  } catch (_) {
    /* the settings' names still hold */
  }
  return { names, numbers };
}

function known() {
  if (!built || Date.now() - built.at > TTL_MS) built = { at: Date.now(), ...people() };
  return built;
}

const GREETING = /(?:namaste|namaskar|hello|hii?|hey|dear|welcome)[\s,]*$/i;

function toDepartments(text) {
  if (typeof text !== 'string' || !text) return text;
  const { names } = known();
  const alt = [...names.keys()].sort((a, b) => b.length - a.length).map((n) => esc(n).replace(/ /g, '\\s+')).join('|');
  const deptOf = (name) => names.get(name.toLowerCase().replace(/\s+/g, ' '));
  const NAME = `(${alt})`;
  let s = text;
  // Spoken to ("Ronak ji, cart khali hai"; "Kitne piece, Arun ji?"): the name goes.
  s = s.replace(new RegExp(`^${NAME}\\s+${TITLE}\\s*[,!:]\\s*(\\S)`, 'gim'), (_, __, next) => next.toUpperCase());
  s = s.replace(new RegExp(`,\\s*${NAME}\\s+${TITLE}(?=\\s*[?!.]|\\s*$)`, 'gim'), '');
  // Spoken to mid-sentence ("Batayiye Nirmal ji, kya karna hai?", "Ji Nirmal ji, note kar liya"): the name goes, never a
  // department in its place (founder, 13 Nov, "Fix all"; live, Future Force: Nirmal was called "Accounts Team").
  s = s.replace(new RegExp(`[ \\t]*\\b${NAME}\\s+${TITLE}(?=\\s*[,!?])`, 'gi'), (all, name, at, whole) => (GREETING.test(whole.slice(0, at)) ? all : ''));
  // Spoken of, titled.
  s = s.replace(new RegExp(`\\b${NAME}\\s+${TITLE}\\b`, 'gi'), (all, name, at, whole) => (GREETING.test(whole.slice(0, at)) ? all : deptOf(name) || all));
  // The two heads with no title: "Prateek se confirm". "Main Prateek" stays.
  s = s.replace(/\b(?:Prateek|Arun)(?=\s+(?:se|ko|ne)\b)/gi, MANAGEMENT);
  // A full name, title or not.
  for (const [n, d] of names) if (n.includes(' ')) s = s.replace(new RegExp(`\\b${esc(n).replace(/ /g, '\\s+')}\\b`, 'gi'), d);
  return s;
}

// OUR COST AND THE LOSS STAY WITH US TOO (founder, 20 Oct; live, 3 Nov, Kalra Motor group: "Advance
// order cost se kam pe hai, isliye loss billing approval ke liye bhej diya"; 29 Oct, Bansal: "Dealer
// Portal pe loss billing approve ho gaya"). The texts that speak of it say something else to a
// customer; this is the last step, for whatever still gets here: one line about it, and the whole
// message goes for a plain one.
const COST_TALK =
  /cost\s+se\s+(?:\w+\s+)?(?:kam|neeche)|below\s+(?:our\s+)?cost|(?:hamari|our)\s+cost|loss[\s-]*bill|company\s+ko\s+loss|company\s+makes\s+a\s+loss|purchase\s+(?:price|rate|cost)|finance\s+department\s+se\s+approval|approval\s+from\s+the\s+finance/i;

function withoutCost(text, to) {
  if (typeof text !== 'string' || !COST_TALK.test(text)) return text;
  require('../store').log('names', `${to}: a message about our cost stopped: "${text.slice(0, 80)}"`);
  return require('./lang').for(to)('Your order is with our team for a final check — you will hear here as soon as it is done.', 'Aapka order hamari team ke paas final check mein hai — hote hi yahin bata denge.');
}

// Does it speak to one of our people by name ("Dinesh Ji, please confirm")?
function namesOurPerson(text) {
  const { names } = known();
  const alt = [...names.keys()].sort((a, b) => b.length - a.length).map((n) => esc(n).replace(/ /g, '\\s+')).join('|');
  return new RegExp(`\\b(${alt})\\s+${TITLE}\\b`, 'i').test(String(text || ''));
}

// WHAT A CUSTOMER NEVER READS (founder's report, 3 Nov): our enquiry numbers (Kalra group:
// "(INQ-MW0EHS3N-ADV)"), and a word the model put in front of a fixed text (Car Place:
// "STAY: ⚠️ ... ka order pehle se hai").
const tidied = (text) => (typeof text !== 'string' ? text : text.replace(/\s*\(INQ-[A-Z0-9-]+\)/g, '').replace(/\s*\bINQ-[A-Z0-9]+(?:-[A-Z0-9]+)*\b/g, '').replace(/^[A-Z]{3,10}:\s*(?=⚠️)/u, ''));

// Who reads it: a chat or number we send to. Ours keep the names.
function isOurs(to) {
  const id = String(to || '');
  if (/^(wag|sbg)-|@whapi|@sensibot|@g\.us/.test(id)) {
    const g = id.replace(/^(wag|sbg)-/, '').replace(/@.*$/, '').replace(/\D/g, '');
    return (config.internalGroups || []).includes(g) || g === String((config.payments || {}).collectionGroup || '');
  }
  const ten = digitsOf(id.split('@')[0]);
  if (ten.length !== 10) return false;
  return known().numbers.has(ten) || (config.adminNumbers || []).some((p) => digitsOf(p) === ten) || require('./groupCustomer').isStaffNumber(ten);
}

// THE PORTAL IS OURS, NOT THE CUSTOMER'S (founder, 15 Oct: a customer never hears of the portal; 7 Dec, Anil Trading Impex
// review: "portal" still reached customer groups — "Similar part no. found — not on the portal as written", "portal par
// clutch set nahi mila"). Texts written for our team say "portal"; a customer reads "system".
function withoutBackend(text) {
  if (typeof text !== 'string') return text;
  return text.replace(/\b(?:dealer\s*)?(portal)\b/gi, (all, word) => (word[0] === 'P' ? 'System' : 'system'));
}

// OUR ACCOUNT CARD NEVER REACHES A CUSTOMER (founder, 11 Dec: "why bot msg reply is not look like we fix the msg
// card"; live, Vinod Automobile Reg's group, 12:22 and 12:39: "Home branch", "Agent: Accounts Team", "Credit control:
// ✅ clear", "Discount: all MARUTI parts 15%" — 7 Dec's short card (core/salesOrder customerCard) is skipped when the
// reply is written from the card the model has seen). At send time, whoever wrote it: a message that carries the card
// keeps who the account is (name, GST, phone, place) and loses our lines. A part's "Discount: 15% → Rate" stays.
const CARD_MARK = /^(?:Home branch|Agent|(?:⚠️ )?Credit control): /m;
const OUR_LINE = /^(?:Contact|Home branch|Agent|Credit limit|Credit days|Due balance|(?:⚠️ )?Credit control): |^Discount: (?!\d+(?:\.\d+)?% →)/;
function withoutAccountCard(text, to) {
  if (typeof text !== 'string' || !CARD_MARK.test(text)) return text;
  const out = [];
  let under = false; // the "• …" reasons and cheques listed under a credit-control line
  for (const line of text.split('\n')) {
    if (OUR_LINE.test(line)) {
      under = /Credit control: /.test(line);
      continue;
    }
    if (under && /^• /.test(line)) continue;
    under = false;
    out.push(line);
  }
  require('../store').log('names', `${to}: our account card's lines taken out of a message to the customer`);
  return out.join('\n');
}

const forReader = (text, to) => (isOurs(to) ? text : withoutCost(withoutBackend(tidied(toDepartments(withoutAccountCard(text, to)))), to));

module.exports = { forReader, withoutAccountCard, toDepartments, namesOurPerson, tidied, isOurs, COST_TALK, withoutBackend, _reset: () => { built = null; } };
