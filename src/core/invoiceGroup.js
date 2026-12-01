'use strict';
// EVERY CUSTOMER'S BILL IN THE "SALES INVOICE" GROUP (founder, 1 Dec: "i want on this group bot send all invoice of
// customer with brief customer detail in caption of invoice"). The group (WhatsApp, on the group number 92170 30421,
// made 1 Dec) gets each bill PDF once, with a short caption: the bill and order, then who the customer is.
//
// Every order — the bot's own and those punched on the Dealer Portal — from the portal's status call
// (orderUpdates.onPortalEvent): "invoiced", or a later stage that carries the invoice number. Not for transfers
// between our branches (those return before this), nor for old orders the portal sends again (made over 14 days ago,
// or the call itself over 48 hours old). The PDF is often not ready the moment the bill is made: looked for again
// after 2, 10 and 30 minutes.
//
// SALES_INVOICE_GROUP in .env: the group id (digits); "off" stops it. Internal group: credit terms and due are never
// in the caption (memory: credit terms admin-only) — only who the customer is.
const store = require('../store');
const chatState = require('./chatState');

const DAY = 24 * 60 * 60 * 1000;
const DEFAULT_GROUP = '120363430505171361'; // "Sales Invoice", 1 Dec 2026
const sent = chatState.slot('invoiceGroup.sent', { maxAgeMs: 45 * DAY }); // key -> at
const trying = new Set();
const RETRY_MS = [2 * 60 * 1000, 10 * 60 * 1000, 30 * 60 * 1000];

function groupId() {
  const v = String(process.env.SALES_INVOICE_GROUP || DEFAULT_GROUP).trim();
  if (/^off$/i.test(v)) return null;
  const d = v.replace(/\D/g, '');
  return d ? 'wag-' + d + '@whapi' : null;
}
const istMs = (iso) => Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(String(iso || '')) ? iso : String(iso || '') + '+05:30') || 0;
const dash = (v) => (v === null || v === undefined || String(v).trim() === '' ? '—' : String(v).replace(/\s+/g, ' ').trim());
const fileSafe = (s) => String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();

// Short place: the last pieces of the address (area, city, state), not the whole street.
function placeOf(a) {
  const bits = [a.address, a.state_name]
    .filter(Boolean)
    .join(', ')
    .replace(/\s*\(IN\)/g, '')
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x && !/^\d{6}$/.test(x));
  const seen = new Set();
  const uniq = bits.filter((b) => (seen.has(b.toLowerCase()) ? false : seen.add(b.toLowerCase())));
  return uniq.slice(-3).join(', ');
}

// The caption: the bill, then the customer in brief.
async function captionFor({ ev, so, buyerId, mine }) {
  const portal = require('../integrations/dealerPortal');
  const a = buyerId ? (await portal.account(buyerId).catch(() => null)) || {} : {};
  const name = a.name || ev.customer_name || ev.buyer_name || 'Customer';
  const branch = buyerId ? await portal.homeBranchOf(buyerId, name).catch(() => null) : null;
  const agent = buyerId ? await require('./customerAgent').agentFor(buyerId, name).catch(() => null) : null;
  const bill = ev.invoice_no ? `🧾 *Bill ${ev.invoice_no}*` : '🧾 *Bill*';
  return [
    `${bill} — Order ${so}${ev.odoo_so_name ? ' · SO ' + ev.odoo_so_name : ''}`,
    `*${dash(name)}*`,
    'Phone: ' + dash(a.mobile || a.phone),
    'GST: ' + dash(a.gst_no),
    'Location: ' + dash(placeOf(a)),
    'Branch: ' + dash(branch && (branch.name || branch)),
    'Agent: ' + dash(agent && agent.name),
    'Order by: ' + (mine ? 'WhatsApp bot' : 'Dealer Portal'),
  ].join('\n');
}

// The portal's call about one order. Not waited for by the caller. -> true when posted.
async function onEvent(bot, ev, { mine = false } = {}) {
  const to = groupId();
  if (!to || !bot || !bot.transport || !ev || !ev.order_id) return false;
  if (!(ev.status === 'invoiced' || (ev.invoice_no && ['dispatched', 'delivered', 'pod'].includes(ev.status)))) return false;
  const so = String(ev.parent_order_id || ev.order_id);
  const key = ev.invoice_no ? 'inv:' + String(ev.invoice_no).replace(/\s+/g, '') : 'so:' + so;
  if (sent.get(key) || sent.get('so:' + so) || trying.has(key)) return false;
  // An old call, or an old order the portal sends again: never posted.
  if (ev.at && Date.now() - istMs(ev.at) > 2 * DAY) return false;
  const o = await require('./portalOrderCache').read(so).catch(() => null);
  const d = o && (o.order_date || o.created_at || (o.order && (o.order.order_date || o.order.created_at)));
  const made = mine ? Date.now() : d ? istMs(d) : 0;
  if (!made || Date.now() - made > 14 * DAY) {
    store.log('invoice-group', `order ${so}: an old order (or its date not read) — not posted`);
    return false;
  }
  const buyerId = ev.buyer_id || (ev.buyer_dealer_id ? await require('../integrations/dealerPortal').accountIdForDealer(ev.buyer_dealer_id).catch(() => null) : null);
  trying.add(key);
  return attempt(bot, { to, ev, so, key, buyerId, mine }, 0);
}

async function attempt(bot, job, n) {
  const { to, ev, so, key } = job;
  try {
    if (sent.get(key)) return false;
    const pdf = await require('../integrations/dealerPortal').invoicePdf(so, { confirmedOnly: true }).catch(() => null);
    if (!pdf) {
      const wait = RETRY_MS[n];
      if (wait == null) {
        store.log('invoice-group', `order ${so}: bill PDF still not made after ${RETRY_MS.length} looks — not posted`);
        trying.delete(key);
        return false;
      }
      const t = setTimeout(() => attempt(bot, job, n + 1).catch(() => trying.delete(key)), wait);
      if (t.unref) t.unref();
      store.log('invoice-group', `order ${so}: bill PDF not made yet — looked at again in ${wait / 60000} min`);
      return false;
    }
    const caption = await captionFor(job);
    const filename = fileSafe(['Bill', ev.invoice_no, '- Order', so].filter(Boolean).join(' ')) + '.pdf';
    const id = await bot.transport.sendDocument(to, pdf, filename, 'application/pdf', caption);
    trying.delete(key);
    if (!id) {
      store.log('invoice-group', `order ${so}: the group refused the bill — not posted`);
      return false;
    }
    sent.set(key, Date.now());
    sent.set('so:' + so, Date.now());
    store.log('invoice-group', `order ${so}: bill ${ev.invoice_no || ''} posted to the Sales Invoice group`);
    return true;
  } catch (e) {
    trying.delete(key);
    store.log('invoice-group', `order ${so}: not posted — ` + String((e && e.message) || e).slice(0, 120));
    return false;
  }
}

module.exports = { onEvent, captionFor, groupId, _sent: sent, _trying: trying };
