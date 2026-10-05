'use strict';
// A CUSTOMER'S OTHER NUMBERS — POC (point of contact) — kept by hand on the
// dashboard (founder, 5 Oct: "one customer has multiple number to order the
// part and bot recognize all number in that customer as customer secondary
// number and able to punch order or anything they want for that customer ...
// admin can search any customer and dashboard show his profile and there has
// option to add multiple secondary number which is also deletable").
//
// A secondary number messaging the bot IS that customer: the portal lookup
// by mobile (dealerPortal.lookupCustomer) answers with the account it belongs
// to, so ordering, ledger, bills, cheques — everything — works for it as for
// the account's own number. The book is a file in the shared folder, so it
// survives a restart and a redeploy; every add and removal is in the
// approval log, with who and when.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const file = () => path.join(config.sharedDir, 'poc-numbers.json');
let book = null; // { accounts: { [accountId]: { accountId, name, phone, branchId, gstNo, numbers: [{ phone, label, addedAt, addedBy }] } } }

function load() {
  if (book) return book;
  try {
    book = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch (_) {
    book = { accounts: {} };
  }
  if (!book.accounts) book.accounts = {};
  return book;
}
function save() {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file() + '.tmp', JSON.stringify(book, null, 1));
  fs.renameSync(file() + '.tmp', file());
}

// "98123 45678", "+91 9812345678" -> "919812345678"; null if not a mobile.
function normMobile(v) {
  const ten = String(v || '').replace(/\D/g, '').slice(-10);
  return /^[6-9]\d{9}$/.test(ten) ? '91' + ten : null;
}

// The account a secondary number belongs to, or null.
function accountFor(phone) {
  const p = normMobile(phone);
  if (!p) return null;
  for (const a of Object.values(load().accounts)) if ((a.numbers || []).some((n) => n.phone === p)) return a;
  return null;
}
const numbersOf = (accountId) => ((load().accounts[String(accountId)] || {}).numbers || []).slice();
const all = () => Object.values(load().accounts);

// One of our own numbers: never a customer's contact.
function isStaff(p) {
  const c = config.creation || {};
  const keys = (o) => Object.keys(o || {}).map((x) => store.normPhone(x));
  return (
    (config.salesTeamNumbers || []).includes(p) ||
    (config.adminNumbers || []).includes(p) ||
    keys(c.team).includes(p) ||
    keys(c.approvers).includes(p) ||
    keys(c.accountApprovers).includes(p)
  );
}

// -> { ok, number } or { error } in plain words for the dashboard.
// `account`: { accountId, name, phone, branchId, gstNo } as the portal has it.
// `ownerOf`: async (phone) -> the portal account that number is the main
// number of, or null — a number that is already another customer's own is
// refused, so no customer can be ordered for from someone else's phone.
async function add(account, phone, { label = null, by = 'dashboard', ownerOf = null } = {}) {
  const p = normMobile(phone);
  if (!p) return { error: 'Not a 10-digit mobile number.' };
  if (!account || !account.accountId) return { error: 'No customer chosen.' };
  const id = String(account.accountId);
  if (normMobile(account.phone) === p) return { error: "That is already this customer's own number." };
  if (isStaff(p)) return { error: 'That is one of our own staff numbers — it cannot be a customer contact.' };
  const elsewhere = accountFor(p);
  if (elsewhere && String(elsewhere.accountId) !== id) return { error: `That number is already a contact of ${elsewhere.name} (account ${elsewhere.accountId}). Remove it there first.` };
  if (elsewhere) return { error: 'That number is already on this customer.' };
  if (ownerOf) {
    const owner = await ownerOf(p).catch(() => null);
    if (owner && String(owner.buyerId) !== id) return { error: `That number is the registered number of another customer, ${owner.name || 'account ' + owner.buyerId}, on the portal.` };
  }
  const b = load();
  const rec = b.accounts[id] || { accountId: Number(id) || id, numbers: [] };
  Object.assign(rec, { name: account.name || rec.name || null, phone: normMobile(account.phone) || rec.phone || null, branchId: account.branchId || rec.branchId || null, gstNo: account.gstNo || rec.gstNo || null });
  const number = { phone: p, label: label ? String(label).slice(0, 60) : null, addedAt: new Date().toISOString(), addedBy: by };
  rec.numbers = [...(rec.numbers || []), number];
  b.accounts[id] = rec;
  save();
  forgetCached(p);
  try {
    require('./approvalLog').record({ kind: 'poc', id: 'POC-' + id, event: 'number added', by, customer: rec.name, phone: p, detail: number.label });
  } catch (_) {
    /* the number is added; only the record is missing */
  }
  store.log('poc', `${p}${number.label ? ' (' + number.label + ')' : ''} added to ${rec.name} (account ${id}) by ${by}`);
  return { ok: true, number };
}

function remove(accountId, phone, { by = 'dashboard' } = {}) {
  const p = normMobile(phone);
  const id = String(accountId);
  const b = load();
  const rec = b.accounts[id];
  if (!rec || !p || !(rec.numbers || []).some((n) => n.phone === p)) return { error: 'That number is not on this customer.' };
  rec.numbers = rec.numbers.filter((n) => n.phone !== p);
  if (!rec.numbers.length) delete b.accounts[id];
  save();
  forgetCached(p);
  try {
    require('./approvalLog').record({ kind: 'poc', id: 'POC-' + id, event: 'number removed', by, customer: rec.name, phone: p });
  } catch (_) {
    /* removed; only the record is missing */
  }
  store.log('poc', `${p} removed from ${rec.name} (account ${id}) by ${by}`);
  return { ok: true };
}

// A number changed hands: the customer looked up for it last must not stick.
function forgetCached(p) {
  try {
    require('./customers').forget(p);
  } catch (_) {
    /* nothing cached */
  }
}

module.exports = { normMobile, accountFor, numbersOf, all, add, remove, _reset: () => { book = null; } };
