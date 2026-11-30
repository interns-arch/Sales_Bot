'use strict';
// PAYMENT BEFORE A NEW ORDER (founder, 25 Sep).
//
// A customer who still owes money is not given a new order until it is
// settled:
//   1. At the order's "yes", the due balance is read from the portal (it is
//      Odoo's receivable, live). Rs 1 or more: the order is HELD, and the
//      customer is told the exact amount and sent a payment QR.
//   2. They say they have paid: the accountant (Anurag) is asked to check —
//      "OK PAY-… <amount received>" or "NO PAY-…". He records the receipt on
//      the portal/Odoo himself.
//   3. On his OK the balance is read again. Under Rs 1: the customer is told
//      it is settled and the held order goes on — to the Sales Heads for
//      approval. Still due: the customer is told what is left, with a QR for
//      that, and the accountant is told the portal still shows it.
//
// A request, by id:
//   { id, chatId, phone, customer, buyerId, due, orderId, status:
//     'waiting' | 'checking' | 'settled', received: [{ amount, by, at }], at }
const config = require('../config');
const store = require('../store');
const chatState = require('./chatState');

// Kept 30 days, not the day every chat slot gets: an order held on a payment
// waits until the customer pays (30 Sep: after 24 h "OK PAY-…" was "not found"
// and the held order was never released).
const requests = chatState.slot('payments.requests', { maxAgeMs: 30 * 24 * 60 * 60 * 1000 });

const isAccountant = (phone) => Boolean((config.payments.accountants || {})[store.normPhone(phone)]);
const accountantName = (phone) => (config.payments.accountants || {})[store.normPhone(phone)] || store.normPhone(phone);
const money = (v) => 'Rs.' + Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const round2 = (v) => Math.round(Number(v || 0) * 100) / 100;

// What this customer owes, from the portal's account row (its balance is
// Odoo's receivable, read live). -> { due, live } or null when it cannot be
// read — and an unreadable balance never blocks an order.
async function dueOf(customer) {
  if (!customer || !customer.buyerId) return null;
  const portal = require('../integrations/dealerPortal');
  let rows = [];
  try {
    rows = customer.name ? await portal.searchAccounts(customer.name) : [];
  } catch (e) {
    store.log('payments', 'balance of ' + customer.name + ' could not be read: ' + String((e && e.message) || e).slice(0, 80));
    return null;
  }
  const row = rows.find((r) => Number(r.id) === Number(customer.buyerId));
  if (!row || row.balance === undefined || row.balance === null) return null;
  // A CHEQUE THEY GAVE COUNTS AS PAID ONCE RECEIVED (founder, 29 Sep): the
  // balance is Odoo's and has not taken it off yet (core/cheques). Read fresh
  // - an accountant's OK re-reads this to see whether it is settled.
  const pos = await require('./cheques')
    .positionOf(customer.buyerId, { fresh: true })
    .catch(() => null);
  const cheque = pos ? pos.chequeAmount : 0;
  return {
    due: round2(Math.max(0, Number(row.balance) - cheque)),
    owed: round2(row.balance),
    chequeAmount: cheque,
    cheques: pos ? pos.cheques : [],
    live: row.balance_is_live !== false,
  };
}

const settled = (due) => !(Number(due) >= (config.payments.settledBelow || 1));

// THE DUE, SPELT OUT (founder, 29 Sep): the total, each cheque they gave that
// is not in Odoo yet, and what is still to pay - for the agent and the
// customer alike, whenever an order waits on it. `d` is dueOf()'s answer.
function breakdown(d, t) {
  if (!d) return '';
  const cheques = d.cheques || [];
  if (!cheques.length || !d.chequeAmount) return t(`Due: ${money(d.due)}`, `Baaki: ${money(d.due)}`);
  const one = (c) =>
    [c.number ? 'no. ' + c.number : null, money(c.amount), c.date ? new Date(c.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : null, c.status]
      .filter(Boolean)
      .join(' · ');
  return [
    t(`Total due: ${money(d.owed)}`, `Total baaki: ${money(d.owed)}`),
    t(`Cheque received: ${money(d.chequeAmount)}`, `Cheque mila: ${money(d.chequeAmount)}`) + (cheques.length === 1 ? ` (${one(cheques[0])})` : ''),
    ...(cheques.length > 1 ? cheques.map((c) => '  • ' + one(c)) : []),
    settled(d.due) ? t('Still to pay: nil — the cheque covers it', 'Abhi dena hai: kuch nahi — cheque se pura ho gaya') : t(`Still to pay: ${money(d.due)}`, `Abhi dena hai: ${money(d.due)}`),
  ].join('\n');
}

function newId() {
  let id;
  do id = 'PAY-' + Math.random().toString(36).slice(2, 6).toUpperCase();
  while (requests.get(id));
  return id;
}

// The open request for this chat, if there is one.
function forChat(chatId) {
  for (const r of requests.values()) if (r.chatId === chatId && r.status !== 'settled') return r;
  return null;
}
// The open request holding an order for this account, whoever's chat it was opened in: a
// payment from any chat clears it (live, 2 Nov: an agent's order, the customer pays).
function forBuyer(buyerId) {
  for (const r of requests.values()) if (r.orderId && Number(r.buyerId) === Number(buyerId) && r.status !== 'settled') return r;
  return null;
}
const find = (id) => requests.get(String(id || '').toUpperCase()) || null;

// THE SAME TRANSACTION SENT TWICE (founder, 14 Nov: one Navi UPI Rs 2,000, ref 006727567094, went to the collection
// group as PAY-J0LF for Ashish Motor, approved, and the next day as PAY-2YSF for Sapna Motors). Every UPI ref /
// cheque no. read off a photo is kept on its request (req.refs); a later photo with the same number names the
// earlier one. Same kind, and the amounts must not differ when both were read (two banks' cheque 000123 are not one).
const refKey = (n) => String(n || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function noteRef(req, ocr) {
  // Every payment in the photo (ai.readPaymentPhoto items, 17 Nov).
  if (ocr && Array.isArray(ocr.items) && ocr.items.length > 1) {
    for (const x of ocr.items) noteRef(req, { ...x, items: null });
    return;
  }
  const k = refKey(ocr && ocr.number);
  if (k.length < 6) return;
  req.refs = req.refs || [];
  if (!req.refs.some((x) => x.key === k)) req.refs.push({ key: k, kind: (ocr && ocr.kind) || null, amount: ocr && ocr.amount != null ? Number(ocr.amount) : null, at: Date.now() });
}
// The images it was sent with (their hashes, core/paymentDupes): the same photo again is the same payment.
function noteHashes(req, hashes) {
  if (!hashes || !hashes.length) return;
  req.hashes = [...new Set([...(req.hashes || []), ...hashes])].slice(-20);
}
function sameRef(ocr, exceptId) {
  const k = refKey(ocr && ocr.number);
  if (k.length < 6) return null;
  const amt = ocr && ocr.amount != null ? Number(ocr.amount) : null;
  let hit = null;
  for (const r of requests.values()) {
    if (r.id === exceptId) continue;
    const seen = [...(r.refs || []), ...(r.ocr && r.ocr.number ? [{ key: refKey(r.ocr.number), kind: r.ocr.kind || null, amount: r.ocr.amount != null ? Number(r.ocr.amount) : null, at: r.shotAt || r.at }] : [])];
    const m = seen.find((x) => x.key === k && (!x.kind || !ocr.kind || x.kind === ocr.kind) && !(x.amount != null && amt != null && Math.abs(x.amount - amt) >= 1));
    if (m && (!hit || (m.at || 0) < (hit.when || 0))) hit = { req: r, when: m.at || r.shotAt || r.at };
  }
  return hit;
}
// The warning line for the collection group: which request had it, for whom, when, and where it stands.
function repeatLine(hit, number) {
  if (!hit) return null;
  const r = hit.req;
  const state = r.status === 'settled' || (r.received || []).length ? 'already approved' : r.status === 'checking' ? 'still waiting for Approve / Reject' : 'rejected (nothing came in)';
  const day = new Date(hit.when || r.at || Date.now()).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
  return `⚠️ *Same transaction no. ${number} was already sent* — ${r.id} · ${r.customer || 'customer not named'} · ${day} · ${state}. Check before approving.`;
}
function save(req) {
  req.at = req.at || Date.now();
  requests.set(req.id, req);
  return req;
}
// `fresh`: a request of its own even if one is open on this chat (a staff
// group carries many customers' payments).
function open({ chatId, phone, customer, buyerId, due, orderId, fresh = false }) {
  const was = fresh ? null : forChat(chatId);
  if (was) {
    Object.assign(was, { due, orderId: orderId || was.orderId, customer: customer || was.customer, buyerId: buyerId || was.buyerId });
    return save(was);
  }
  return save({ id: newId(), chatId, phone, customer, buyerId, due, orderId: orderId || null, status: 'waiting', received: [], at: Date.now() });
}

// The payment QR: UPI for the exact amount when a UPI id is set, else the
// fixed image. -> { buffer, mime } or null when neither is configured.
async function qr(amount, note) {
  const p = config.payments;
  if (p.upiId) {
    const url =
      'upi://pay?pa=' + encodeURIComponent(p.upiId) +
      '&pn=' + encodeURIComponent(p.upiName || 'Cartrends') +
      (amount > 0 ? '&am=' + encodeURIComponent(round2(amount).toFixed(2)) : '') +
      '&cu=INR' +
      (note ? '&tn=' + encodeURIComponent(String(note).slice(0, 60)) : '');
    const buffer = await require('qrcode').toBuffer(url, { type: 'png', width: 512, margin: 2 });
    return { buffer, mime: 'image/png', upi: url };
  }
  if (p.qrImage) {
    try {
      const fs = require('fs');
      const path = require('path');
      const file = path.isAbsolute(p.qrImage) ? p.qrImage : path.join(config.sharedDir, p.qrImage);
      const buffer = fs.readFileSync(file);
      return { buffer, mime: /\.png$/i.test(file) ? 'image/png' : 'image/jpeg' };
    } catch (e) {
      store.log('payments', 'payment QR image not readable: ' + String((e && e.message) || e).slice(0, 80));
    }
  }
  return null;
}

// What the accountant reads.
// The photo of our bank details. -> { buffer, mime } or null when there is none.
function bankPhoto() {
  const name = config.payments.bankImage;
  if (!name) return null;
  try {
    const path = require('path');
    const file = path.isAbsolute(name) ? name : path.join(config.sharedDir, name);
    return { buffer: require('fs').readFileSync(file), mime: /.png$/i.test(file) ? 'image/png' : 'image/jpeg' };
  } catch (e) {
    store.log('payments', 'bank details photo not readable: ' + String((e && e.message) || e).slice(0, 80));
    return null;
  }
}

function accountantText(req, claim) {
  return [
    `*Payment check* — ${req.id}`,
    `Customer: ${req.customer}${req.phone ? ` (+${String(req.phone).replace(/^\+/, '')})` : ''}`,
    // The due only with DUE_TO_COLLECTION=on (core/dueShare; founder, 30 Nov).
    require('./dueShare').toCollection() ? `Due on the portal: *${money(req.due)}*` : null,
    req.orderId ? `Held order: ${req.orderId} (goes for approval once this is settled)` : null,
    claim ? `Customer says: "${String(claim).slice(0, 200)}"` : 'Customer says they have paid.',
    '',
    'Check the account, record what came in on the portal, then reply:',
    `*OK ${req.id} <amount received>* — e.g. OK ${req.id} ${Math.round(req.due)}`,
    `*NO ${req.id}* — nothing has come in`,
  ]
    .filter((l) => l !== null)
    .join('\n');
}

// A PAYMENT SCREENSHOT FROM A CUSTOMER (founder, 6 Oct: "when customer get
// payment remainder bot aske them to send payment screenshot and this screen
// shot send to anurag with customer summary"). What the accountant reads
// under the screenshot. `s`: { accountId, agent, reminder, detail (dueOf),
// screenshots }.
// What the photo says (ai.readPaymentPhoto), for the people who check it. -> a line, or null.
// WHAT STAYS AFTER THIS PAYMENT (founder, 2 Nov, PAY-3ITS: "Due: Rs.0" beside a cheque of
// Rs.70,150: "after amount is settle then your account has this much of amount remain").
// d: dueOf(). A cheque the due already counts is not taken off twice. Below 0: more than was due.
function leftAfter(d, amount, ocr) {
  if (!d || d.due == null || !(Number(amount) > 0)) return null;
  const counted = (d.cheques || []).some((c) => (ocr && ocr.number && String(c.number) === String(ocr.number)) || Math.abs(Number(c.amount) - Number(amount)) < 1);
  return round2(counted ? d.due : d.due - Number(amount));
}
function afterWords(left) {
  if (left === null || left === undefined) return '';
  if (left >= 1) return `Iske baad ${money(left)} baaki rahega`;
  return left > -1 ? 'Iske baad kuch baaki nahi' : `Iske baad ${money(-left)} extra account mein rahega`;
}
function dueLine(d, ocr) {
  const en = (a) => a;
  const left = leftAfter(d, ocr && ocr.amount, ocr);
  if (left === null) return breakdown(d, en);
  const check = 'please check it is the right customer';
  if (left <= -1 && d.due < 1 && !d.chequeAmount) return `⚠️ The portal shows nothing due on this account. After this payment *${money(-left)}* stays extra on it — ${check}`;
  return breakdown(d, en) + '\n' + (left >= 1 ? `After this payment: *${money(left)}* stays due` : left > -1 ? 'After this payment: nothing stays due' : `After this payment: *${money(-left)}* stays extra on the account — ${check}`);
}

function ocrLine(o) {
  if (!o) return null;
  // SEVERAL IN ONE PHOTO (17 Nov): each one, and which were sent before (core/paymentDupes) — those are not new money.
  if (Array.isArray(o.items) && o.items.length > 1) {
    const kindOf = (x) => ({ cheque: 'Cheque', upi: 'UPI', bank: 'Bank transfer' }[x.kind] || 'Payment');
    const day = (ms) => new Date(ms || Date.now()).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
    const rows = o.items.map((x, i) => `${i + 1}. ${kindOf(x)} ${x.amount != null ? '*' + money(x.amount) + '*' : '(amount not readable)'}${x.number ? ' · no. ' + x.number : ''}${x.bank ? ' · ' + x.bank : ''}${x.date ? ' · ' + x.date : ''}${x.sentBefore ? ` — _already sent ${day(x.sentBefore.at)} (${x.sentBefore.id}), not new_` : ' — *new*'}`);
    const fresh = o.items.filter((x) => !x.sentBefore);
    const total = fresh.reduce((s, x) => s + (Number(x.amount) || 0), 0);
    return [`Read from the photo: ${o.items.length} payments${fresh.length < o.items.length ? `, ${fresh.length} new` : ''}`, ...rows, fresh.length > 1 && total ? `New in this photo: *${money(total)}*` : null].filter(Boolean).join('\n');
  }
  if (o.kind === 'cash') return `Cash collected: *${money(o.amount)}*${o.date ? ' · ' + o.date : ''}`;
  const kind = { cheque: 'Cheque', upi: 'UPI', bank: 'Bank transfer' }[o.kind] || 'Payment';
  return `Read from the photo: ${kind} ${o.amount != null ? '*' + money(o.amount) + '*' : '(amount not readable)'}${o.number ? ' · no. ' + o.number : ''}${o.bank ? ' · ' + o.bank : ''}${o.date ? ' · ' + o.date : ''}`;
}

function screenshotText(req, s = {}) {
  const en = (a) => a;
  const r = s.reminder;
  const when = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return [
    s.cash ? `💵 *Cash collected* — ${req.id}` : `💸 *Payment screenshot* — ${req.id}${s.screenshots > 1 ? ` (${s.screenshots} photos)` : ''}`,
    s.repeat || null,
    s.sentBy ? `Sent by agent: *${s.sentBy}*` : null,
    s.sentBy ? (req.claim ? `Agent wrote: "${String(req.claim).slice(0, 200)}"` : 'Agent wrote nothing with it') : null,
    s.connectAgent && !req.claim ? 'Customer: not named' : `Customer: *${req.customer}*${req.phone ? ` (+${String(req.phone).replace(/^\+/, '')})` : ''}${req.buyerId ? ' · account ' + req.buyerId : ''}`,
    !req.buyerId ? (s.connectAgent ? '⚠️ Customer not confirmed — please connect with the agent for the customer details' : 'As the agent wrote it — not matched to one customer on the portal') : null,
    s.alike && s.alike.length ? `Could be: ${s.alike.map((o) => o.name).join(' · ')}` : null,
    s.agent ? `Customer's agent (portal): ${s.agent}` : null,
    r ? `Reminder sent ${new Date(r.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}: ${require('./dueShare').toCollection() ? money(r.dueAmount) + ' ' : ''}for ${(r.invoices || []).join(', ')} — due ${when(r.collectDate)}` : null,
    // The due only with DUE_TO_COLLECTION=on (core/dueShare; founder, 30 Nov: "switch off for admin and collection group also").
    !require('./dueShare').toCollection() ? null : s.detail ? dueLine(s.detail, req.ocr) : req.buyerId ? 'Due on the portal: could not be read just now' : null,
    require('./dueShare').toCollection() && s.detail && s.detail.owed > s.detail.due + 1 && !s.detail.chequeAmount ? `Total open balance: ${money(s.detail.owed)}` : null,
    req.orderId ? `Held order: ${req.orderId} (goes for approval once this is settled)` : null,
    req.claim && !s.sentBy ? `Customer wrote: "${String(req.claim).slice(0, 200)}"` : null,
    ocrLine(req.ocr),
    '',
    'Check the account, then tap *Approve* or *Reject* below — anyone in this group can. Or reply:',
    `*OK ${req.id} <amount received>* — e.g. OK ${req.id} ${Math.round((req.ocr && req.ocr.amount) || (require('./dueShare').toCollection() ? (r && r.dueAmount) || req.due : 0) || 0) || '<amount>'}`,
    `*NO ${req.id}* — nothing has come in`,
  ]
    .filter((l) => l !== null)
    .join('\n');
}

// Does this photo look like the payment a customer was asked for? A photo
// that read as order lines never is. `a` is the read attachment; `caption`
// what they wrote with it; `reminded` whether a payment reminder went to
// this number in the last week (core/collectionReminders.reminderFor).
const PAY_WORDS = /\b(paid|payment|pay\s*(?:kar|ho|kiya|diya|done)|transfer(?:red)?|upi|neft|rtgs|imps|gpay|google\s*pay|phonepe|paytm|screen\s*shot|ss|utr|bhej\s*diya|bhej\s*diye|jama)\b/i;
const NOT_PAYMENT = new Set(['invoice', 'gatepass', 'challan', 'shop', 'card']);
function isPaymentShot(a, caption, reminded) {
  if (!a || a.kind !== 'photo' || a.forForm) return false;
  if (a.lines && a.lines.length) return false;
  const types = a.docTypes || [a.docType || null];
  if (types.includes('payment')) return true;
  if (PAY_WORDS.test(String(caption || ''))) return true;
  return Boolean(reminded) && types.every((d) => !NOT_PAYMENT.has(d));
}

// "OK PAY-7F3K 22002", "ok pay-7f3k ₹22,002.05", "NO PAY-7F3K"
// -> { yes, requestId, amount|null } or null.
function readDecision(text) {
  const t = require('./waText').unformat(String(text || '')).trim();
  const m = t.match(/^(ok|yes|haan|received|mila|aa gaya|no|nahi|nhi|not received)\s+(PAY-[A-Z0-9]+)(?:\s+(?:rs\.?|₹|inr)?\s*([\d,]+(?:\.\d+)?))?\s*(?:rs|rupees?|\/-)?\s*$/i);
  if (!m) return null;
  return {
    yes: !/^(no|nahi|nhi|not received)$/i.test(m[1]),
    requestId: m[2].toUpperCase(),
    amount: m[3] ? Number(m[3].replace(/,/g, '')) : null,
  };
}

// ROOM ON CREDIT FOR THIS ORDER (founder, 10 Oct, replacing 7 Oct): "on order
// punch of any customer bot also check if customer has credit billing day and
// he has remaining credit limit if both condition true ... then punch order
// under that limit"; "Only credit days and the credit limit decide. Collection
// days only decide when we remind them".
//
// From the portal's own credit control for the account:
//   CREDIT (BILLING) DAYS — credit_days, 1 by default, changed only by the
//     Super Admin on the portal. Used up when a bill is unpaid past them: the
//     portal's credit_days_blocked / uncovered_overdue_amount (overdue that the
//     customer's cheques do not cover — Kalra Motors, 7 Oct: ten overdue bills,
//     all covered, Rs 0).
//   CREDIT LIMIT — what of it is free after cheques and the orders punched but
//     not billed (available_credit_after_pdc).
// Collection days (collection_overdue_amount) do not decide an order.
// -> { ok: true, limit, available, creditDays, orderValue, left }
//    | { ok: false, why: 'credit days' | 'limit' | 'no limit' | 'no credit days', … }
//    | null when it cannot be read (then the order is held, as before).
async function creditRoom(customer, orderValue) {
  if (!config.payments.creditRoom || !customer || !customer.buyerId) return null;
  const cc = await require('../integrations/dealerPortal').creditControl(customer.buyerId, orderValue).catch(() => null);
  if (!cc) return null;
  const n = (v) => (v == null || v === '' ? null : Number(v));
  const limit = n(cc.credit_limit);
  const available = n(cc.available_credit_after_pdc);
  const creditDays = n(cc.credit_days);
  const overdue = n(cc.uncovered_overdue_amount) || 0;
  const overdueBills = (cc.overdue_invoices || []).length;
  const value = round2(orderValue || 0);
  // ADVANCE-ONLY (core/creditBlock): the free credit is not theirs to use. What
  // the advance does not cover, the portal refuses.
  const block = require('./creditBlock');
  if (value > 0 && block.advanceOnly(cc) && (cc.advance_payment_blocked === true || n(cc.advance_shortfall) > 0))
    return { ok: false, why: 'advance', limit, available, creditDays, orderValue: value, shortfall: n(cc.advance_shortfall), noAgent: block.noAgent(cc) };
  if (!(limit > 0) || available == null) return { ok: false, why: 'no limit', limit, available, creditDays };
  if (!(creditDays > 0)) return { ok: false, why: 'no credit days', limit, available, creditDays };
  // PAISE ARE NOT A DUE (founder, 29 Oct, live, ORD-1506 NOIDA BODY PARTS:
  // Rs 0.34 "overdue" held the order while the portal said allowed). Overdue
  // counts above the portal's own tolerance (balance_tolerance, Rs 10 today),
  // as the portal counts it.
  const tolerance = n(cc.balance_tolerance) != null ? n(cc.balance_tolerance) : 10;
  if (overdue > tolerance || cc.credit_days_blocked === true) return { ok: false, why: 'credit days', limit, available, creditDays, overdue, overdueBills };
  if (cc.credit_limit_blocked === true || value > available)
    return { ok: false, why: 'limit', limit, available, creditDays, orderValue: value, excess: round2(value - Math.max(0, available)) };
  return { ok: true, limit, available, creditDays, orderValue: value, left: round2(available - value) };
}

// Why it was held, in a line, when it was the credit and not only the due.
// Said humbly (founder, 10 Oct: "tell the agent/customer very humbley").
function roomText(room, t, due = null) {
  if (!room || room.ok) return '';
  if (room.why === 'limit')
    return t(
      `This order is ${money(room.orderValue)}, and ${money(Math.max(0, room.available))} of credit is free — it is ${money(room.excess)} more than the credit left. We are sorry we cannot go ahead with it on credit as it is: kindly pay ${due ? 'the due of ' + money(due) + ', or ' : ''}at least ${money(room.excess)}, and it goes ahead at once.`,
      `Ye order ${money(room.orderValue)} ka hai, aur credit mein ${money(Math.max(0, room.available))} khaali hai — credit se ${money(room.excess)} zyada. Maaf kijiye, aise credit pe aage nahi badha sakte: kripya ${due ? money(due) + ' ka due, ya ' : ''}kam se kam ${money(room.excess)} pay kar dijiye, turant aage badha denge.`,
    );
  if (room.why === 'advance')
    return t(
      `Advance-only account${room.noAgent ? ' — no sales agent is mapped on the portal' : ''}: this order needs ${money(room.shortfall)} more advance, so the portal will refuse it${room.noAgent ? ' until the Super Admin maps the agent, even after the due is paid' : ''}.`,
      `Advance-only account${room.noAgent ? ' — portal pe koi sales agent mapped nahi hai' : ''}: is order ke liye ${money(room.shortfall)} aur advance chahiye, isliye portal ise nahi lega${room.noAgent ? ' jab tak Super Admin agent map na kare, due pay hone ke baad bhi' : ''}.`,
    );
  if (room.why === 'no credit days')
    return t('The account has no credit days, so orders go ahead once the balance is paid.', 'Account pe credit days nahi hain, isliye balance clear hone par order aage jayega.');
  if (room.why === 'credit days')
    return t(
      `A bill is overdue${room.overdue ? ' (' + money(room.overdue) + ')' : ''}, so new orders go ahead once it is paid.`,
      `Ek bill overdue hai${room.overdue ? ' (' + money(room.overdue) + ')' : ''}, isliye wo clear hone par naya order aage jayega.`,
    );
  return '';
}

module.exports = { noteRef, noteHashes, sameRef, repeatLine, leftAfter, afterWords, forBuyer, creditRoom, roomText, dueOf, settled, breakdown, open, forChat, find, save, qr, bankPhoto, accountantText, screenshotText, ocrLine, isPaymentShot, readDecision, isAccountant, accountantName, money, requests };
