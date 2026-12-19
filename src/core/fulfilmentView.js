'use strict';
// ENQUIRY VS FULFILMENT ON THE DASHBOARD (founder, 19 Dec: "i want on dashbaord to see live enq vs fullfilment report and
// i can see previous report also, make this in customer priority tab"). The 9 pm PDF's own figures (core/brandFulfilment:
// same counting, same brands), for today as it happens and for any earlier day the enquiries were kept: state.json's
// rows and the older ones in the archive. All customers, or the priority customers only.
//
// Read only: nothing is sent, no portal or paid call.
const bf = require('./brandFulfilment');
const config = require('../config');

const FRESH_MS = 20 * 1000; // the live page asks every 30 s
const BRANDS_MS = 10 * 60 * 1000;
const keyOf = (p) => String(p || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
const same = (a, b) => String(a || '').replace(/\s+/g, ' ').trim().toUpperCase() === String(b || '').replace(/\s+/g, ' ').trim().toUpperCase();
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: config.tz, year: 'numeric', month: '2-digit', day: '2-digit' });
const ymdOf = (ms) => dayFormat.format(new Date(ms));
// Noon of that day, so it is that day whatever the clock.
const noon = (ymd) => new Date(`${ymd}T12:00:00${config.tz === 'Asia/Kolkata' ? '+05:30' : 'Z'}`);

let deps = {}; // tests: { rows, brands, namer }
let snap = null; // { at, days: Map ymd -> rows }
let brandsKept = null; // { at, keys: Set, value }

function rowsNow() {
  if (deps.rows) return deps.rows;
  const kept = require('../store').load().inquiries || [];
  const older = require('./inquiries').archived();
  const seen = new Set(kept.map((r) => r.id).filter(Boolean));
  return [...older.filter((r) => !r.id || !seen.has(r.id)), ...kept];
}

function days() {
  if (snap && !deps.rows && Date.now() - snap.at < FRESH_MS) return snap.days;
  const out = new Map();
  for (const r of rowsNow()) {
    const ms = Date.parse(r.at || '');
    if (!ms) continue;
    const d = ymdOf(ms);
    if (!out.has(d)) out.set(d, []);
    out.get(d).push(r);
  }
  snap = { at: Date.now(), days: out };
  return out;
}

// One look-up for every part of every day, kept ten minutes; asked again when a part not seen before comes. An empty
// answer (the database down) is not kept.
async function brands() {
  const keys = new Set();
  for (const rows of days().values()) for (const r of rows) if (r.partNo) keys.add(keyOf(r.partNo));
  if (brandsKept && Date.now() - brandsKept.at < BRANDS_MS && [...keys].every((k) => brandsKept.keys.has(k))) return brandsKept.value;
  const value = await (deps.brands || bf._brandsFromDb)([...keys]);
  brandsKept = value.known.size ? { at: Date.now(), keys, value } : null;
  return value;
}

// Asked by, or for, a customer on the priority list: their number, their group's account, or the name an agent was working for.
function priorityOnly(rows) {
  const pc = require('./priorityCustomers');
  const list = pc.list();
  if (!list.length) return [];
  const groups = require('./groupCustomer');
  return rows.filter((r) => {
    if (r.forCustomer && list.some((e) => same(e.name, r.forCustomer))) return true;
    let g = null;
    try {
      g = r.chatId ? groups.get(r.chatId) : null;
    } catch (_) {
      /* not a group we know */
    }
    return Boolean(pc.find({ phone: r.customer, chatId: r.chatId, accountId: g && g.buyerId }));
  });
}

const namer = () => deps.namer || require('./dayReport')._namer();
const today = () => ymdOf(Date.now());
const valid = (ymd) => /^\d{4}-\d{2}-\d{2}$/.test(String(ymd || '')) && !Number.isNaN(noon(ymd).getTime()) && ymdOf(noon(ymd).getTime()) === ymd;

// One day's report. -> brandFulfilment.build's result, with { live, priority }.
async function day(ymd, { priority = false, b = null, nm = null } = {}) {
  const d = ymd || today();
  let rows = days().get(d) || [];
  if (priority) rows = priorityOnly(rows);
  const shared = b || (await brands());
  const r = await bf.build(noon(d), { rows, brands: async () => shared, namer: nm || namer() });
  return { ...r, live: d === today(), priority };
}

// Every day kept, newest first, its totals only. Today is always there.
async function history({ priority = false } = {}) {
  const b = await brands();
  const nm = namer();
  const list = [...new Set([today(), ...days().keys()])].sort().reverse();
  const out = [];
  for (const d of list) {
    const r = await day(d, { priority, b, nm });
    out.push({ ymd: d, live: r.live, ...r.total });
  }
  return out;
}

module.exports = { day, history, valid, today, _set: (d) => ((deps = d), (snap = null), (brandsKept = null)) };
