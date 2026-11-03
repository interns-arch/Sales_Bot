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
    [MANAGEMENT, [loss.approvers, c.approvers, c.accountApprovers, c.selfAccountApprovers, c.accountDecisionNotify, c.discountApprovers, c.discountSetupNotify, config.pendencyReportTo, config.outstandingReportTo, config.creditNoteApprovers]],
    [FINANCE, [pay.accountants, config.creditNoteAccounts]],
    [WAREHOUSE, [config.creditNoteWarehouse, config.creditNoteMansarovar]],
    [ACCOUNTS, [c.team, c.accountCreatedTeam, c.mrpTeam]],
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
  // Spoken of, titled.
  s = s.replace(new RegExp(`\\b${NAME}\\s+${TITLE}\\b`, 'gi'), (all, name, at, whole) => (GREETING.test(whole.slice(0, at)) ? all : deptOf(name) || all));
  // The two heads with no title: "Prateek se confirm". "Main Prateek" stays.
  s = s.replace(/\b(?:Prateek|Arun)(?=\s+(?:se|ko|ne)\b)/gi, MANAGEMENT);
  // A full name, title or not.
  for (const [n, d] of names) if (n.includes(' ')) s = s.replace(new RegExp(`\\b${esc(n).replace(/ /g, '\\s+')}\\b`, 'gi'), d);
  return s;
}

// Who reads it: a chat or number we send to. Ours keep the names.
function isOurs(to) {
  const id = String(to || '');
  if (/^(wag|sbg)-|@whapi|@sensibot|@g\.us/.test(id)) {
    const g = id.replace(/^(wag|sbg)-/, '').replace(/@.*$/, '').replace(/\D/g, '');
    return (config.internalGroups || []).includes(g) || g === String((config.payments || {}).collectionGroup || '');
  }
  const ten = digitsOf(id.split('@')[0]);
  if (ten.length !== 10) return false;
  return known().numbers.has(ten) || require('./groupCustomer').isStaffNumber(ten);
}

const forReader = (text, to) => (isOurs(to) ? text : toDepartments(text));

module.exports = { forReader, toDepartments, isOurs, _reset: () => { built = null; } };
