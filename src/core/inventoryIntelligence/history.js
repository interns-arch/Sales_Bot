'use strict';
// M7 — weekly demand per part (docs/inventory-intelligence/IMPLEMENTATION_PLAN.md §7).
//
// Pure: events in, weekly buckets out. The database part only reads events
// and replaces the buckets of a date range in one statement.
//
// WHAT A WEEK HOLDS (Monday-start, India time)
//
//   so_qty     Confirmed SO quantity minus what was later cancelled, put in the
//              week the order was confirmed (a cancelled order never was demand
//              that week). Fulfilment per line has no source yet, so this is
//              SO-based demand; `fulfilled` stays NULL.
//   qualified_lost
//              An enquiry the bot answered short (outcome 'na', or 'partial'
//              for the part not in stock), where the SAME CUSTOMER did not
//              order that part within the window (default 14 days). What they
//              did order beyond what was in stock at the time is taken off.
//              The same customer asking the same part again inside the window
//              is one ask (the largest shortfall), in the week of the first.
//   lost_pending
//              The same, still inside the window: it may yet convert. Not demand.
//   unconverted
//              Asked when it WAS in stock, not ordered within the window.
//              Pipeline, never added to demand.
//   demand     so_qty + qualified_lost — the series M8/M9 read.
//
// An enquiry with no customer (an agent's ask with no account chosen) cannot
// be checked for a later order, so by default it is not counted as lost; it is
// reported as `lostNoCustomer` (policy lostNeedsCustomer=false counts it).
// Outcome 'unknown' adds to `enquired` only.

const DAY = 24 * 3600 * 1000;
const IST = 5.5 * 3600 * 1000;

const POLICY = { windowDays: 14, lostNeedsCustomer: true };

const ms = (t) => (t instanceof Date ? t.getTime() : typeof t === 'number' ? t : Date.parse(t));
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

// The Monday (India time) of the week holding this moment: 'YYYY-MM-DD'.
function weekOf(t) {
  const d = new Date(ms(t) + IST);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back)).toISOString().slice(0, 10);
}
function addWeeks(week, n) {
  const d = new Date(week + 'T00:00:00Z');
  return new Date(d.getTime() + n * 7 * DAY).toISOString().slice(0, 10);
}

const blank = (part_key, week) => ({ part_key, week, enquired: 0, so_qty: 0, cancelled: 0, fulfilled: null, qualified_lost: 0, lost_pending: 0, unconverted: 0, demand: 0, enquiries_n: 0, orders_n: 0, customers_n: 0, _customers: new Set() });

// SO identity shared by its confirm and cancel events: idem key without the so:/socan: prefix.
const soId = (e) => String(e.idem_key || '').replace(/^(so|socan):/, '') || `${e.source}:${e.source_id}:${e.part_key}`;

// events: rows of inv_demand_events. opts: { asOf, windowDays, lostNeedsCustomer, links }
//   links: optional Set of enquiry ids an M3 link already tied to an order (treated as ordered).
// -> { buckets: [...], report }
function build(events, opts = {}) {
  const policy = { ...POLICY, ...opts };
  const asOf = ms(policy.asOf == null ? Date.now() : policy.asOf);
  const windowMs = policy.windowDays * DAY;
  // Ids as text: pg gives BIGINT as a string, PGlite and tests as a number.
  const links = new Set([...(policy.links || [])].map(String));
  const report = { events: 0, orphanCancels: 0, lostNoCustomer: 0, unknownOutcome: 0, enquiriesConverted: 0, ignored: 0 };
  const buckets = new Map();
  const bucket = (part, week) => {
    const k = part + '|' + week;
    if (!buckets.has(k)) buckets.set(k, blank(part, week));
    return buckets.get(k);
  };

  // ---- orders
  const sos = new Map();
  const enquiries = [];
  const answeredOrdered = [];
  for (const e of events || []) {
    if (!e || !e.part_key) continue;
    report.events++;
    const at = ms(e.occurred_at);
    if (!Number.isFinite(at)) {
      report.ignored++;
      continue;
    }
    if (e.event_type === 'so_confirmed' || e.event_type === 'so_cancelled') {
      const id = soId(e);
      const s = sos.get(id) || { part: e.part_key, customer: e.customer_ref || null, confirmedAt: null, confirmed: 0, cancelled: 0 };
      if (e.event_type === 'so_confirmed') {
        s.confirmed += num(e.qty);
        s.confirmedAt = s.confirmedAt == null ? at : Math.min(s.confirmedAt, at);
        if (!s.customer && e.customer_ref) s.customer = e.customer_ref;
      } else s.cancelled += num(e.qty);
      sos.set(id, s);
    } else if (e.event_type === 'enquiry') enquiries.push({ ...e, at });
    else if (e.event_type === 'enquiry_answered' && e.outcome === 'ordered') answeredOrdered.push({ ...e, at });
    else report.ignored++;
  }
  // Orders per customer+part, for the conversion check.
  const ordersOf = new Map();
  for (const s of sos.values()) {
    if (s.confirmedAt == null) {
      report.orphanCancels++;
      continue;
    }
    const net = Math.max(0, s.confirmed - s.cancelled);
    const b = bucket(s.part, weekOf(s.confirmedAt));
    b.so_qty += net;
    b.cancelled += Math.min(s.cancelled, s.confirmed);
    if (net > 0) {
      b.orders_n++;
      if (s.customer) b._customers.add(s.customer);
      if (s.customer) {
        const k = s.customer + '|' + s.part;
        if (!ordersOf.has(k)) ordersOf.set(k, []);
        ordersOf.get(k).push({ at: s.confirmedAt, qty: net });
      }
    }
  }

  // ---- enquiries, clustered per customer+part inside the window
  enquiries.sort((a, b) => a.at - b.at);
  const groups = new Map();
  for (const e of enquiries) {
    const b = bucket(e.part_key, weekOf(e.at));
    b.enquired += num(e.qty);
    b.enquiries_n++;
    if (e.customer_ref) b._customers.add(e.customer_ref);
    const k = (e.customer_ref || 'none:' + (e.id != null ? e.id : e.idem_key)) + '|' + e.part_key;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  }
  for (const [k, list] of groups) {
    let i = 0;
    while (i < list.length) {
      const first = list[i];
      const cluster = [first];
      let j = i + 1;
      while (j < list.length && list[j].at - first.at <= windowMs) cluster.push(list[j++]);
      i = j;
      settle(k, cluster);
    }
  }

  function settle(key, cluster) {
    const first = cluster[0];
    const end = first.at + windowMs;
    const customer = first.customer_ref || null;
    const b = bucket(first.part_key, weekOf(first.at));
    let shortfall = 0;
    let availableQty = 0;
    let stocked = 0;
    let unknown = true;
    for (const e of cluster) {
      const qty = num(e.qty);
      const avail = num(e.attrs && e.attrs.available);
      if (e.outcome === 'na') {
        shortfall = Math.max(shortfall, qty);
        unknown = false;
      } else if (e.outcome === 'partial') {
        shortfall = Math.max(shortfall, Math.max(0, qty - avail));
        availableQty = Math.max(availableQty, Math.min(avail, qty));
        unknown = false;
      } else if (e.outcome === 'available') {
        stocked = Math.max(stocked, qty);
        unknown = false;
      }
    }
    if (unknown) {
      report.unknownOutcome += cluster.length;
      return;
    }
    const linked = cluster.some((e) => e.id != null && links.has(String(e.id)));
    const ordered = customer
      ? (ordersOf.get(customer + '|' + first.part_key) || []).filter((o) => o.at >= first.at && o.at <= end).reduce((n, o) => n + o.qty, 0)
      : 0;
    const saidYes = customer && answeredOrdered.some((a) => a.customer_ref === customer && a.part_key === first.part_key && a.at >= first.at && a.at <= end);
    if (ordered > 0 || linked || saidYes) report.enquiriesConverted += cluster.length;
    const open = asOf < end;

    if (shortfall > 0) {
      // What they ordered beyond what was in stock when they asked came out of the shortfall.
      const lost = linked ? 0 : Math.max(0, shortfall - Math.max(0, ordered - availableQty));
      if (lost > 0) {
        if (!customer && policy.lostNeedsCustomer) report.lostNoCustomer += lost;
        else if (open) b.lost_pending += lost;
        else b.qualified_lost += lost;
      }
    } else if (stocked > 0 && !ordered && !linked && !saidYes && !open) {
      b.unconverted += stocked;
    }
  }

  const out = [...buckets.values()].map((b) => {
    const { _customers, ...row } = b;
    row.customers_n = _customers.size;
    row.demand = row.so_qty + row.qualified_lost;
    return row;
  });
  out.sort((a, b) => (a.part_key < b.part_key ? -1 : a.part_key > b.part_key ? 1 : a.week < b.week ? -1 : a.week > b.week ? 1 : 0));
  return { buckets: out, report };
}

// One part's series, every week from..to, zeros filled. -> [{ week, value }]
function series(buckets, partKey, fromWeek, toWeek, field = 'demand') {
  const have = new Map((buckets || []).filter((b) => b.part_key === partKey).map((b) => [b.week, Number(b[field]) || 0]));
  const out = [];
  for (let w = weekOf(fromWeek + 'T12:00:00Z'), n = 0; w <= toWeek && n < 1000; w = addWeeks(w, 1), n++) out.push({ week: w, value: have.get(w) || 0 });
  return out;
}

// ---------------------------------------------------------------- database

const COLS = ['part_key', 'week', 'enquired', 'so_qty', 'cancelled', 'fulfilled', 'qualified_lost', 'lost_pending', 'unconverted', 'demand', 'enquiries_n', 'orders_n', 'customers_n', 'built_run_id'];

// Rebuild the buckets for weeks from..to. Reads events from `from` to `to` +
// window (an order after the range can still convert an enquiry inside it),
// then replaces those weeks in ONE statement (delete + insert), so a reader
// never sees a half-built range.
// deps: { query, from, to?, asOf?, policy? } -> { written, weeks, report, runId }
async function rebuild({ query, from, to = Date.now(), asOf = Date.now(), policy = {} } = {}) {
  if (typeof query !== 'function') throw new Error('rebuild needs a query function');
  const p = { ...POLICY, ...policy };
  const fromWeek = weekOf(from);
  const toWeek = weekOf(to);
  const fromMs = Date.parse(fromWeek + 'T00:00:00+05:30');
  const readTo = new Date(ms(to) + p.windowDays * DAY).toISOString();
  const run = await query("INSERT INTO inv_runs (kind) VALUES ('demand_history') RETURNING id", []);
  const runId = run && run.rows && run.rows[0] ? run.rows[0].id : null;
  try {
    const res = await query(
      `SELECT id, idem_key, event_type, source, source_id, part_key, customer_ref, qty, qty_known, outcome, attrs, occurred_at
         FROM inv_demand_events WHERE occurred_at >= $1 AND occurred_at < $2 ORDER BY occurred_at, id`,
      [new Date(fromMs).toISOString(), readTo],
    );
    // M3: enquiries a link (auto or confirmed by a person) ties to an order are not lost demand.
    let links = [];
    try {
      const l = await query("SELECT enquiry_id FROM inv_demand_links WHERE status IN ('auto', 'confirmed')", []);
      links = ((l && l.rows) || []).map((x) => String(x.enquiry_id));
    } catch (_) {
      links = []; // no links table read: the customer-and-window rule alone, as before M3
    }
    const { buckets, report } = build((res && res.rows) || [], { ...p, asOf, links });
    const rows = buckets.filter((b) => b.week >= fromWeek && b.week <= toWeek).map((b) => ({ ...b, built_run_id: runId }));
    // One statement: upsert the new rows (CTE), and delete the range's rows that
    // are no longer produced. (A DELETE-then-INSERT in one statement does not
    // work in Postgres: both see the same snapshot, so the keys are not freed —
    // caught on a real engine, 7 Dec.)
    const RECORD = `jsonb_to_recordset($3::jsonb) AS x(part_key text, week date, enquired numeric, so_qty numeric, cancelled numeric,
         fulfilled numeric, qualified_lost numeric, lost_pending numeric, unconverted numeric, demand numeric, enquiries_n int, orders_n int, customers_n int, built_run_id bigint)`;
    const w = await query(
      `WITH put AS (
         INSERT INTO inv_demand_buckets (${COLS.join(',')})
         SELECT ${COLS.join(',')} FROM ${RECORD}
         ON CONFLICT (part_key, week) DO UPDATE SET ${COLS.filter((c) => c !== 'part_key' && c !== 'week').map((c) => `${c} = EXCLUDED.${c}`).join(', ')}
         RETURNING 1)
       DELETE FROM inv_demand_buckets b
        WHERE b.week >= $1::date AND b.week <= $2::date
          AND NOT EXISTS (SELECT 1 FROM ${RECORD.replace(' AS x(', ' AS y(')} WHERE y.part_key = b.part_key AND y.week = b.week)
       RETURNING (SELECT count(*) FROM put) AS put_n`,
      [fromWeek, toWeek, JSON.stringify(rows)],
    );
    const removed = Number(w && (w.rowCount != null ? w.rowCount : w.affectedRows)) || 0;
    const written = rows.length;
    const counts = { fromWeek, toWeek, written, removed, parts: new Set(rows.map((r) => r.part_key)).size, ...report };
    await query("UPDATE inv_runs SET status = 'ok', finished_at = now(), counts = $2 WHERE id = $1", [runId, JSON.stringify(counts)]);
    return { written, removed, fromWeek, toWeek, report, runId };
  } catch (e) {
    const msg = String((e && e.message) || e).slice(0, 200);
    await query("UPDATE inv_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1", [runId, msg]).catch(() => {});
    throw e;
  }
}

module.exports = { build, series, weekOf, addWeeks, rebuild, POLICY };
