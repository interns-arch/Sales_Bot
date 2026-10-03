'use strict';
// A CREDIT NOTE ASKED FOR BY AN AGENT — approved, issued, and told back.
//
// Founder, 3 Oct: "Credit Note Request done by agent should be there which
// should come to prateek sir, arun sir, accounts Team."
//
//   agent:     "credit note request Kalra Motors"  -> a short form, one question
//              at a time: which bill, why, how much -> CNR-0007
//   bot ->     Prateek Sir, Arun Sir and the accounts team: the request
//   approver:  "OK CNR-0007" / "NO CNR-0007 <why>"   (Prateek Sir or Arun Sir)
//   accounts:  "done CNR-0007 <CN number>"           (after the OK, once issued in Odoo)
//   agent:     told at every step
//
// The bot decides nothing and issues nothing: it carries the request to the
// people who do, and the answer back. The credit note itself is made in Odoo
// by the accounts team, as always.
const config = require('../config');
const store = require('../store');
const chatState = require('./chatState');

const DAY = 24 * 60 * 60 * 1000;
const requests = chatState.slot('creditNotes', { maxAgeMs: 120 * DAY }); // id -> request
const byMessage = chatState.slot('creditNotes.byMessage', { maxAgeMs: 120 * DAY }); // wamid -> id
const forms = chatState.slot('creditNotes.forms'); // chatId -> form in progress
// A form left half-way stops catching the agent's messages after half an
// hour: by then "1689" is far more likely an order than this bill.
const FORM_MS = 30 * 60 * 1000;

// ---------------------------------------------------------------- who

const approvers = () => config.creditNoteApprovers || {};
const accounts = () => (config.payments && config.payments.accountants) || {};
function recipients() {
  const out = new Map();
  for (const [p, n] of Object.entries(approvers())) out.set(store.normPhone(p), { phone: store.normPhone(p), name: n, role: 'approver' });
  for (const [p, n] of Object.entries(accounts())) if (!out.has(store.normPhone(p))) out.set(store.normPhone(p), { phone: store.normPhone(p), name: n, role: 'accounts' });
  return [...out.values()];
}
const isApprover = (phone) => Object.keys(approvers()).map(store.normPhone).includes(store.normPhone(phone));
const isAccounts = (phone) => Object.keys(accounts()).map(store.normPhone).includes(store.normPhone(phone));
const nameOf = (phone) => {
  const p = store.normPhone(phone);
  const r = recipients().find((x) => x.phone === p);
  return (r && r.name) || p;
};

// ---------------------------------------------------------------- reading

// "credit note request", "CN chahiye Kalra ke liye", "credit note banana hai",
// "raise a credit note". Not "credit note bhejo/dikhao" — that is a customer's
// EXISTING credit notes, a lookup.
const CN_WORD = '(?:credit\\s*note|cn|c\\.n\\.)';
const ASK_RE = new RegExp(`\\b${CN_WORD}\\b[^\\n]{0,40}\\b(request|req|chahiye|chaiye|chahie|banana|banani|bana\\s*do|banao|bnao|dena|de\\s*do|dedo|issue|raise|create|lagana)\\b|\\b(request|raise|create|issue|banao|bana\\s*do|chahiye)\\b[^\\n]{0,20}\\b${CN_WORD}\\b`, 'i');
const looksLikeAsk = (text) => ASK_RE.test(String(text || ''));

const ID_RE = /\bCNR-(\d{3,})\b/i;
const idIn = (text) => {
  const m = String(text || '').match(ID_RE);
  return m ? 'CNR-' + m[1] : null;
};

// "OK CNR-0007", "approve", "NO CNR-0007 rate sahi tha", "done CNR-0007 CN/26-27/0412"
function readDecision(text) {
  const s = String(text || '').replace(ID_RE, ' ').trim();
  if (/^(ok|okay|approve|approved|haan|han|yes|theek\s*hai|thik\s*hai|kar\s*do|✅|👍)\b/i.test(s)) return { kind: 'ok' };
  const no = s.match(/^(no|nahi|nhi|reject|rejected|mat|na)\b[\s,:-]*(.*)$/i);
  if (no) return { kind: 'no', why: no[2].trim().slice(0, 200) || null };
  const done = s.match(/^(done|issued|ho\s*gaya|ho\s*gya|bana\s*diya|ban\s*gaya|kar\s*diya)\b[\s,:-]*(.*)$/i);
  if (done) return { kind: 'done', cnNumber: done[2].trim().slice(0, 60) || null };
  return null;
}

const REASONS = [
  ['return', 'Maal wapas (return)'],
  ['damaged', 'Damaged / defective'],
  ['short', 'Short supply'],
  ['rate', 'Rate difference'],
  ['scheme', 'Scheme / discount'],
  ['other', 'Other'],
];
function readReason(text) {
  const s = String(text || '').trim().toLowerCase();
  const n = parseInt(s, 10);
  if (n >= 1 && n <= REASONS.length && /^\d+\b/.test(s)) return { code: REASONS[n - 1][0], label: REASONS[n - 1][1], note: s.replace(/^\d+[\s.,-]*/, '').trim() || null };
  if (/return|wapas|vapas|wapis/.test(s)) return { code: 'return', label: REASONS[0][1], note: text };
  if (/damag|defect|tuta|toota|broken|kharab/.test(s)) return { code: 'damaged', label: REASONS[1][1], note: text };
  if (/short|kam\s*aaya|kam\s*mila|missing|nahi\s*aaya/.test(s)) return { code: 'short', label: REASONS[2][1], note: text };
  if (/rate|price|mrp|bhav/.test(s)) return { code: 'rate', label: REASONS[3][1], note: text };
  if (/scheme|discount|disc/.test(s)) return { code: 'scheme', label: REASONS[4][1], note: text };
  return s ? { code: 'other', label: REASONS[5][1], note: text } : null;
}

// ---------------------------------------------------------------- the form

const STEPS = ['customer', 'bill', 'reason', 'amount', 'confirm'];

function formFor(chatId) {
  const f = forms.get(chatId);
  return f && Date.now() - (f.at || 0) < FORM_MS ? f : null;
}
function saveForm(chatId, f) {
  forms.set(chatId, { ...f, at: Date.now() });
}
function dropForm(chatId) {
  forms.delete(chatId);
}

function question(step, t) {
  if (step === 'customer') return t('Credit note for which customer? Send their name or number.', 'Credit note kis customer ka? Naam ya number bhejiye.');
  if (step === 'bill') return t('Which bill or order is it against? (order no. / bill no., or "skip")', 'Kis bill ya order ka? (order no. / bill no., ya "skip")');
  if (step === 'reason') return t('Why?\n' + REASONS.map((r, i) => `${i + 1}. ${r[1]}`).join('\n') + '\n(the number, or in your words)', 'Wajah?\n' + REASONS.map((r, i) => `${i + 1}. ${r[1]}`).join('\n') + '\n(number bhejiye, ya apne shabdon mein)');
  if (step === 'amount') return t('How much, or which parts? (e.g. "Rs 2,400" or "16510M65L10 x2")', 'Kitne ka, ya kaunse parts? (jaise "Rs 2,400" ya "16510M65L10 x2")');
  return '';
}

function summary(f, t) {
  return [
    t('Credit note request:', 'Credit note request:'),
    `• ${t('Customer', 'Customer')}: ${f.customer.name}${f.customer.phone ? ' (+' + f.customer.phone + ')' : ''}${f.customer.found === false ? t(' — not found on the portal', ' — portal pe nahi mila') : ''}`,
    `• ${t('Bill / order', 'Bill / order')}: ${f.bill || '-'}`,
    `• ${t('Reason', 'Wajah')}: ${f.reason.label}${f.reason.note && f.reason.code === 'other' ? ' — ' + f.reason.note : ''}`,
    `• ${t('Amount / parts', 'Amount / parts')}: ${f.amount}`,
  ].join('\n');
}

// ---------------------------------------------------------------- the record

function file(f, agent) {
  const id = 'CNR-' + String(store.nextSeq('cnr')).padStart(4, '0');
  const req = {
    id,
    at: Date.now(),
    status: 'requested',
    agent, // { phone, name, chatId }
    customer: f.customer,
    bill: f.bill || null,
    reason: f.reason,
    amount: f.amount,
    sentTo: [],
    pendingTo: [],
    log: [{ at: Date.now(), event: 'requested', by: agent.name || agent.phone }],
  };
  requests.set(id, req);
  store.log('cn', `${id} requested by ${agent.name || agent.phone} for ${f.customer.name}: ${f.reason.label}, ${f.amount}`);
  return req;
}
const get = (id) => requests.get(String(id || '').toUpperCase()) || null;
function put(req) {
  requests.set(req.id, req);
}
const all = () => [...requests.entries()].map(([, v]) => v).filter(Boolean);
const noteMessage = (wamid, id) => {
  if (wamid && typeof wamid === 'string') byMessage.set(wamid, id);
};
const forMessage = (wamid) => (wamid && byMessage.get(wamid)) || null;

// What Prateek Sir, Arun Sir and the accounts team read.
function requestText(req) {
  const c = req.customer;
  let agentLine = '';
  try {
    const mapped = c.accountId ? require('./agentMap').forAccount(c.accountId) : null;
    if (mapped && mapped.agent) agentLine = `Customer's agent (portal): ${mapped.agent}`;
  } catch (_) {
    agentLine = '';
  }
  return [
    `🧾 *Credit note request* — ${req.id}`,
    `Asked by: ${req.agent.name || '+' + req.agent.phone}`,
    `Customer: ${c.name}${c.phone ? ' (+' + c.phone + ')' : ''}${c.found === false ? ' — not found on the portal' : ''}`,
    agentLine || null,
    `Bill / order: ${req.bill || '-'}`,
    `Reason: ${req.reason.label}${req.reason.note && req.reason.code === 'other' ? ' — ' + req.reason.note : ''}`,
    `Amount / parts: ${req.amount}`,
    '',
    `Prateek Sir / Arun Sir: reply *OK ${req.id}* to approve, or *NO ${req.id} <reason>*.`,
    `Accounts: once approved and made in Odoo, reply *done ${req.id} <CN number>*.`,
  ]
    .filter((l) => l !== null)
    .join('\n');
}

module.exports = {
  looksLikeAsk,
  idIn,
  readDecision,
  readReason,
  REASONS,
  STEPS,
  formFor,
  saveForm,
  dropForm,
  question,
  summary,
  file,
  get,
  put,
  all,
  noteMessage,
  forMessage,
  requestText,
  recipients,
  isApprover,
  isAccounts,
  nameOf,
};
