'use strict';
// CHANGING A CUSTOMER'S COLLECTION DAYS AFTER THE ACCOUNT IS OPEN (founder,
// 13 Oct: "is it possible to change/update collection day of customer after
// there customer creation through agent" — "Arun Sir approves, collection
// days").
//
// The agent asks (agent/tools/collectionDays), the request CLD-xxxx goes to
// Arun Sir with OK / NO, and only his OK writes it to the portal
// (dealerPortal.setCollectionDays). Credit days stay 1 (core/creditTerms);
// the credit limit is not touched here.
const chatState = require('./chatState');

// A request waits until Arun Sir decides it — kept a year, as discount
// requests are. id -> { id, accountId, customer, oldDays, newDays, by,
// byPhone, chatId, status, at }
const requests = chatState.slot('collectionDayRequests', { maxAgeMs: 365 * 24 * 60 * 60 * 1000 });

const MIN_DAYS = 1;
const MAX_DAYS = 30;

function newId() {
  let id;
  do id = 'CLD-' + Math.random().toString(36).slice(2, 6).toUpperCase();
  while (requests.get(id));
  return id;
}

function file(req) {
  const r = { ...req, id: newId(), status: 'pending', at: Date.now() };
  requests.set(r.id, r);
  return r;
}
const find = (id) => requests.get(String(id || '').toUpperCase()) || null;
function close(id, status, by) {
  const r = find(id);
  if (!r) return null;
  r.status = status;
  r.decidedBy = by || null;
  r.decidedAt = Date.now();
  requests.set(r.id, r);
  return r;
}
const open = () => [...requests.values()].filter((r) => r && r.status === 'pending');

// What Arun Sir reads: who, which customer, what it is now, what is asked.
function approvalText(r) {
  return [
    `*Collection days change* — ${r.id}`,
    `Customer: ${r.customer} (account ${r.accountId})`,
    `Collection days now: *${r.oldDays != null ? r.oldDays : '—'}*`,
    `Asked for: *${r.newDays} days*`,
    `Asked by: ${r.by || 'sales team'}`,
    '',
    'Credit days stay 1; the credit limit is not changed.',
    `Reply *OK ${r.id}* to approve, or *NO ${r.id}* to reject.`,
  ].join('\n');
}

// NO MORE COLLECTION-DAYS REQUESTS (founder, 16 Oct: "for now the collection
// day change needed super admin approval so for now remove this option";
// "close the waiting collection day"). Every one still waiting is closed.
function closeAllOpen(by = 'closed: needs the Super Admin') {
  const gone = open().map((r) => close(r.id, 'closed', by)).filter(Boolean);
  return gone.map((r) => r.id);
}

module.exports = { requests, file, find, close, open, closeAllOpen, approvalText, MIN_DAYS, MAX_DAYS };
