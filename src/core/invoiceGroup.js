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
// IS THIS THE SALES INVOICE GROUP (founder, 21 Dec: "check why bot send msg in sales invioce group about part that
// customer ussually buy" — live: a credit-note screenshot Anik Sir posted there on 17 Dec was read as 6 parts asked, and
// on 21 Dec the bot told the group one was back in stock). The group is for the bills the bot posts and nothing else: it
// is never answered and nothing is offered in it. Its id even when posting there is off.
function isIt(chatId) {
  const v = String(process.env.SALES_INVOICE_GROUP || '').replace(/\D/g, '') || DEFAULT_GROUP;
  return String(chatId || '').replace(/^wag-/, '').replace(/@.*$/, '') === v;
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
    .split(/[,;]/)
    .map((x) => x.replace(/\s*-?\s*\d{6}\s*$/, '').trim())
    .filter((x) => x && !/^\d+$/.test(x));
  const seen = new Set();
  const uniq = bits.filter((b) => (seen.has(b.toLowerCase()) ? false : seen.add(b.toLowerCase())));
  return uniq.slice(-3).join(', ');
}

// The caption: the bill, then the customer in brief.
// The account isn't always known from the dealer id (live, 1 Dec: Venkat Venky, order 4760, came out all "—"): the
// order's own name is looked up, and only one account with exactly that name counts.
async function accountByName(name) {
  if (!name) return null;
  const rows = await require('../integrations/dealerPortal').searchAccounts(name).catch(() => []);
  const same = (rows || []).filter((r) => String(r.name || '').trim().toLowerCase() === String(name).trim().toLowerCase());
  return same.length === 1 ? Number(same[0].id) || null : null;
}

async function captionFor({ ev, so, buyerId, mine, order = null }) {
  const portal = require('../integrations/dealerPortal');
  const o = order || {};
  const orderName = ev.customer_name || ev.buyer_name || o.customer_name || o.buyer_name || '';
  const id = buyerId || (await accountByName(orderName));
  const a = id ? (await portal.account(id).catch(() => null)) || {} : {};
  const name = a.name || orderName || 'Customer';
  const branch = id ? await portal.homeBranchOf(id, name).catch(() => null) : null;
  const agent = id ? await require('./customerAgent').agentFor(id, name).catch(() => null) : null;
  const invoiceNo = ev.invoice_no || o.invoice_no || null;
  const bill = invoiceNo ? `🧾 *Bill ${invoiceNo}*` : '🧾 *Bill*';
  // A detail not known is left out, not shown as "—" (founder, 1 Dec screenshot).
  const line = (label, v) => (dash(v) === '—' ? null : `${label}: ${dash(v)}`);
  return [
    `${bill} — Order ${so}${ev.odoo_so_name || o.odoo_so_name ? ' · SO ' + (ev.odoo_so_name || o.odoo_so_name) : ''}`,
    `*${dash(name)}*`,
    line('Phone', a.mobile || a.phone || o.buyer_phone),
    line('GST', a.gst_no),
    line('Location', placeOf(a)),
    line('Branch', (branch && (branch.name || branch)) || o.home_branch_name || o.seller_dealer_name),
    line('Agent', agent && agent.name),
    'Order by: ' + (mine ? 'WhatsApp bot' : 'Dealer Portal'),
  ]
    .filter(Boolean)
    .join('\n');
}

// The portal's call about one order. Not waited for by the caller. -> true when posted.
async function onEvent(bot, ev, { mine = false } = {}) {
  const to = groupId();
  if (!to || !bot || !bot.transport || !ev || !ev.order_id) return false;
  if (!(ev.status === 'invoiced' || (ev.invoice_no && ['dispatched', 'delivered', 'pod'].includes(ev.status)))) return false;
  let so = String(ev.parent_order_id || ev.order_id);
  // An old call, or an old order the portal sends again: never posted.
  if (ev.at && Date.now() - istMs(ev.at) > 2 * DAY) return false;
  const cache = require('./portalOrderCache');
  const dateOf = (x) => {
    const d = x && (x.order_date || x.created_at || (x.order && (x.order.order_date || x.order.created_at)));
    return d ? istMs(d) : 0;
  };
  let o = await cache.read(so).catch(() => null);
  // A BACK-ORDER SPLIT OFF AN OLD ORDER IS ITS OWN ORDER (4 Dec, live: Khalsa Motors' 249800003 split off 2498 of
  // October was read by the parent's date — "an old order", not posted). Recent split, old parent: its own id.
  if (!mine && String(ev.order_id) !== so) {
    const c = await cache.read(String(ev.order_id)).catch(() => null);
    const recent = (ms) => ms && Date.now() - ms <= 14 * DAY;
    if (recent(dateOf(c)) && !recent(dateOf(o))) {
      so = String(ev.order_id);
      o = c;
    }
  }
  const key = ev.invoice_no ? 'inv:' + String(ev.invoice_no).replace(/\s+/g, '') : 'so:' + so;
  if (sent.get(key) || sent.get('so:' + so) || trying.has(key)) return false;
  const made = mine ? Date.now() : dateOf(o);
  if (!made || Date.now() - made > 14 * DAY) {
    store.log('invoice-group', `order ${so}: an old order (or its date not read) — not posted`);
    return false;
  }
  const buyerId = ev.buyer_id || (ev.buyer_dealer_id ? await require('../integrations/dealerPortal').accountIdForDealer(ev.buyer_dealer_id).catch(() => null) : null);
  trying.add(key);
  return attempt(bot, { to, ev, so, key, buyerId, mine, order: (o && (o.order || o)) || null }, 0);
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
      store.log('invoice-group', `order ${so}: the group refused the bill — kept to post when the group number works`);
      // Sent again by core/groupRetry (14 Dec); the order's details are read again then.
      const { order, ...keep } = job;
      require('./groupRetry').add('inv:' + key, 'invoice', { job: keep }, `order ${so}: bill ${ev.invoice_no || ''} to the Sales Invoice group`);
      return false;
    }
    sent.set(key, Date.now());
    sent.set('so:' + so, Date.now());
    store.log('invoice-group', `order ${so}: bill ${ev.invoice_no || ''} posted to the Sales Invoice group`);
    // The customer's own WhatsApp group: linked, or made (core/autoGroup, 15 Dec). Not waited on.
    const phone = (/Phone:\s*\+?(\d{10,12})/.exec(caption) || [])[1];
    const gst = (/GST:\s*([0-9A-Z]{15})/.exec(caption) || [])[1];
    require('./autoGroup').consider({ accountId: job.buyerId || null, phone, gst }, 'Sales Invoice').catch(() => {});
    return true;
  } catch (e) {
    trying.delete(key);
    store.log('invoice-group', `order ${so}: not posted — ` + String((e && e.message) || e).slice(0, 120));
    return false;
  }
}

// A bill the group refused (core/groupRetry): sent once the number works again; one already posted is done.
require('./groupRetry').handle('invoice', async (bot, { job }) => {
  if (sent.get(job.key) || trying.has(job.key)) return true;
  trying.add(job.key);
  return attempt(bot, { ...job, order: null }, RETRY_MS.length);
});

module.exports = { onEvent, captionFor, groupId, isIt, _sent: sent, _trying: trying };
