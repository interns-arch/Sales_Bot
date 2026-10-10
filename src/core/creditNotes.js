'use strict';
// A CREDIT NOTE ASKED FOR BY AN AGENT — issued, and told back.
//
// Founder, 3 Oct: "Credit Note Request done by agent should be there"; 5 Oct:
// in any form (a voice note, one message), to the warehouse and the accounts
// team — and "don't send to Prateek Sir, Arun Sir credit note".
//
//   agent:     "credit note request Kalra Motors"  -> a short form, one question
//              at a time: which bill, why, how much -> CNR-0007
//              or the whole request in one message, or a voice note
//   bot ->     the accounts team (Anurag, Sunny) and the warehouse (Thakur Das,
//              Rahul Sinha): the report and the request as made
//   accounts:  "done CNR-0007 <CN number>"           (once issued in Odoo)
//   agent:     told at every step
//   CREDIT_NOTE_APPROVERS, when set, brings back an "OK CNR-0007" / "NO
//   CNR-0007 <why>" before accounts may mark it done.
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
const forms = chatState.slot('creditNotes.forms', { maxAgeMs: 7 * DAY }); // chatId -> form in progress
// A form left half-way stops catching the agent's messages after half an
// hour: by then "1689" is far more likely an order than this bill.
// Kept until the agent cancels it or it is finished (founder, 5 Oct: "when bot in customer
// creation or any other process dont loose context until it agent cancel or
// process complete") — a week, not hours.
const FORM_MS = 7 * DAY;

// ---------------------------------------------------------------- who

const approvers = () => config.creditNoteApprovers || {};
// An OK is needed before accounts make it only when somebody is set to give it.
const needsApproval = () => Object.keys(approvers()).length > 0;
// The accounts team: the payment accountants (Anurag) and CREDIT_NOTE_ACCOUNTS
// (Sunny). The warehouse (Thakur Das, Rahul Sinha) is told of every request —
// the goods come back to them — but decides nothing (founder, 5 Oct: "this
// note send to warehouse person (Thakur Das, Rahul sinha) and account team
// (Anurag, Sunny)").
const accounts = () => ({ ...((config.payments && config.payments.accountants) || {}), ...(config.creditNoteAccounts || {}) });
const warehouse = () => config.creditNoteWarehouse || {};
// req (or the form): a Mansarovar customer's request also goes to the
// Mansarovar team (config.creditNoteMansarovar), told like the warehouse.
const MANSAROVAR = 1078;
function recipients(req = null) {
  const out = new Map();
  const add = (o, role) => {
    for (const [p, n] of Object.entries(o)) if (!out.has(store.normPhone(p))) out.set(store.normPhone(p), { phone: store.normPhone(p), name: n, role });
  };
  add(approvers(), 'approver');
  add(accounts(), 'accounts');
  add(warehouse(), 'warehouse');
  if (req && req.customer && Number(req.customer.homeBranch) === MANSAROVAR) add(config.creditNoteMansarovar || {}, 'branch');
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
// A VOICE NOTE about a credit note: what speech-to-text makes of "credit
// note" ("credit not", "creditnote", "क्रेडिट नोट"). Spoken, the request word
// is often missing ("Kalra Motors ka credit note, do piece toot ke aaye").
const SPOKEN_RE = /\b(credit\s*-?\s*notes?|creditnotes?|credit\s*not|c\s*n\s*request)\b|क्रेडिट\s*नोट/i;
const mentionsCreditNote = (text) => SPOKEN_RE.test(String(text || '')) || looksLikeAsk(text);

// What is left of a request once its trigger words and the customer's number
// are taken out. "credit note request Kalra" leaves a name (the step-by-step
// form follows); "credit note request Kalra 2 piece toote aaye bill 1689 Rs
// 900" leaves the request itself, filed as the agent wrote it.
const TRIGGER_WORDS = /\b(credit\s*-?\s*notes?|creditnotes?|credit\s*not|cn|c\.n\.|request|req|chahiye|chaiye|chahie|banana|banani|bana\s*do|banao|bnao|dena|de\s*do|dedo|issue|raise|create|lagana|karna|karni|hai|h|please|pls|sir|ji)\b/gi;
function detailOf(text) {
  return String(text || '')
    .replace(/(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}/g, ' ')
    .replace(TRIGGER_WORDS, ' ')
    .replace(/[^\p{L}\p{N}&.,/\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
// More than a name: a number (bill, amount, quantity), a reason, or five words.
const REASON_WORDS = /\b(return|wapas|vapas|wapis|damag\w*|defect\w*|tut\w*|toot\w*|broken|kharab|short|kam|missing|rate|price|mrp|bhav|scheme|discount|galat|wrong|piece|pcs|pc|bill|invoice|amount|rs|rupees?)\b/i;
const hasDetail = (text) => {
  const d = detailOf(text);
  return /\d/.test(d) || REASON_WORDS.test(d) || d.split(/\s+/).filter(Boolean).length >= 5;
};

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
  if (f.mode === 'free') {
    return [
      t('Credit note request:', 'Credit note request:'),
      `• Customer: ${f.customer.name}${f.customer.phone ? ' (+' + f.customer.phone + ')' : ''}${f.customer.found === false ? t(' — not found on the portal', ' — portal pe nahi mila') : ''}`,
      f.voice
        ? t(`• Your voice note goes as it is${f.transcript ? ' — it says: "' + f.transcript.slice(0, 300) + '"' : ''}`, `• Aapka voice note waise hi jayega${f.transcript ? ' — usmein hai: "' + f.transcript.slice(0, 300) + '"' : ''}`)
        : t(`• Your request, as you wrote it: "${String(f.request || '').slice(0, 400)}"`, `• Aapki request, jaise likhi: "${String(f.request || '').slice(0, 400)}"`),
    ].join('\n');
  }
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
    reason: f.reason || null,
    amount: f.amount || null,
    // A request sent as one message or a voice note (founder, 5 Oct: "agent
    // credit note request can be send by in any form voice note, text"):
    // their exact words, or the recording itself and what it says. The
    // recording is kept only until everyone has been sent it.
    request: f.request || null,
    transcript: f.transcript || null,
    hasVoice: Boolean(f.voice),
    voice: f.voice || null,
    sentTo: [],
    pendingTo: [],
    log: [{ at: Date.now(), event: 'requested', by: agent.name || agent.phone }],
  };
  requests.set(id, req);
  store.log('cn', `${id} requested by ${agent.name || agent.phone} for ${f.customer.name}: ${f.reason ? f.reason.label + ', ' + f.amount : f.voice ? 'voice note' : '"' + String(f.request || '').slice(0, 80) + '"'}`);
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

// What the accounts team and the warehouse (and any approver) read: the
// report — which customer, which agent asked — and the request exactly as the
// agent made it. A voice note follows this message as it was recorded.
function requestText(req, role = null) {
  const c = req.customer;
  let agentLine = '';
  try {
    const mapped = c.accountId ? require('./agentMap').forAccount(c.accountId) : null;
    if (mapped && mapped.agent) agentLine = `Customer's agent (portal): ${mapped.agent}`;
  } catch (_) {
    agentLine = '';
  }
  const when = new Date(req.at || Date.now()).toLocaleString('en-IN', { timeZone: config.tz || 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  const asked = req.reason
    ? [
        `Bill / order: ${req.bill || '-'}`,
        `Reason: ${req.reason.label}${req.reason.note && req.reason.code === 'other' ? ' — ' + req.reason.note : ''}`,
        `Amount / parts: ${req.amount}`,
      ]
    : req.hasVoice
      ? ['*Request:* voice note from the agent — next message ⬇️', req.transcript ? `(What it says: "${String(req.transcript).slice(0, 600)}")` : '(It could not be transcribed — please listen to it.)']
      : [`*Request (agent's own words):*`, `"${String(req.request || '').slice(0, 1200)}"`];
  const action =
    role === 'warehouse' || role === 'branch'
      ? ['', 'For your information — the goods for this credit note may come back to the warehouse.' + (role === 'branch' ? ' (Home branch: Mansarovar.)' : '')]
      : role === 'accounts'
        ? ['', needsApproval() ? `Once it is approved (OK ${req.id}) and made in Odoo, reply *done ${req.id} <CN number>*.` : `Make it in Odoo, then reply *done ${req.id} <CN number>*.`]
        : role === 'approver'
          ? ['', `Reply *OK ${req.id}* to approve, or *NO ${req.id} <reason>*.`]
          : needsApproval()
            ? ['', `Approver: reply *OK ${req.id}* or *NO ${req.id} <reason>*.`, `Accounts: once approved and made in Odoo, reply *done ${req.id} <CN number>*.`]
            : ['', `Accounts: make it in Odoo, then reply *done ${req.id} <CN number>*.`];
  return [
    `🧾 *Credit note request* — ${req.id}`,
    `Customer: *${c.name}*${c.phone ? ' (+' + c.phone + ')' : ''}${c.found === false ? ' — not found on the portal' : ''}`,
    agentLine || null,
    `Requested by agent: ${req.agent.name || '+' + req.agent.phone}${req.agent.name ? ' (+' + req.agent.phone + ')' : ''}`,
    `When: ${when}`,
    '',
    ...asked,
    ...action,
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
  mentionsCreditNote,
  detailOf,
  hasDetail,
  recipients,
  needsApproval,
  isApprover,
  isAccounts,
  nameOf,
};
