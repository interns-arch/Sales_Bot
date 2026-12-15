'use strict';
// LOSS BILLING AND DISCOUNT REQUESTS MADE ON THE DEALER PORTAL, DECIDED BY PRATEEK SIR ON WHATSAPP (founder, 30 Nov:
// "i want when any discount approval and loss billing approval come on dealer portal and made on dealer portal also
// bot send approval to prateek sir whatsapp and on his approve or reject work like how bot request do" -> "i want
// diffrent api for loss billing and discount approval" -> "build it").
//
// The portal calls POST /api/portal/loss-approval or /api/portal/discount-approval (console/server) when someone
// raises one there. The bot sends Prateek Sir a card — LOSS-n or DISC-n, with Approve / Reject — and his OK or NO is
// pressed on the portal with the Super Admin login (dealerPortal.reviewLossRequest / reviewDiscountRule), read back,
// and the person who raised it is told. A request the bot raised itself is left to the bot's own flow (lossPortal,
// discount DSC-…), so nothing reaches him twice. Every 30 minutes the portal's pending lists are read as a backup.
const store = require('../store');
const chatState = require('./chatState');

const DAY = 24 * 60 * 60 * 1000;
const items = chatState.slot('portalApprovals', { maxAgeMs: 30 * DAY }); // LOSS-n / DISC-n -> request
const seen = chatState.slot('portalApprovalSeen', { maxAgeMs: 30 * DAY }); // 'loss:REQ-…' / 'disc:6191' -> { id, at }
const BACKUP_MS = 30 * 60 * 1000;
const SETTLE_MS = Number(process.env.PORTAL_APPROVAL_SETTLE_MS || 30 * 1000); // the bot's own request is recorded first
let timer = null;

const s = (v, n = 200) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => (v == null || v === '' || isNaN(Number(v)) ? null : Number(v));
const money = (v) => (num(v) == null ? '-' : '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }));
const pct = (v) => (num(v) == null ? '-' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }) + '%');
const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);

// Who decides: Prateek Sir (the loss billing approvers, core/lossBilling).
function deciders() {
  return Object.entries(require('./lossBilling').approvers()).map(([phone, name]) => ({ phone: store.normPhone(phone), name: name || 'Prateek Sir' }));
}
const isDecider = (phone) => deciders().some((d) => d.phone === store.normPhone(phone));

function nextId(prefix) {
  let n = 0;
  for (const [k] of items.entries()) if (String(k).startsWith(prefix + '-')) n = Math.max(n, parseInt(String(k).split('-')[1], 10) || 0);
  return `${prefix}-${n + 1}`;
}

// ---- what the portal sends, checked ----
function checkLoss(e) {
  e = e || {};
  const ref = s(e.request_number || e.request_id || e.requestNumber || e.id, 60);
  if (!ref) return { error: 'request_number is missing' };
  const lines = (Array.isArray(e.lines) ? e.lines : []).slice(0, 200).map((l) => ({
    partNo: s(l.part_no || l.partNo || l.part_number, 60),
    name: s(l.part_name || l.name || l.description, 80),
    qty: num(l.qty ?? l.quantity),
    mrp: num(l.mrp),
    sale: num(l.sale_price ?? l.rate ?? l.price),
    gst: num(l.gst_percent ?? l.gst),
    cost: num(l.purchase_cost ?? l.cost),
    margin: num(l.margin_percent ?? l.margin),
    minPrice: num(l.min_price ?? l.minimum_price ?? l.min_allowed_price),
    loss: num(l.loss ?? l.loss_amount),
  }));
  return {
    ev: {
      kind: 'loss',
      ref,
      customer: s(e.customer_name || e.customer, 120) || null,
      dealerId: num(e.dealer_id),
      customerMobile: ten(e.customer_mobile) || null,
      orderRef: s(e.order_reference || e.order_id || e.order_ref, 60) || null,
      branch: s(e.branch, 80) || null,
      reason: s(e.reason, 300) || null,
      remarks: s(e.remarks, 400) || null,
      totalLoss: num(e.total_loss),
      byLogin: s(e.raised_by_login || e.requested_by_username || e.raised_by, 60) || null,
      byMobile: ten(e.raised_by_mobile || e.requested_by_mobile) || null,
      lines,
    },
  };
}

function checkDiscount(e) {
  e = e || {};
  const ref = s(e.rule_id || e.id || e.request_id, 60);
  if (!ref) return { error: 'rule_id is missing' };
  const value = num(e.discount_percent ?? e.discount_value ?? e.percent);
  if (value == null) return { error: 'discount_percent is missing' };
  return {
    ev: {
      kind: 'discount',
      ref,
      customer: s(e.customer_name || e.customer, 120) || null,
      dealerId: num(e.dealer_id),
      allCustomers: e.all_customers === true || String(e.all_customers) === 'true',
      brand: s(e.brand, 60) || null,
      partNo: s(e.part_no || e.partNo, 60) || null,
      value,
      oldValue: num(e.old_percent ?? e.old_discount_percent),
      from: s(e.valid_from, 30) || null,
      to: s(e.valid_to, 30) || null,
      reason: s(e.reason, 300) || null,
      byLogin: s(e.raised_by_login || e.requested_by_username || e.raised_by, 60) || null,
      byMobile: ten(e.raised_by_mobile || e.requested_by_mobile) || null,
      metadata: e.rule_metadata && typeof e.rule_metadata === 'object' ? e.rule_metadata : null,
    },
  };
}

// ---- the card Prateek Sir gets ----
function who(r) {
  return r.byLogin || (r.byMobile ? '+91 ' + r.byMobile : 'the Dealer Portal');
}
function lossText(r) {
  const rows = r.lines.map((l, i) => {
    const bits = [`${i + 1}. ${l.partNo || '?'}${l.name ? ' — ' + l.name : ''} × ${l.qty ?? '?'}`, `   MRP ${money(l.mrp)} · sale ${money(l.sale)}${l.gst != null ? ' (GST ' + pct(l.gst) + ')' : ''} · cost ${money(l.cost)}`];
    const tail = [l.margin != null ? 'margin ' + pct(l.margin) : null, l.minPrice != null ? 'min price ' + money(l.minPrice) : null, l.loss != null ? 'loss ' + money(l.loss) : null].filter(Boolean);
    if (tail.length) bits.push('   ' + tail.join(' · '));
    return bits.join('\n');
  });
  return (
    `📉 *${r.id} — loss billing request from the Dealer Portal*\n` +
    `Portal request: ${r.ref}\n` +
    `Customer: *${r.customer || '-'}*${r.customerMobile ? ' (+91 ' + r.customerMobile + ')' : ''}\n` +
    (r.orderRef ? `Order: ${r.orderRef}\n` : '') +
    (r.branch ? `Branch: ${r.branch}\n` : '') +
    `Raised by: ${who(r)}\n` +
    (r.reason ? `Why: "${r.reason}"\n` : '') +
    (rows.length ? `\nParts (${rows.length}):\n${rows.join('\n')}\n` : '') +
    (r.totalLoss != null ? `\nTotal loss: *${money(r.totalLoss)}*\n` : '') +
    `\nReply *OK ${r.id}* to approve it on the Dealer Portal, or *NO ${r.id} <reason>* to reject it.`
  );
}
function discountText(r) {
  const on = [r.brand ? 'brand ' + r.brand : null, r.partNo ? 'part ' + r.partNo : null].filter(Boolean).join(', ') || 'all parts';
  return (
    (r.source === 'bot' ? `🏷️ *${r.id} — discount for your Super Admin approval*\n` : `🏷️ *${r.id} — discount request from the Dealer Portal*\n`) +
    `Portal rule${(r.refs || []).length > 1 ? 's' : ''}: ${(r.refs || [r.ref]).map((x) => '#' + x).join(', ')}\n` +
    (r.okBy ? `✅ Approved by ${r.okBy} — now needs your Super Admin approval\n` : '') +
    `Customer: *${r.allCustomers ? 'all customers' : r.customer || '-'}*\n` +
    `On: ${on}\n` +
    (r.value != null ? `Discount: *${pct(r.value)}*${r.oldValue != null ? ' (now ' + pct(r.oldValue) + ')' : ''}\n` : '') +
    ((r.lines || []).length ? r.lines.map((l, i) => `${i + 1}. ${l}`).join('\n') + '\n' : '') +
    (r.from || r.to ? `Valid: ${r.from || 'now'} to ${r.to || 'no end date'}\n` : '') +
    `Raised by: ${who(r)}\n` +
    (r.reason ? `Why: "${r.reason}"\n` : '') +
    `\nReply *OK ${r.id}* to approve it on the Dealer Portal, or *NO ${r.id}* to reject it.`
  );
}

// An order the bot is waiting on for this loss request (its own approval flow follows it). The order a request was
// raised for is named in its remarks ("ORD-…") or kept on the order as lossPortal.requestNumber.
function waitedOn(ref) {
  return store.orders().some((o) => o && ['lossPortal', 'lossQueued'].includes(o.status) && o.lossPortal && String(o.lossPortal.requestNumber) === String(ref));
}

// ---- is it the bot's own? ----
async function botsOwn(ev) {
  const portal = require('../integrations/dealerPortal');
  if (ev.kind === 'loss') {
    if (store.orders().some((o) => o && o.lossPortal && String(o.lossPortal.requestNumber) === ev.ref)) return true;
    let fromBot = /\(WhatsApp bot/i.test(ev.remarks || '');
    if (!fromBot && !ev.remarks) {
      const st = await portal.lossApprovalStatus(ev.ref, 'approver').catch(() => null);
      fromBot = Boolean(st && st.raw && /\(WhatsApp bot/i.test(String(st.raw.remarks || '')));
    }
    // RAISED BY THE BOT, BUT NO ORDER OF ITS OWN WAITS ON IT (15 Dec, live: ORD-2633's request was sent again by hand after
    // the bot had given up on it — the bot "left it to its own approval" and Prateek Sir got no card). Its own approval
    // flow only follows an order waiting on that request; without one it is a card like any portal request.
    if (fromBot && !waitedOn(ev.ref)) {
      store.log('portal-approval', `loss:${ev.ref}: raised by the bot, but no order of its waits on it — a card for Prateek Sir`);
      return false;
    }
    return fromBot;
  }
  const meta = ev.metadata || ((await portal.listDiscountRules().catch(() => [])).find((x) => String(x.rule_id || x.id) === ev.ref) || {}).rule_metadata || null;
  return Boolean(meta && (meta.source || meta.requestId));
}

// One request from the portal (the API, or the backup read). -> { accepted, id?, why? } at once; the card follows.
function take(bot, ev, { source = 'api' } = {}) {
  const key = ev.kind + ':' + ev.ref;
  const had = seen.get(key);
  // One once left to the bot's own approval is looked at again while nothing waits on it (15 Dec, ORD-2633).
  if (had && !(had.id === 'bot' && ev.kind === 'loss' && !waitedOn(ev.ref))) return { accepted: true, id: had.id || null, already: true };
  seen.set(key, { id: null, at: Date.now() });
  store.save();
  setTimeout(() => handle(bot, ev, key, source).catch((e) => store.log('portal-approval', `${key}: failed — ` + String((e && e.message) || e).slice(0, 160))), source === 'api' ? SETTLE_MS : 0).unref?.();
  return { accepted: true };
}

// EVERY LOSS CARD COMPLETE (founder, 15 Dec: "why loss card has incomplete detail, make sure from now bot always give
// complete detail"; live LOSS-17 showed "Customer: -" and no parts). What the portal's call left out — the customer,
// the parts with MRP / sale / cost / margin, who raised it, the total loss — is read from the portal's own copy of the
// request; a bot order the request names fills the customer and order if still missing.
async function completeLoss(ev) {
  const out = { ...ev, lines: ev.lines || [] };
  const missing = () => !out.customer || !out.lines.length || out.totalLoss == null || (!out.byLogin && !out.byMobile);
  if (missing()) {
    const st = await require('../integrations/dealerPortal').lossApprovalStatus(ev.ref, 'approver').catch(() => null);
    const raw = (st && st.raw) || {};
    out.customer = out.customer || s(raw.dealer_name || raw.customer_name, 120) || null;
    out.dealerId = out.dealerId || num(raw.dealer_id);
    out.byLogin = out.byLogin || s(raw.sales_agent_name || raw.requested_by_name || raw.requested_by_username, 60) || null;
    out.reason = out.reason || s(raw.reason, 300) || null;
    out.remarks = out.remarks || s(raw.remarks, 400) || null;
    if (!out.lines.length && Array.isArray(raw.order_lines)) {
      out.lines = raw.order_lines.slice(0, 200).map((l) => {
        const qty = num(l.qty ?? l.quantity);
        const exTax = num(l.sale_price_ex_tax ?? l.unit_price);
        const cost = num(l.purchase_price ?? l.last_purchase_price);
        return {
          partNo: s(l.part_no, 60),
          name: s(l.part_name, 80),
          qty,
          mrp: num(l.mrp),
          sale: num(l.invoice_unit_price_incl_gst ?? l.unit_price),
          gst: num(l.tax_percent),
          cost,
          margin: num(l.margin_percent),
          minPrice: num(l.minimum_allowed_unit_price),
          loss: cost != null && exTax != null && qty && cost > exTax ? Math.round((cost - exTax) * qty * 100) / 100 : null,
        };
      });
    }
  }
  if (out.totalLoss == null && out.lines.some((l) => l.loss != null)) out.totalLoss = Math.round(out.lines.reduce((a, l) => a + (l.loss || 0), 0) * 100) / 100;
  const order = !out.orderRef || !out.customer ? orderNamed(out) : null;
  if (order) {
    out.orderRef = out.orderRef || order.id;
    out.customer = out.customer || (order.portalCustomer && order.portalCustomer.name) || null;
  }
  return out;
}

// THE ORDER IT NAMES FOLLOWS IT AGAIN (founder, 15 Dec: "why bot not update this customer order status as approved";
// live ORD-2633 stayed "lossFailed" after its request REQ-20261215-A25AB2 was sent again and approved, and order 5457
// placed). A bot order that had given up on its loss request (lossFailed) is put back on the bot's own loss flow with
// this request: once decided, that flow finds the order the portal made, marks it placed with its SO, and tells the
// agent and the approvers as for any loss order.
function adopt(bot, ev) {
  const order = orderNamed(ev);
  if (!order || order.status !== 'lossFailed') return null;
  const lines = ((order.lossDetail || order.loss || {}).lines || []).map((l) => l.partNo || l.part_no).filter(Boolean);
  order.status = 'lossPortal';
  order.approvalKind = 'loss';
  order.lossPortal = { requestNumber: ev.ref, at: Date.now(), lines, as: 'sales', withPayload: true, adopted: true };
  store.save();
  store.log('portal-approval', `loss:${ev.ref}: ${order.id} follows it again (was lossFailed)`);
  try { require('./lossPortal').start(bot); } catch (_) {}
  return order;
}

async function handle(bot, ev, key, source) {
  if (await botsOwn(ev)) {
    seen.set(key, { id: 'bot', at: Date.now() });
    store.save();
    store.log('portal-approval', `${key}: raised by the bot itself — left to its own approval`);
    return null;
  }
  if (ev.kind === 'loss') ev = await completeLoss(ev);
  if (ev.kind === 'loss') adopt(bot, ev);
  const id = nextId(ev.kind === 'loss' ? 'LOSS' : 'DISC');
  const r = { id, ...ev, status: 'queued', queued: true, source, at: Date.now() };
  items.set(id, r);
  seen.set(key, { id, at: Date.now() });
  store.save();
  store.log('portal-approval', `${id}: ${ev.kind} ${ev.ref} (${r.customer || '-'}, by ${who(r)}, via ${source}) queued for Prateek Sir`);
  await pump(bot);
  return id;
}

// ---- ONE AT A TIME (founder, 30 Nov: "every customer discount aur loss billing approval come one by one") ----
// Every request is its own card, and only one is with Prateek Sir at a time: the next (oldest first) goes when he
// answers, or when the one with him is decided on the portal by hand. Nothing is dropped or closed for waiting.
// A card that could not reach him stays first in line and is tried again at the next backup read.
const waiting = () => [...items.entries()].filter(([, r]) => r && r.queued && r.status === 'queued').sort((a, b) => (a[1].at || 0) - (b[1].at || 0) || (parseInt(a[0].split('-')[1], 10) || 0) - (parseInt(b[0].split('-')[1], 10) || 0));
// NO QUEUE ANY MORE (founder, 9 Dec: "bot not hold in queue approval from dealer portal, bot sent all one by one even
// prateek sir approve or not" — Arun Sir's OK on Kamla Motors, DISC-22, waited behind three unanswered loss cards).
// Every card goes as it comes; his OK / NO on any open card works. PORTAL_APPROVAL_ONE_BY_ONE=true brings the
// 30 Nov queue back.
const oneByOne = () => /^(1|true|on|yes)$/i.test(String(process.env.PORTAL_APPROVAL_ONE_BY_ONE || ''));
const withHim = () => (oneByOne() ? [...items.entries()].find(([, r]) => r && r.queued && r.status === 'open') || null : null);
let pumping = null;
function pump(bot) {
  if (pumping) return pumping.then(() => (withHim() || !waiting().length ? null : pump(bot)));
  // The lock is let go after the run, never inside it (a run with nothing to do ends before `pumping` is set).
  const run = (async () => {
    try {
      await null;
      if (withHim()) return null;
      const next = waiting()[0];
      if (!next) return null;
      const batch = oneByOne() ? [next] : waiting();
      let first = null;
      for (const [id, r] of batch) {
        const more = oneByOne() ? waiting().length - 1 : 0;
        const sent = await sendCard(bot, r, more);
        if (!sent) continue; // stays queued, tried again at the next backup read
        r.status = 'open';
        r.sentAt = Date.now();
        items.set(id, r);
        store.save();
        first = first || id;
      }
      return first;
    } finally {
      if (pumping === run) pumping = null;
    }
  })();
  pumping = run;
  return run;
}

async function sendCard(bot, r, more) {
  const base = r.kind === 'loss' ? lossText(r) : discountText(r);
  const text = more > 0 ? base.replace(/\n\nReply \*OK /, `\n\n⏳ ${more} more waiting — the next comes after you answer this one.\n\nReply *OK `) : base;
  let sent = 0;
  for (const d of deciders()) {
    try {
      const head = r.source === 'bot' ? 'Discount for Super Admin approval — details follow' : r.kind === 'loss' ? 'Loss billing request — details follow' : 'Discount request — details follow';
      await require('./escalation').ensureWindow(bot.transport, d.phone, head, r.customer || '').catch(() => {});
      await bot.sendForApproval(d.phone, text, r.id);
      sent++;
    } catch (e) {
      store.log('portal-approval', `${r.id}: could not reach ${d.name}: ${String((e && e.message) || e).slice(0, 80)}`);
    }
  }
  store.log('portal-approval', `${r.id}: ${r.kind} ${(r.refs || [r.ref]).join(', ')} (${r.customer || '-'}) sent to ${sent} approver(s)${more > 0 ? `, ${more} more waiting` : ''}`);
  if (sent) {
    if (r.source === 'bot') require('./approvalLog').record({ kind: 'discount', id: r.id, event: 'sent for Super Admin approval', by: r.okBy || null, customer: r.customer, detail: `${typeof r.botRequest === 'string' ? r.botRequest : ''} rule(s) ${(r.refs || [r.ref]).map((x) => '#' + x).join(', ')}` });
    else require('./approvalLog').record({ kind: r.kind === 'loss' ? 'portalLoss' : 'portalDiscount', id: r.id, event: 'requested', by: who(r), customer: r.customer, detail: `portal ${r.kind === 'loss' ? 'request' : 'rule'} ${r.ref}` });
  }
  return sent;
}
// After his answer, the next card a moment later — his confirmation comes first.
const pumpSoon = (bot) => setTimeout(() => pump(bot).catch((e) => store.log('portal-approval', 'next card failed: ' + String((e && e.message) || e).slice(0, 120))), Number(process.env.PORTAL_APPROVAL_NEXT_MS || 4000)).unref?.();

// ---- the bot's own discount, after Arun Sir's OK (founder, 30 Nov: "i want when arun sir approve the discount bot
// send that approval to prateek sir for super admin approval on that discount") ----
// The rule(s) are on the portal PENDING; Prateek Sir gets one DISC-n card, and his OK puts them live with the Super
// Admin login. -> the card id, or null when nobody could be asked.
async function askSuper(bot, { refs, customer, value = null, oldValue = null, brand = null, partNo = null, lines = [], okBy = null, byName = null, byMobile = null, label = null }) {
  refs = (refs || []).map(String).filter(Boolean);
  if (!refs.length || !deciders().length) return null;
  const id = nextId('DISC');
  const r = { id, kind: 'discount', ref: refs[0], refs, customer: customer || null, value, oldValue, brand, partNo, lines, okBy, byLogin: byName, byMobile: ten(byMobile) || null, botRequest: label || true, status: 'queued', queued: true, source: 'bot', at: Date.now() };
  items.set(id, r);
  for (const ref of refs) seen.set('discount:' + ref, { id, at: Date.now() });
  store.save();
  store.log('portal-approval', `${id}: ${label || 'discount'} rule(s) ${refs.join(', ')} approved by ${okBy || '?'} — queued for Super Admin approval`);
  await pump(bot);
  return id;
}

// ---- his OK / NO ----
async function press(r, yes, why) {
  const portal = require('../integrations/dealerPortal');
  const want = yes ? 'APPROVED' : 'REJECTED';
  if (r.kind === 'loss') {
    let err = null;
    try {
      await portal.reviewLossRequest(r.ref, yes ? 'approve' : 'reject', why);
    } catch (e) {
      err = e;
    }
    const st = await portal.lossApprovalStatus(r.ref, 'approver').catch(() => null);
    const now = st && st.status;
    if (now === want) return { done: true };
    if (now && now !== 'PENDING') return { done: false, already: now };
    if (err && /already processed/i.test(String(err.message || err))) return { done: false, already: 'decided' };
    return { done: false, why: err ? String(err.message || err) : 'the portal still shows ' + (now || 'nothing') };
  }
  const refs = r.refs && r.refs.length ? r.refs : [r.ref];
  const left = [];
  let already = null;
  for (const ref of refs) {
    try {
      await portal.reviewDiscountRule(ref, yes ? 'approve' : 'reject');
    } catch (e) {
      const now = String(e && e.stillStatus ? e.stillStatus : '').toUpperCase();
      if (now && now !== 'PENDING') already = already || now;
      else left.push({ ref, why: String((e && e.message) || e) });
    }
  }
  if (!left.length) return already && refs.length === 1 ? { done: false, already } : { done: true };
  if (left.length < refs.length) return { done: true, partial: left.map((x) => x.ref) };
  return { done: false, why: left[0].why };
}

const said = (st) => (/APPROV/.test(st) ? 'approved' : /REJECT/.test(st) ? 'rejected' : /CANCEL/.test(st) ? 'cancelled' : 'decided');

// "OK LOSS-3", "NO DISC-2 rate galat", or the Approve / Reject button. -> reply text for him, or null.
async function decide(bot, m) {
  if (!isDecider(m.from)) return null;
  const raw = String(m.buttonId || m.body || '').trim();
  const idm = raw.match(/\b(LOSS|DISC)-\d+\b/i);
  if (!idm) return null;
  const id = idm[0].toUpperCase();
  const r = items.get(id);
  if (!r) return `${id} not found.`;
  if (r.status === 'queued') return `${id} comes after the card you have now — answer that one first.`;
  if (r.status !== 'open') return `${id} was already ${r.status}.`;
  const rest = raw.replace(idm[0], ' ').trim();
  const verb = (rest.split(/\s+/)[0] || '').toLowerCase();
  const yes = /^(ok|okay|yes|haan|ha|approve|approved|done|theek|thik)$/.test(verb);
  const no = /^(no|nahi|nhi|reject|rejected|mat|cancel)$/.test(verb);
  if (!yes && !no) return `${id}: reply *OK ${id}* to approve, or *NO ${id} <reason>* to reject.`;
  const why = no ? rest.replace(/^\S+\s*/, '').slice(0, 300) : '';
  const portal = require('../integrations/dealerPortal');
  if (!portal.hasApprover()) return `${id} (${r.ref}) can be decided only on the Dealer Portal for now.`;
  const name = (deciders().find((d) => d.phone === store.normPhone(m.from)) || {}).name || 'Prateek Sir';
  const res = await press(r, yes, why).catch((e) => ({ done: false, why: String((e && e.message) || e) }));
  if (!res.done) {
    if (res.already) {
      r.status = 'already ' + said(res.already) + ' on the portal';
      items.set(id, r);
      store.save();
      pumpSoon(bot);
      return `${id} (${r.ref}) is already ${said(res.already)} on the Dealer Portal.`;
    }
    store.log('portal-approval', `${id}: ${yes ? 'approve' : 'reject'} for ${name} not confirmed on the portal: ${String(res.why).slice(0, 200)} — checking again`);
    // THE PORTAL ANSWERED AN ERROR — IT MAY STILL HAVE DONE IT (founder, 30 Nov: "why loss billing not approved"; live,
    // LOSS-1 / REQ-20261130-795927: approve answered HTTP 502, he was told "please do it there", and two minutes later
    // the portal showed it APPROVED). Looked at again for five minutes; he hears how it ended.
    r.status = 'checking';
    items.set(id, r);
    store.save();
    recheck(bot, r, id, yes, why, name, m.from, 0);
    return `${id} (${r.ref}): Dealer Portal abhi jawab nahi de raha — main agle 5 minute check karta rahunga; ${yes ? 'approve' : 'reject'} hote hi yahin bata dunga.`;
  }
  return finish(bot, r, id, yes, why, name, m.from, res);
}

// What the portal shows for it now: 'APPROVED' | 'REJECTED' | 'PENDING' | other | null.
async function statusNow(r) {
  const portal = require('../integrations/dealerPortal');
  if (r.kind === 'loss') {
    const st = await portal.lossApprovalStatus(r.ref, 'approver').catch(() => null);
    return st ? st.status : null;
  }
  const rows = await portal.listDiscountRules().catch(() => null);
  if (!rows) return null;
  const refs = r.refs && r.refs.length ? r.refs : [r.ref];
  const all = refs.map((ref) => String(((rows.find((x) => String(x.rule_id || x.id) === String(ref)) || {}).approval_status) || '').toUpperCase());
  return all.every((s) => s === all[0]) ? all[0] || null : 'PENDING';
}

let RECHECK_MS = [30 * 1000, 90 * 1000, 180 * 1000];
function recheck(bot, r, id, yes, why, name, from, i) {
  const timer = setTimeout(async () => {
    try {
      const want = yes ? 'APPROVED' : 'REJECTED';
      const now = await statusNow(r);
      const tell = async (text) => {
        await require('./escalation').ensureWindow(bot.transport, from, 'Approval update', id).catch(() => {});
        await bot.transport.sendText(from, text).catch(() => null);
      };
      if (now === want) {
        store.log('portal-approval', `${id}: the portal shows ${now} after all — done for ${name}`);
        await tell(await finish(bot, r, id, yes, why, name, from, { done: true }));
        return;
      }
      if (now && now !== 'PENDING') {
        r.status = 'already ' + said(now) + ' on the portal';
        items.set(id, r);
        store.save();
        pumpSoon(bot);
        await tell(`${id} (${r.ref}) Dealer Portal pe ${said(now)} dikh raha hai.`);
        return;
      }
      if (i + 1 < RECHECK_MS.length) return recheck(bot, r, id, yes, why, name, from, i + 1);
      r.status = 'open';
      items.set(id, r);
      store.save();
      store.log('portal-approval', `${id}: still ${now || 'not readable'} on the portal after 5 minutes — back to ${name}`);
      await tell(`${id} (${r.ref}): 5 minute baad bhi Dealer Portal pe ${yes ? 'approve' : 'reject'} nahi hua — *${yes ? 'OK' : 'NO'} ${id}* dobara bhejiye ya portal pe kar dijiye.`);
    } catch (e) {
      store.log('portal-approval', `${id}: recheck failed: ` + String((e && e.message) || e).slice(0, 120));
    }
  }, RECHECK_MS[i]);
  if (timer.unref) timer.unref();
}

// Done on the portal: recorded, the one who raised it told, the next card sent. -> the line for him.
async function finish(bot, r, id, yes, why, name, from, res) {
  r.status = yes ? 'approved' : 'rejected';
  r.decidedBy = name;
  r.decidedAt = Date.now();
  if (why) r.why = why;
  items.set(id, r);
  store.save();
  store.log('portal-approval', `${id}: ${r.kind} ${r.ref} ${r.status} on the portal for ${name}${why ? ' (' + why.slice(0, 80) + ')' : ''}`);
  require('./approvalLog').record({ kind: r.kind === 'loss' ? 'portalLoss' : 'portalDiscount', id, event: r.status, by: `${name} (WhatsApp → Dealer Portal)`, customer: r.customer, detail: `portal ${r.kind === 'loss' ? 'request' : 'rule'} ${r.ref}` });
  await tellRaiser(bot, r, yes, why, name, from);
  pumpSoon(bot);
  if (res.partial) return `⚠️ ${id}: ${res.partial.map((x) => '#' + x).join(', ')} could not be ${yes ? 'approved' : 'rejected'} on the Dealer Portal just now — please do ${res.partial.length > 1 ? 'those' : 'that one'} there; the rest are done.`;
  const what = r.kind === 'loss' ? 'loss billing' : 'discount';
  return yes
    ? `✅ ${id} (${r.ref}): ${what} for ${r.allCustomers ? 'all customers' : r.customer || 'the customer'} approved on the Dealer Portal.${r.byMobile ? ' ' + who(r) + ' has been told.' : ''}`
    : `❌ ${id} (${r.ref}): ${what} for ${r.allCustomers ? 'all customers' : r.customer || 'the customer'} rejected on the Dealer Portal.${r.byMobile ? ' ' + who(r) + ' has been told.' : ''}`;
}

// The one who raised it on the portal, told on WhatsApp — when the portal gave their mobile.
// The bot order a loss request names ("Loss billing on ORD-2633 (WhatsApp bot)", or its order reference), or null.
function orderNamed(r) {
  const m = [r.orderRef, r.remarks, r.reason].map((x) => String(x || '').match(/\bORD-\d+\b/i)).find(Boolean);
  if (!m) return null;
  return store.orders().find((o) => o && String(o.id).toUpperCase() === m[0].toUpperCase()) || null;
}
// Who punched it: the staff chat it was made in, else the agent named on it. -> 10 digits or null.
function agentOf(order) {
  const chat = ten(String(order.chatId || '').split('@')[0]);
  const sales = require('./salesOrder');
  if (chat && sales.isSalesPerson && sales.isSalesPerson('91' + chat)) return chat;
  return ten(order.punchedBy) || null;
}

async function tellRaiser(bot, r, yes, why, name, deciderPhone) {
  if (r.botRequest) return; // the bot's own discount: core/discountWatch tells the agent and the customer
  // NO NUMBER FROM THE PORTAL, BUT A BOT ORDER NAMED (15 Dec, live: ORD-2633's LOSS-17 was approved and order 5457
  // placed; Nirmal, who punched it, heard nothing — the request went in on the shared sales login, with no mobile).
  // The agent of the order it names is told.
  const order = !r.byMobile && r.kind === 'loss' ? orderNamed(r) : null;
  if (order && order.lossPortal && String(order.lossPortal.requestNumber) === String(r.ref)) return; // its loss flow tells the agent
  const agent = order ? agentOf(order) : null;
  if (order && agent && ten(deciderPhone) !== agent) {
    const text = yes
      ? `✅ *${order.id}* (${r.customer || (order.portalCustomer && order.portalCustomer.name) || 'customer'}): loss billing ${name} ne approve kar diya — Dealer Portal pe order ban raha hai.`
      : `❌ *${order.id}* (${r.customer || (order.portalCustomer && order.portalCustomer.name) || 'customer'}): loss billing ${name} ne reject kar diya${why ? ': "' + why + '"' : ''}. Order place nahi hoga.`;
    try {
      await require('./escalation').ensureWindow(bot.transport, '91' + agent, 'Loss billing — update follows').catch(() => {});
      await bot.transport.sendText('91' + agent, text);
      store.log('portal-approval', `${r.id}: ${order.id}'s agent +91${agent} told`);
    } catch (e) {
      store.log('portal-approval', `${r.id}: could not tell ${order.id}'s agent: ${String((e && e.message) || e).slice(0, 80)}`);
    }
    return;
  }
  if (!r.byMobile || ten(deciderPhone) === r.byMobile) return;
  const to = '91' + r.byMobile;
  const what = r.kind === 'loss' ? `loss billing request ${r.ref}` : `discount request ${r.ref} (${pct(r.value)})`;
  const text = yes
    ? `✅ Your ${what} for ${r.allCustomers ? 'all customers' : r.customer || 'the customer'} on the Dealer Portal is approved by ${name}.`
    : `❌ Your ${what} for ${r.allCustomers ? 'all customers' : r.customer || 'the customer'} on the Dealer Portal is rejected by ${name}${why ? ': "' + why + '"' : ''}.`;
  try {
    await require('./escalation').ensureWindow(bot.transport, to, 'Your Dealer Portal request — update follows').catch(() => {});
    await bot.transport.sendText(to, text);
  } catch (e) {
    store.log('portal-approval', `${r.id}: could not tell ${r.byMobile}: ${String((e && e.message) || e).slice(0, 80)}`);
  }
}

// ---- the backup read, every 30 minutes ----
// The portal's pending loss requests and discount rules; any not yet seen go to Prateek Sir's queue — those already
// pending when this was switched on too (founder, 30 Nov: "every customer discount aur loss billing approval").
// An open card decided on the portal by hand is closed, and he is told once.
async function backup(bot) {
  const portal = require('../integrations/dealerPortal');
  if (!portal.hasApprover() || portal.isMock) return { skipped: true };
  let fresh = 0;
  const lossRows = await portal.pendingLossRequests().catch(() => null);
  const ruleRows = await portal.listDiscountRules().catch(() => null);
  const pending = [];
  for (const row of lossRows || []) {
    const status = String(row.status || row.approval_status || '').toUpperCase();
    const c = checkLoss({ ...row, request_number: row.request_number || row.request_id || row.id, customer_name: row.customer_name || row.dealer_name, raised_by_login: row.requested_by_username || row.created_by_username || row.raised_by });
    if (c.ev) pending.push({ ev: c.ev, status });
  }
  for (const row of ruleRows || []) {
    const status = String(row.approval_status || '').toUpperCase();
    const c = checkDiscount({ ...row, rule_id: row.rule_id || row.id, discount_percent: row.discount_value, customer_name: row.customer_name || row.dealer_name || null, raised_by_login: row.requested_by_username || row.requested_by_name });
    if (c.ev) pending.push({ ev: c.ev, status });
  }
  // ONLY THE PORTAL SENDS A REQUEST FOR APPROVAL (founder, 30 Nov: "stop bot not by it's own only dealer portal send req
  // for approval of loss billing and discount"; live, LOSS-1 was found by this read, not sent by the portal). A request
  // pending on the portal becomes a card only from its own call (POST /api/portal/loss-approval, /discount-approval);
  // this read only closes cards decided on the portal by hand. PORTAL_APPROVAL_FIND=on brings the old finding back.
  const findNew = String(process.env.PORTAL_APPROVAL_FIND || '').toLowerCase() === 'on';
  for (const { ev, status } of pending) {
    const key = ev.kind + ':' + ev.ref;
    const had = seen.get(key);
    if (findNew && status === 'PENDING' && (!had || had.id === 'before')) {
      if (had) seen.delete(key);
      take(bot, ev, { source: 'backup' });
      fresh++;
    }
  }
  // Decided on the portal by hand: the card is closed.
  if (lossRows || ruleRows) {
    const now = new Map(pending.map((p) => [p.ev.kind + ':' + p.ev.ref, p.status]));
    for (const [id, r] of items.entries()) {
      if (!r || (r.status !== 'open' && r.status !== 'queued')) continue;
      if ((r.kind === 'loss' && !lossRows) || (r.kind === 'discount' && !ruleRows)) continue;
      const st = now.get(r.kind + ':' + r.ref);
      if (!st || st === 'PENDING') continue;
      const wasQueued = r.status === 'queued';
      r.status = 'already ' + said(st) + ' on the portal';
      items.set(id, r);
      if (!wasQueued) for (const d of deciders()) await bot.transport.sendText(d.phone, `ℹ️ ${id} (${r.ref}) was ${said(st)} on the Dealer Portal directly — nothing more needed.`).catch(() => null);
      store.log('portal-approval', `${id}: ${r.ref} ${st} on the portal by hand — closed`);
    }
  }
  store.save();
  await pump(bot).catch(() => null); // the next card, or one that could not reach him before
  store.log('portal-approval', `backup read: ${pending.filter((p) => p.status === 'PENDING').length} pending on the portal${findNew ? '' : ' (not taken — only a call from the portal makes a card)'}, ${fresh} new queued, ${waiting().length} waiting${withHim() ? ', 1 with Prateek Sir' : ''}`);
  return { fresh };
}

function start(bot) {
  if (timer || process.env.NODE_ENV === 'test') return;
  const run = () => backup(bot).catch((e) => store.log('portal-approval', 'backup read failed: ' + String((e && e.message) || e).slice(0, 120)));
  setTimeout(run, 2 * 60 * 1000).unref?.();
  timer = setInterval(run, BACKUP_MS);
  if (timer.unref) timer.unref();
}

module.exports = { _setRecheck: (ms) => { RECHECK_MS = ms; }, _statusNow: statusNow, pump, checkLoss, checkDiscount, take, askSuper, decide, backup, start, isDecider, get: (id) => items.get(String(id || '').toUpperCase()) || null, _lossText: lossText, _discountText: discountText };
