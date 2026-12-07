'use strict';
// M3 — enquiry → sales order links (docs/inventory-intelligence/INVENTORY_FORMULAS.md, M3).
//
// Ties an enquiry event (M2) to the order event that came of it, with the
// evidence, in inv_demand_links. History (M7) then counts a linked enquiry as
// ordered, never as lost demand. Nothing else reads it to decide stock.
//
// WHO IS WHO. Enquiries carry the customer's number ('ph:91…'); bot orders the
// portal account ('acct:123') when one was chosen. The two are tied only by
// what the events themselves say: an answered enquiry or an order that has
// both an account and the customer's own number (attrs.phone_ref, or the chat
// it was answered in). A number tied to more than one account is AMBIGUOUS.
// The same part number alone never links: no customer, no link.
//
// METHODS, in order of evidence:
//   session   The customer said "order" on an enquiry (enquiry_answered,
//             outcome 'ordered'). The first order of that part by the same
//             customer at or after that moment, within the window, is it; the
//             customer's asks for the part in the window before the answer are
//             linked to it. Score 1.
//   evidence  Otherwise: the first order of the part by the same customer
//             after the ask, within the window. Score =
//               who   1 same customer key · 0.9 tied through a number · 0.6 ambiguous
//             × when  1 − 0.5 × (days between) / window          (0.5 … 1)
//             × qty   1 when ordered ≤ asked (or asked qty unknown), else asked / ordered, at least 0.5
//             At or above reviewBelow → 'auto'; below → 'review' (a person decides).
//   order_id  Kept for an exact enquiry → order id; no source records it yet.
//
// linked_qty = the smaller of asked and ordered (ordered when the ask had no qty).
// Links are only ever added (ON CONFLICT DO NOTHING): a person's 'confirmed' or
// 'rejected' is never overwritten. A fully cancelled order links nothing.

const DAY = 24 * 3600 * 1000;
const POLICY = { windowDays: require('./history').POLICY.windowDays, reviewBelow: 0.7 };

const ms = (t) => (t instanceof Date ? t.getTime() : typeof t === 'number' ? t : Date.parse(t));
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const r4 = (v) => Math.round(v * 1e4) / 1e4;
const phoneOfChat = (v) => {
  const d = String(v == null ? '' : v).split('@')[0].replace(/^sim-/, '').replace(/\D/g, '');
  return /^91[6-9]\d{9}$/.test(d) ? 'ph:' + d : null;
};
const attr = (e, k) => (e && e.attrs && e.attrs[k]) || null;

// Who-is-who from the events: phone ref <-> account refs.
function identities(events) {
  const accountsOf = new Map(); // ph -> Set(acct)
  const phonesOf = new Map(); // acct -> Set(ph)
  const tie = (ph, acct) => {
    if (!ph || !acct || !/^ph:/.test(ph) || !/^acct:/.test(acct)) return;
    if (!accountsOf.has(ph)) accountsOf.set(ph, new Set());
    accountsOf.get(ph).add(acct);
    if (!phonesOf.has(acct)) phonesOf.set(acct, new Set());
    phonesOf.get(acct).add(ph);
  };
  for (const e of events) {
    if (!/^acct:/.test(String(e.customer_ref || ''))) continue;
    if (e.event_type === 'so_confirmed') tie(attr(e, 'phone_ref'), e.customer_ref);
    if (e.event_type === 'enquiry_answered') {
      tie(attr(e, 'phone_ref'), e.customer_ref);
      tie(phoneOfChat(e.source_id), e.customer_ref);
    }
  }
  // How an order's customer relates to an enquiry's: 1 same key, 0.9 through a number, 0.6 ambiguous, 0 not the same.
  function who(enqRef, soRef) {
    if (!enqRef || !soRef) return 0;
    if (enqRef === soRef) return 1;
    const ph = /^ph:/.test(enqRef) ? enqRef : /^ph:/.test(soRef) ? soRef : null;
    const acct = /^acct:/.test(enqRef) ? enqRef : /^acct:/.test(soRef) ? soRef : null;
    if (ph && acct && accountsOf.has(ph) && accountsOf.get(ph).has(acct)) return accountsOf.get(ph).size > 1 ? 0.6 : 0.9;
    // two numbers on one account, or two accounts on one number: not tied by these rules
    return 0;
  }
  return { who, accountsOf, phonesOf };
}

// events: rows of inv_demand_events (id, event_type, part_key, customer_ref, qty, qty_known, outcome, attrs, occurred_at, idem_key, source_id)
// -> { links: [...], report }
function match(events, opts = {}) {
  const p = { ...POLICY, ...opts };
  const windowMs = p.windowDays * DAY;
  const list = (events || []).filter((e) => e && e.part_key && e.id != null && Number.isFinite(ms(e.occurred_at)));
  const ids = identities(list);
  const report = { enquiries: 0, noCustomer: 0, session: 0, evidence: 0, review: 0, unmatched: 0 };

  // Orders, net of cancels, per part.
  const soKey = (e) => String(e.idem_key || '').replace(/^(so|socan):/, '');
  const net = new Map();
  for (const e of list) {
    if (e.event_type !== 'so_confirmed' && e.event_type !== 'so_cancelled') continue;
    const k = soKey(e);
    const x = net.get(k) || { conf: null, qty: 0, cancelled: 0 };
    if (e.event_type === 'so_confirmed') {
      x.conf = e;
      x.qty += num(e.qty);
    } else x.cancelled += num(e.qty);
    net.set(k, x);
  }
  const ordersByPart = new Map();
  for (const x of net.values()) {
    if (!x.conf || x.qty - x.cancelled <= 0) continue;
    const o = { id: x.conf.id, part: x.conf.part_key, customer: x.conf.customer_ref || null, at: ms(x.conf.occurred_at), qty: x.qty - x.cancelled };
    if (!o.customer) continue;
    if (!ordersByPart.has(o.part)) ordersByPart.set(o.part, []);
    ordersByPart.get(o.part).push(o);
  }
  for (const v of ordersByPart.values()) v.sort((a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id)));

  const firstOrder = (part, customer, from, to) => {
    for (const o of ordersByPart.get(part) || []) {
      if (o.at < from || o.at > to) continue;
      const w = ids.who(customer, o.customer);
      if (w > 0) return { o, w };
    }
    return null;
  };

  const enquiries = list.filter((e) => e.event_type === 'enquiry').map((e) => ({ ...e, at: ms(e.occurred_at) }));
  const answers = list.filter((e) => e.event_type === 'enquiry_answered' && e.outcome === 'ordered').map((e) => ({ ...e, at: ms(e.occurred_at) }));
  const links = [];
  const done = new Set();
  const qtyOf = (e, o) => (e.qty_known === false || !num(e.qty) ? o.qty : Math.min(num(e.qty), o.qty));

  // 1. Session: "order" said on the enquiry.
  for (const a of answers.sort((x, y) => x.at - y.at)) {
    const hit = firstOrder(a.part_key, a.customer_ref, a.at, a.at + windowMs);
    if (!hit) continue;
    for (const e of enquiries) {
      if (done.has(String(e.id)) || e.part_key !== a.part_key || e.at > a.at || e.at < a.at - windowMs) continue;
      if (!e.customer_ref || ids.who(e.customer_ref, a.customer_ref) === 0) continue;
      done.add(String(e.id));
      report.session++;
      links.push({
        enquiry_id: e.id,
        so_id: hit.o.id,
        linked_qty: qtyOf(e, hit.o),
        method: 'session',
        score: 1,
        status: 'auto',
        evidence: { answered_at: new Date(a.at).toISOString(), order_at: new Date(hit.o.at).toISOString(), hours_after_ask: r4((hit.o.at - e.at) / 3600e3), asked: num(e.qty), ordered: hit.o.qty },
      });
    }
  }

  // 2. Evidence: same customer, same part, first order after the ask.
  for (const e of enquiries) {
    report.enquiries++;
    if (done.has(String(e.id))) continue;
    if (!e.customer_ref) {
      report.noCustomer++;
      continue;
    }
    const hit = firstOrder(e.part_key, e.customer_ref, e.at, e.at + windowMs);
    if (!hit) {
      report.unmatched++;
      continue;
    }
    const days = (hit.o.at - e.at) / DAY;
    const whenF = 1 - (0.5 * days) / p.windowDays;
    const asked = num(e.qty);
    const qtyF = e.qty_known === false || !asked || hit.o.qty <= asked ? 1 : Math.max(0.5, asked / hit.o.qty);
    const score = r4(hit.w * whenF * qtyF);
    const status = score >= p.reviewBelow ? 'auto' : 'review';
    if (status === 'review') report.review++;
    report.evidence++;
    done.add(String(e.id));
    links.push({
      enquiry_id: e.id,
      so_id: hit.o.id,
      linked_qty: qtyOf(e, hit.o),
      method: 'evidence',
      score: Math.min(1, Math.max(0, score)),
      status,
      evidence: { who: hit.w === 1 ? 'same customer' : hit.w === 0.9 ? 'same customer through their number' : 'number tied to more than one account', days_after_ask: r4(days), asked, ordered: hit.o.qty, factors: { who: hit.w, when: r4(whenF), qty: r4(qtyF) } },
    });
  }
  return { links, report };
}

// Reads the events of from..to (+ the window after, where the orders are), writes new links.
// deps: { query, from, to?, policy? } -> { runId, written, report }
async function run({ query, from, to = Date.now(), policy = {} } = {}) {
  if (typeof query !== 'function') throw new Error('matcher needs a query function');
  const p = { ...POLICY, ...policy };
  const r0 = await query("INSERT INTO inv_runs (kind) VALUES ('match') RETURNING id", []);
  const runId = r0 && r0.rows && r0.rows[0] ? r0.rows[0].id : null;
  try {
    const readFrom = new Date(ms(from) - p.windowDays * DAY).toISOString();
    const readTo = new Date(ms(to) + p.windowDays * DAY).toISOString();
    const res = await query(
      `SELECT id, idem_key, event_type, source_id, part_key, customer_ref, qty, qty_known, outcome, attrs, occurred_at
         FROM inv_demand_events WHERE occurred_at >= $1 AND occurred_at < $2 ORDER BY occurred_at, id`,
      [readFrom, readTo],
    );
    const fromMs = ms(from);
    const toMs = ms(to);
    const { links: all, report } = match((res && res.rows) || [], p);
    // Only asks inside from..to: the margin before is read for the session's earlier asks, not linked twice.
    const byId = new Map(((res && res.rows) || []).map((e) => [String(e.id), ms(e.occurred_at)]));
    const links = all.filter((l) => {
      const t = byId.get(String(l.enquiry_id));
      return t >= fromMs && t <= toMs;
    });
    let written = 0;
    if (links.length) {
      const w = await query(
        `INSERT INTO inv_demand_links (enquiry_id, so_id, linked_qty, method, score, status, evidence)
         SELECT enquiry_id, so_id, linked_qty, method, score, status, evidence
           FROM jsonb_to_recordset($1::jsonb) AS x(enquiry_id bigint, so_id bigint, linked_qty numeric, method text, score numeric, status text, evidence jsonb)
         ON CONFLICT (enquiry_id, so_id) DO NOTHING`,
        [JSON.stringify(links)],
      );
      written = (w && (w.rowCount != null ? w.rowCount : w.affectedRows)) || 0;
    }
    const counts = { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(), links: links.length, written, ...report };
    await query("UPDATE inv_runs SET status = 'ok', finished_at = now(), counts = $2 WHERE id = $1", [runId, JSON.stringify(counts)]);
    return { runId, written, links: links.length, report };
  } catch (e) {
    await query("UPDATE inv_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1", [runId, String((e && e.message) || e).slice(0, 200)]).catch(() => {});
    throw e;
  }
}

module.exports = { match, identities, run, POLICY };
