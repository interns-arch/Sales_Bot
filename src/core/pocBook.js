'use strict';
// A CUSTOMER'S OTHER NUMBERS — POC (point of contact) — kept by hand on the
// dashboard (founder, 5 Oct: "one customer has multiple number to order the
// part and bot recognize all number in that customer as customer secondary
// number and able to punch order or anything they want for that customer ...
// admin can search any customer and dashboard show his profile and there has
// option to add multiple secondary number which is also deletable"; then
// "POC secondary number not stored on database make it store the secondary
// database").
//
// STORED IN THE DATABASE: table bot_poc_numbers in the bot's Postgres (the
// one core/kb/db connects to), one row per secondary number. The table is
// created here if it is missing, so a deploy needs no manual step; the
// numbers once kept in a file (shared/poc-numbers.json) are moved into it.
// The rows are held in memory — read at start, after every change and every
// two minutes — so a number is recognised without a query per message, and
// a row put in the database by hand is picked up too.
//
// A secondary number messaging the bot IS that customer: the portal lookup by
// mobile (dealerPortal.lookupCustomer) answers with the account it belongs
// to, so ordering, ledger, bills, cheques — everything — works from it.
//
// With no database configured (a developer's machine, the tests) the same
// rows live in the file instead.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const REFRESH_MS = 2 * 60 * 1000;
const file = () => path.join(config.sharedDir, 'poc-numbers.json');
const db = () => require('./kb/db');
const useDb = () => db().configured();

// phone -> { phone, accountId, name, accountPhone, branchId, gstNo, label, addedAt, addedBy }
let rows = null;
let loadedAt = 0;
let loading = null;
let tableReady = false;

// "98123 45678", "+91 9812345678" -> "919812345678"; null if not a mobile.
function normMobile(v) {
  const ten = String(v || '').replace(/\D/g, '').slice(-10);
  return /^[6-9]\d{9}$/.test(ten) ? '91' + ten : null;
}

// ---------------------------------------------------------------- storage

async function ensureTable() {
  if (tableReady) return true;
  const r = await db().query(
    `CREATE TABLE IF NOT EXISTS bot_poc_numbers (
       phone         text PRIMARY KEY,
       account_id    bigint NOT NULL,
       account_name  text,
       account_phone text,
       branch_id     integer,
       gst_no        text,
       label         text,
       added_at      timestamptz NOT NULL DEFAULT now(),
       added_by      text
     );
     CREATE INDEX IF NOT EXISTS bot_poc_numbers_account ON bot_poc_numbers (account_id);`,
    undefined, // no parameters: two statements in one go
    null,
  );
  tableReady = Boolean(r);
  return tableReady;
}

const fromDb = (r) => ({
  phone: r.phone,
  accountId: Number(r.account_id),
  name: r.account_name || null,
  accountPhone: r.account_phone || null,
  branchId: r.branch_id == null ? null : Number(r.branch_id),
  gstNo: r.gst_no || null,
  label: r.label || null,
  addedAt: r.added_at ? new Date(r.added_at).toISOString() : null,
  addedBy: r.added_by || null,
});

// The old file's numbers, as rows.
function fileRows() {
  let book = null;
  try {
    book = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch (_) {
    return [];
  }
  const out = [];
  for (const a of Object.values((book && book.accounts) || {})) {
    for (const n of a.numbers || []) {
      out.push({ phone: n.phone, accountId: Number(a.accountId), name: a.name || null, accountPhone: a.phone || null, branchId: a.branchId || null, gstNo: a.gstNo || null, label: n.label || null, addedAt: n.addedAt || null, addedBy: n.addedBy || null });
    }
  }
  return out;
}
function writeFile(list) {
  const accounts = {};
  for (const r of list) {
    const a = (accounts[r.accountId] = accounts[r.accountId] || { accountId: r.accountId, name: r.name, phone: r.accountPhone, branchId: r.branchId, gstNo: r.gstNo, numbers: [] });
    a.numbers.push({ phone: r.phone, label: r.label, addedAt: r.addedAt, addedBy: r.addedBy });
  }
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file() + '.tmp', JSON.stringify({ accounts }, null, 1));
  fs.renameSync(file() + '.tmp', file());
}

async function insertRow(r) {
  return db().query(
    `INSERT INTO bot_poc_numbers (phone, account_id, account_name, account_phone, branch_id, gst_no, label, added_at, added_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8::timestamptz, now()), $9)
     ON CONFLICT (phone) DO NOTHING`,
    [r.phone, r.accountId, r.name, r.accountPhone, r.branchId, r.gstNo, r.label, r.addedAt, r.addedBy],
    null,
  );
}

// Read everything into memory. With a database: the table (the file's numbers
// moved into it once). Without: the file.
async function reload() {
  if (!useDb()) {
    rows = new Map(fileRows().map((r) => [r.phone, r]));
    loadedAt = Date.now();
    return true;
  }
  if (!(await ensureTable())) return false; // database not reachable: keep what we had
  const old = fileRows();
  if (old.length) {
    let moved = 0;
    for (const r of old) if (await insertRow(r)) moved++;
    if (moved === old.length) {
      try {
        fs.renameSync(file(), file() + '.moved-to-database');
      } catch (_) {
        /* moved; the file stays, ON CONFLICT makes a second move harmless */
      }
      store.log('poc', `${moved} secondary number(s) moved from the file into the database`);
    }
  }
  const res = await db().query('SELECT * FROM bot_poc_numbers ORDER BY account_id, added_at', [], null);
  if (!res) return false;
  rows = new Map(res.rows.map((r) => [r.phone, fromDb(r)]));
  loadedAt = Date.now();
  return true;
}

// Loaded once before the first use; refreshed every two minutes.
async function ready() {
  const fresh = Boolean(rows && Date.now() - loadedAt < REFRESH_MS);
  // Whether this read is from memory or reloads, for the Python port (wa/pyTrace).
  require('../wa/pyTrace').noteMemory('pocBook.ready', '', { fresh });
  if (fresh) return true;
  if (!loading) {
    loading = reload()
      .catch((e) => {
        store.log('poc', 'secondary numbers not read: ' + String((e && e.message) || e).slice(0, 120));
        return false;
      })
      .finally(() => {
        loading = null;
      });
  }
  const ok = await loading;
  if (!rows) rows = new Map();
  return ok;
}

// ---------------------------------------------------------------- reading

function accountOf(accountId) {
  const id = Number(accountId);
  const list = [...(rows || new Map()).values()].filter((r) => r.accountId === id);
  if (!list.length) return null;
  const first = list[0];
  return {
    accountId: id,
    name: first.name,
    phone: first.accountPhone,
    branchId: first.branchId,
    gstNo: first.gstNo,
    numbers: list.map((r) => ({ phone: r.phone, label: r.label, addedAt: r.addedAt, addedBy: r.addedBy })),
  };
}
// The account a secondary number belongs to, or null (from memory; call
// ready() first — dealerPortal.lookupCustomer does).
function accountFor(phone) {
  const p = normMobile(phone);
  const r = p && rows ? rows.get(p) : null;
  return r ? accountOf(r.accountId) : null;
}
const numbersOf = (accountId) => ((accountOf(accountId) || {}).numbers || []).slice();
function all() {
  const ids = [...new Set([...(rows || new Map()).values()].map((r) => r.accountId))];
  return ids.map(accountOf).filter(Boolean);
}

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

// ---------------------------------------------------------------- changing

// -> { ok, number } or { error } in plain words for the dashboard.
// `account`: { accountId, name, phone, branchId, gstNo } as the portal has it.
// `ownerOf`: async (phone) -> the portal account that number is the main
// number of, or null — a number that is another customer's own is refused.
async function add(account, phone, { label = null, by = 'dashboard', ownerOf = null } = {}) {
  await ready();
  const p = normMobile(phone);
  if (!p) return { error: 'Not a 10-digit mobile number.' };
  if (!account || !account.accountId) return { error: 'No customer chosen.' };
  const id = Number(account.accountId);
  if (normMobile(account.phone) === p) return { error: "That is already this customer's own number." };
  if (isStaff(p)) return { error: 'That is one of our own staff numbers — it cannot be a customer contact.' };
  const elsewhere = accountFor(p);
  if (elsewhere && elsewhere.accountId !== id) return { error: `That number is already a contact of ${elsewhere.name} (account ${elsewhere.accountId}). Remove it there first.` };
  if (elsewhere) return { error: 'That number is already on this customer.' };
  if (ownerOf) {
    const owner = await ownerOf(p).catch(() => null);
    if (owner && Number(owner.buyerId) !== id) return { error: `That number is the registered number of another customer, ${owner.name || 'account ' + owner.buyerId}, on the portal.` };
  }
  const row = {
    phone: p,
    accountId: id,
    name: account.name || null,
    accountPhone: normMobile(account.phone),
    branchId: account.branchId || null,
    gstNo: account.gstNo || null,
    label: label ? String(label).slice(0, 60) : null,
    addedAt: new Date().toISOString(),
    addedBy: by,
  };
  if (useDb()) {
    if (!(await ensureTable()) || !(await insertRow(row))) return { error: 'The database could not be reached — the number was NOT saved. Try again in a minute.' };
    // Every row of this customer carries the account's current details.
    await db().query('UPDATE bot_poc_numbers SET account_name = $2, account_phone = $3, branch_id = $4, gst_no = $5 WHERE account_id = $1', [id, row.name, row.accountPhone, row.branchId, row.gstNo], null);
    await reload();
  } else {
    rows.set(p, row);
    writeFile([...rows.values()]);
  }
  forgetCached(p);
  record('number added', row, by);
  store.log('poc', `${p}${row.label ? ' (' + row.label + ')' : ''} added to ${row.name} (account ${id}) by ${by}${useDb() ? ' — in the database' : ''}`);
  return { ok: true, number: { phone: p, label: row.label, addedAt: row.addedAt, addedBy: by } };
}

async function remove(accountId, phone, { by = 'dashboard' } = {}) {
  await ready();
  const p = normMobile(phone);
  const id = Number(accountId);
  const row = p && rows ? rows.get(p) : null;
  if (!row || row.accountId !== id) return { error: 'That number is not on this customer.' };
  if (useDb()) {
    const res = await db().query('DELETE FROM bot_poc_numbers WHERE phone = $1 AND account_id = $2', [p, id], null);
    if (!res) return { error: 'The database could not be reached — the number was NOT removed. Try again in a minute.' };
    await reload();
  } else {
    rows.delete(p);
    writeFile([...rows.values()]);
  }
  forgetCached(p);
  record('number removed', row, by);
  store.log('poc', `${p} removed from ${row.name} (account ${id}) by ${by}`);
  return { ok: true };
}

function record(event, row, by) {
  try {
    require('./approvalLog').record({ kind: 'poc', id: 'POC-' + row.accountId, event, by, customer: row.name, phone: row.phone, detail: event === 'number added' ? row.label : null });
  } catch (_) {
    /* the change is made; only the record is missing */
  }
}

// A number changed hands: the customer looked up for it last must not stick.
function forgetCached(p) {
  try {
    require('./customers').forget(p);
  } catch (_) {
    /* nothing cached */
  }
}

module.exports = {
  normMobile,
  ready,
  reload,
  accountFor,
  numbersOf,
  all,
  add,
  remove,
  _reset: () => {
    rows = null;
    loadedAt = 0;
    tableReady = false;
  },
};
