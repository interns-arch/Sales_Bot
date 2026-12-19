'use strict';
// A LONG LIST OF PARTS, CHECKED TO THE END (founder, 13 Oct: "search all the
// part didn't matter the time but give all the information with partno. part
// name, and stock available ... make a complete final list to agent/customer";
// the 100+ line plan, phases 1-6).
//
// One job per chat, run in the background — no chat-turn deadline:
//   1. every part number -> the cart, in batches of 30
//   2. every named item -> searched together (what we were taught, our
//      catalogue, the portal, then the web)
//   3. what the search found -> the cart
//   4. everything unsettled (several fit, nothing found, a part number the
//      portal does not know) -> Prateek Sir as ONE numbered message; his
//      answers are learned
//   5. the complete list -> the chat: a summary, every line with part number,
//      name, qty, stock and price, as text, a card a part — and the FINAL list
//      once Prateek Sir has answered everything (finish()).
// Phase 4: a progress line on a long list.
// Phase 5: each step is saved; a restart picks the job up where it stopped.
// Phase 6: the same for a customer's own list (agent/tools/orders take_list).
const store = require('../store');
const config = require('../config');
const orders = require('./orders');

const jobs = require('./chatState').slot('listJobs', { maxAgeMs: 3 * 24 * 60 * 60 * 1000 }); // chatId -> job
const PROGRESS_FROM = 40; // lines

const looksLikeNumber = (s) => {
  const t = String(s || '').trim();
  return /^[A-Za-z0-9][A-Za-z0-9\-_./ ]{4,28}$/.test(t) && /\d/.test(t) && /[A-Za-z]/.test(t) && t.split(/\s+/).length <= 2 && !/\b(inch|number|no\.?|pcs?|piece|ltr|litre|ml)\b/i.test(t);
};
const cart = () => require('../agent/tools/orders');
const nameOf = (l) => String(l.partName || l.name || '').replace(/\s*\|\s*#\S+\s*$/, '').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- the list text
function listLine(l, i) {
  // The one part format (founder, 14 Oct, mandatory: part number, name, MRP,
  // discount, rate, stock — core/partCard).
  if (l.source !== 'unidentified' && l.source !== 'unknown') return require('./partCard').row(l, i, (en, hi) => hi, { staff: true });
  const q = Math.max(1, Number(l.qty) || 1);
  const have = Math.max(0, Number(l.available) || 0);
  const name = nameOf(l);
  const pn = l.partNo || l.item;
  const eta = config.onOrderEtaDays;
  const stock =
    l.source === 'unidentified' || l.source === 'unknown'
      ? '📝 note kar liya — confirm ho raha hai'
      : have >= q
        ? `✅ in stock (${q})`
        : have > 0
          ? `🟡 partially available — ${have} of ${q} now, ${q - have} in ~${eta} days`
          : `❌ not available — ~${eta} days`;
  const price = require('./availability').priceOf(l).replace(/^\s*—\s*/, '');
  return `${i}. *${pn}*${name && name.toUpperCase() !== String(pn).toUpperCase() ? ' — ' + name.slice(0, 60) : ''}\n   Qty ${q} · ${stock}${price ? ' · ' + price : ''}`;
}

function cartLines(chatId) {
  const order = orders.findDraft(chatId);
  return ((order && order.lines) || []).filter((l) => l.source !== 'unidentified' && l.source !== 'unknown');
}

// ONLY WHAT THEY JUST ASKED, FOR A CUSTOMER (founder, 12 Dec; live, Vinod Automobile Reg group: "stock reply proper line
// by line nhi jaa rha" — two part numbers got a "Complete list" of all eleven cart lines, then a PDF). A customer's list
// shows the cart lines this message added or named, numbered as in the cart, and says how many more are in it; staff
// see the whole cart as before. -> { lines, nos, rest } (nos: each shown line's cart number).
function shownLines(chatId, only) {
  const all = cartLines(chatId);
  if (!only) return { lines: all, nos: all.map((_, i) => i + 1), rest: 0 };
  const picked = all.map((l, i) => ({ l, n: i + 1 })).filter(({ l }) => only(l));
  if (!picked.length) return { lines: all, nos: all.map((_, i) => i + 1), rest: 0 };
  return { lines: picked.map((x) => x.l), nos: picked.map((x) => x.n), rest: all.length - picked.length };
}
function onlyThisList(job) {
  if (!job || require('./agentPick').isAgentChat(job.phone)) return null;
  const key = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const before = new Set((job.cartBefore || []).map(key));
  if (!before.size) return null;
  const named = new Set((job.list || []).map((x) => key(x && x.text)).filter(Boolean));
  return (l) => !before.has(key(l.partNo || l.item)) || named.has(key(l.partNo || l.item));
}

function fullList(chatId, customer, { withPrateek = [], theirAnswer = false, notAvailable = [], outOfStock = [], unreadable = [], received = null, title = 'Complete list', noCards = false, only = null } = {}) {
  const shown = shownLines(chatId, only);
  const lines = shown.lines;
  const eta = config.onOrderEtaDays;
  const have = (l) => Math.max(0, Number(l.available) || 0);
  const inStock = lines.filter((l) => have(l) >= (Number(l.qty) || 1)).length;
  const partial = lines.filter((l) => have(l) > 0 && have(l) < (Number(l.qty) || 1)).length;
  const none = lines.length - inStock - partial;
  const summary = [
    received ? `${received} line${received === 1 ? '' : 's'} received` : null,
    `${lines.length} ${shown.rest ? 'checked now' : 'in the cart'} (✅ ${inStock} in stock · 🟡 ${partial} partial · ❌ ${none} not available, ~${eta} days)`,
    shown.rest ? `🛒 ${shown.rest} aur part pehle se cart mein hain` : null,
    withPrateek.length ? (theirAnswer ? `⏳ ${withPrateek.length} waiting for your answer` : `⏳ ${withPrateek.length} with Prateek Sir`) : null,
    notAvailable.length ? `❌ ${notAvailable.length} not available (Prateek Sir)` : null,
    outOfStock.length ? `❌ ${outOfStock.length} not available (no close part in stock)` : null,
    unreadable.length ? `⚠️ ${unreadable.length} line${unreadable.length === 1 ? '' : 's'} not readable` : null,
  ].filter(Boolean).join('\n');
  const out = [`📋 *${title}* — ${customer && customer.name ? customer.name : 'cart'}`, summary, ''];
  // A card a part, a blank line between (core/partCard.row; founder, 7 Nov).
  if (noCards) {
    // The PDF above holds the parts: here only the total of what can be sent.
    const total = lines.reduce((n, l) => n + (l.pricedForCustomer && Number(l.rate) > 0 ? Number(l.rate) : Number(l.mrp) || 0) * Math.min(l.source === 'unavailable' ? 0 : Math.max(0, Number(l.available) || 0), Math.max(1, Number(l.qty) || 1)), 0);
    if (total > 0) out.push('Available pieces ka total: ₹' + Math.round(total).toLocaleString('en-IN'));
  } else lines.forEach((l, i) => out.push(...(i ? [''] : []), listLine(l, shown.nos[i])));
  if (notAvailable.length && !noCards) out.push('', '❌ *Not available (Prateek Sir):*', ...notAvailable.map((x) => `• ${x}`));
  if (outOfStock.length && !noCards) out.push('', '❌ *Not Available:*', ...outOfStock.map((x) => `• ${x} – Not Available`));
  if (withPrateek.length) out.push('', theirAnswer ? '⏳ *Aapka jawab baaki hai* — upar ke sawaal ka jawab dijiye, poori list uske baad aayegi:' : '⏳ *Prateek Sir is confirming these* — the final list comes here once he answers:', ...withPrateek.map((x) => `• ${x}`));
  if (unreadable.length) out.push('', '⚠️ *Could not read these lines* — please send them again:', ...unreadable.map((x) => `• ${x}`));
  // Nothing in the cart, nothing to place (founder, 11 Nov; live, Car Shoppe: "0 in the cart" ... "Order place kar dun?").
  if (lines.length) out.push('', 'Order place kar dun? (haan / kuch badalna hai)');
  return out.join('\n');
}

// THE SAME NUMBER, OTHER LAST TWO DIGITS (a Maruti-style number: 23710M69R00
// asked, 23710M69R20 on the portal). -> { partNo, name, available } | null.
// In stock first; only parts of the same length and shape count.
async function similarByLastDigits(asked) {
  const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const want = norm(asked);
  if (!/^\d{5}[A-Z][A-Z0-9]{3,}\d{2}$/.test(want) || want.length < 10) return null;
  const base = want.slice(0, -2);
  const rows = ((await require('../integrations/dealerPortal').searchByName(base)) || {}).top || [];
  const hits = rows.filter((r) => {
    const p = norm(r.partNo);
    return p !== want && p.length === want.length && p.startsWith(base) && /^\d{2}$/.test(p.slice(-2));
  });
  if (!hits.length) return null;
  // Every variant, in stock first (founder, 13 Oct: "after R before last two
  // digit give which part available").
  const variants = hits
    .map((h) => ({ partNo: h.partNo, name: h.name || null, available: Number(h.available) || 0 }))
    .sort((a, b) => (b.available > 0) - (a.available > 0) || b.available - a.available);
  const best = variants[0];
  return { partNo: best.partNo, name: best.name, available: best.available, variants };
}

// THE SAME KIND OF PART (founder, 7 Nov; live, Ronak, Kalra Motors: "54420M76M00", not on the portal, was offered a
// bonnet hinge, 57420M76M00). A number like Maruti's starts with five digits that say what the part is, the first
// three its group (544.. the brake cables, 574.. the bonnet hinges): only near numbers of that group are offered,
// those with all five the same first. Nothing of that kind: none.
function sameKind(asked, opts) {
  const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const head = /^(\d{5})[A-Z]/.exec(norm(asked));
  if (!head) return opts || [];
  const group = (opts || []).filter((o) => norm(o.partNo).startsWith(head[1].slice(0, 3)));
  return [...group.filter((o) => norm(o.partNo).startsWith(head[1])), ...group.filter((o) => !norm(o.partNo).startsWith(head[1]))];
}

// The options with their stock and MRP, as the single part's card shows them. Looked up for the quantity asked: the
// portal answers at most what is asked, so a check for 1 said "1 available" of 385 (founder, 7 Dec; live, Amit Kumar).
async function withStock(opts, customer, qty) {
  if (!(opts || []).length) return opts || [];
  const asked = Math.max(1, Math.floor(Number(qty) || 1));
  try {
    const lines = await require('./availability').resolve(opts.map((o) => ({ item: o.partNo, qty: asked })), customer || null);
    return opts.map((o, i) => {
      const l = lines[i] || {};
      if (l.source === 'unidentified' || l.source === 'unknown') return o;
      return { ...o, name: o.name || l.partName || l.name || undefined, available: Math.max(0, Math.floor(Number(l.available) || 0)), asked, ...(Number(l.mrp) > 0 ? { mrp: Number(l.mrp) } : {}), ...(l.brand ? { brand: l.brand } : {}) };
    });
  } catch (_) {
    return opts;
  }
}

// ONLY PARTS IN STOCK ARE OFFERED (founder, 7 Dec: "if bot unable to find exact part and ask for choice of similar
// part then show only available similar part; if no similar part is available then show not available" — a list of
// 10 wiper bottles and bumpers came back as 22 options, 19 of them "stock nahi"). Options whose stock is known and 0
// are dropped; when every option is out of stock the line is not asked about at all — it is Not Available.
// An option whose stock could not be looked up stays (it may be in stock). -> { options, allOut }
function inStockOnly(opts) {
  const all = opts || [];
  if (!all.some((o) => o && o.available != null)) return { options: all, allOut: false };
  const options = all.filter((o) => o && (o.available == null || Number(o.available) > 0));
  return { options, allOut: all.length > 0 && options.length === 0 };
}
const outLine = (item, qty) => `*${item}*${Number(qty) > 1 ? ' ×' + qty : ''}`;

async function say(bot, chatId, text) {
  const id = await bot.transport.sendToChat(chatId, text);
  if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, text);
}

async function sendList(bot, job, opts) {
  if ((job.outOfStock || []).length && !opts.outOfStock) opts = { ...opts, outOfStock: job.outOfStock };
  // 10+ PARTS: THE LIST AS A PDF, the counts and the question as text (founder, 4 Dec: "build pdf for 10+ parts").
  const only = onlyThisList(job);
  if (only && !opts.only) opts = { ...opts, only };
  const lines = shownLines(job.chatId, opts.only).lines;
  const enquiry = require('./enquirySession');
  if (enquiry.on() && lines.length >= enquiry.PDF_FROM() && bot.transport && bot.transport.sendDocument) {
    try {
      const data = listPdfData(lines, job.customer, opts);
      const buf = await require('./pdf').enquiryPdf(data);
      const who = String((job.customer && job.customer.name) || '').replace(/[^\w .-]+/g, '').trim().slice(0, 40);
      // ONE MESSAGE: the PDF with the summary as its caption (founder, 7 Dec: "pdf summary, easy to view in one
      // message"). A caption too long for WhatsApp, or a file the group refused, goes as text after it, as before.
      const text = fullList(job.chatId, job.customer, { ...opts, noCards: true });
      const short = text.length <= 1000;
      const id = await bot.transport.sendDocument(job.chatId, buf, `${data.title}${who ? ' ' + who : ''}.pdf`, 'application/pdf', short ? text : `${data.title} — ${lines.length} parts`);
      if (!id || !short) await say(bot, job.chatId, text);
      else {
        if (bot.recordOutgoing) bot.recordOutgoing(job.chatId, id, text);
        require('./lastAsked').note(job.chatId, text);
      }
      store.log('list', `${job.chatId}: list of ${lines.length} sent as a PDF`);
      return;
    } catch (e) {
      store.log('list', `${job.chatId}: PDF not made, list as text: ` + String((e && e.message) || e).slice(0, 100));
    }
  }
  await say(bot, job.chatId, fullList(job.chatId, job.customer, opts));
}

// The cart's lines as the enquiry PDF's three tables (core/pdf enquiryPdf), numbered as the list.
function listPdfData(lines, customer, opts = {}) {
  const have = (l) => (l.source === 'unavailable' ? 0 : Math.max(0, Math.floor(Number(l.available) || 0)));
  const need = (l) => Math.max(1, Math.floor(Number(l.qty) || 1));
  const pct = (l) => {
    const m = Number(l.mrp) || 0;
    const r = l.pricedForCustomer ? Number(l.rate) || 0 : 0;
    return Number(l.discountPercent) > 0 && r ? Number(l.discountPercent) : m && r && r < m ? Math.round((1 - r / m) * 10000) / 100 : 0;
  };
  const rows = lines.map((l, i) => ({ l, n: i + 1 }));
  return {
    customer: customer || {},
    title: opts.title || 'Complete list',
    available: rows.filter(({ l }) => have(l) > 0).map(({ l, n }) => ({ n, partNo: l.partNo || l.item, name: l.partName || l.name, brand: l.brand || '', asked: need(l), available: Math.min(have(l), need(l)), mrp: Number(l.mrp) || null, pct: pct(l), rate: l.pricedForCustomer ? Number(l.rate) || null : null })),
    notAvailable: [
      ...rows.filter(({ l }) => have(l) < need(l)).map(({ l, n }) => ({ n, partNo: l.partNo || l.item, name: l.partName || l.name, short: need(l) - have(l) })),
      ...(opts.notAvailable || []).map((x) => ({ n: '', partNo: '', name: String(x), short: '' })),
      ...(opts.outOfStock || []).map((x) => ({ n: '', partNo: '', name: String(x).split('*').join(''), short: '' })),
    ],
    notFound: (opts.unreadable || []).map((x) => ({ n: '', text: String(x), qty: '' })),
    confirming: (opts.confirming || []).map((x) => ({ text: String(x.text || x), qty: x.qty > 1 ? x.qty : '' })),
  };
}

// THE LIST SO FAR, AT ONCE (founder, 7 Dec: "why bot not send pdf in response" -> "Yes, send at once"; live, NOIDA
// BODY PARTS: 68 lines, 25 left to settle with the customer and an agent whose chat was shut, and the PDF never came).
// 10+ parts: what is known goes now as a PDF, the parts still open in a "Being confirmed" table; the complete list
// still follows once they are settled (finish()). -> true when sent.
async function sendSoFar(bot, job, open) {
  const lines = cartLines(job.chatId);
  const enquiry = require('./enquirySession');
  if (!enquiry.on() || lines.length + open.length < enquiry.PDF_FROM() || !bot.transport || !bot.transport.sendDocument) return false;
  try {
    const confirming = open.map((x) => ({ text: x, qty: (job.qty || {})[x] || 1 }));
    const data = listPdfData(lines, job.customer, { title: 'List so far', unreadable: job.unreadable || [], outOfStock: job.outOfStock || [], confirming });
    const buf = await require('./pdf').enquiryPdf(data);
    const who = String((job.customer && job.customer.name) || '').replace(/[^\w .-]+/g, '').trim().slice(0, 40);
    const id = await bot.transport.sendDocument(job.chatId, buf, `${data.title}${who ? ' ' + who : ''}.pdf`, 'application/pdf', `${data.title} — ${lines.length + open.length} parts (${open.length} being confirmed)`);
    if (!id) return false;
    store.log('list', `${job.chatId}: list so far sent as a PDF — ${lines.length} settled, ${open.length} being confirmed`);
    return true;
  } catch (e) {
    store.log('list', `${job.chatId}: list-so-far PDF not made: ` + String((e && e.message) || e).slice(0, 100));
    return false;
  }
}

// ---------------------------------------------------------------- Prateek Sir
// Every unsettled item as ONE numbered message (escalation.askGroup); his
// answers come back to finish() together once all are in.
async function askPrateek(bot, job, unsettled) {
  // A SALES AGENT'S OWN LIST: the agent picks (core/agentPick; founder, 13
  // Oct: "agent always ask part which he not able to confirm ... to agent").
  // Only what they answer "pata nahi" goes on to Prateek Sir.
  const agentPick = require('./agentPick');
  if (agentPick.isAgentChat(job.phone)) {
    const rec = await agentPick.ask(bot, { chatId: job.chatId, phone: job.phone, customer: job.customer, items: unsettled, source: 'list', asker: job.asker });
    if (rec) {
      job.askedAgent = true;
      return { asked: rec.items.map((it) => it.item), known: [] };
    }
  }
  // A CUSTOMER'S OWN LIST (founder, 15 Oct: back to the rule before 12 Oct,
  // for lists too): where several parts fit, THE CUSTOMER chooses, in one
  // numbered message; only parts not found at all go to Prateek Sir — and to
  // the customer's agent, or Ronak when none is mapped.
  // A number not on the portal with one close part of its kind: that one is theirs to say yes to, as for a single part.
  const choose = (u) => (u.options || []).length >= 2 || (u.notOnPortal && (u.options || []).length === 1);
  const several = unsettled.filter(choose);
  const notFound = unsettled.filter((u) => !choose(u));
  const pending = new Set(job.pendingParts || []);
  let picked = [];
  if (several.length) {
    const rec = await agentPick.ask(bot, { chatId: job.chatId, phone: job.phone, customer: job.customer, items: several, source: 'list', asker: job.asker, forCustomer: true });
    if (rec) {
      job.askedAgent = true;
      pending.add('pick');
      picked = rec.items.map((it) => it.item);
    }
  }
  const r = notFound.length ? await escalateItems(bot, job, notFound) : { asked: [], known: [] };
  if (r.asked.length) {
    pending.add('prateek');
    job.notFoundAsked = r.asked;
    await tellAgentNotFound(bot, job, notFound.filter((u) => r.asked.includes(u.item))).catch(() => {});
  }
  job.pendingParts = [...pending];
  return { asked: picked.concat(r.asked), known: r.known };
}

// The customer's own agent — or Ronak, when none is mapped — hears which
// parts of their list could not be found (founder, 15 Oct).
async function tellAgentNotFound(bot, job, items) {
  if (!items.length || !bot || !bot.transport) return;
  const customer = job.customer || {};
  const ca = require('./customerAgent');
  const own = customer.buyerId ? await ca.agentFor(customer.buyerId, customer.name).catch(() => null) : null;
  const to = own && own.phone ? own : ca.fallback();
  let card = null;
  if (customer.buyerId) {
    const row = await require('../integrations/dealerPortal').account(customer.buyerId).catch(() => null);
    if (row) card = await require('./salesOrder').customerCard({ ...row, id: customer.buyerId }, (en, hi) => hi).catch(() => null);
  }
  const text = [
    `📩 *Part nahi mila* — ${customer.name || 'Customer'} (+${store.normPhone(job.phone)})`,
    'Customer ki list mein ye part nahi mile:',
    ...items.map((u) => `• "${u.item}"${u.qty > 1 ? ' ×' + u.qty : ''}`),
    'Prateek Sir se bhi pooch liya hai.',
    own && own.phone ? null : '⚠️ Is customer pe koi agent mapped nahi hai — isliye aapko bheja gaya hai.',
    '',
    card || `*${customer.name || ''}*`,
    '',
    'Kripya customer se baat kar lijiye.',
  ]
    .filter((x) => x !== null)
    .join('\n');
  const chat = store.normPhone(to.phone) + '@cloud';
  await require('./escalation').ensureWindow(bot.transport, to.phone, 'Customer enquiry — details follow', customer.name || 'Customer').catch(() => {});
  const id = await bot.transport.sendToChat(chat, text);
  if (bot.recordOutgoing) bot.recordOutgoing(chat, id, text);
  store.log('list', `${job.chatId}: ${items.length} part(s) not found told to ${to.name}${own ? '' : ' (no agent mapped)'}`);
}

// Parts to Prateek Sir, as ONE grouped question; his answers come back to
// finish() together once all are in.
async function escalateItems(bot, job, unsettled) {
  const escalation = require('./escalation');
  const group = 'SG-' + Date.now().toString(36).toUpperCase();
  const ids = [];
  const asked = [];
  const known = [];
  const waiting = [];
  for (const u of unsettled) {
    const opts = (u.options || []).filter((o, i, all) => o && o.partNo && all.findIndex((y) => y.partNo === o.partNo) === i).slice(0, 10);
    let created = null;
    try {
      created = await escalation.create(bot, {
        chatId: job.chatId,
        customerPhone: job.phone,
        customerName: job.asker,
        item: u.item,
        qty: u.qty,
        kind: 'inquiry',
        reason: opts.length >= 2 ? 'AMBIGUOUS' : 'NOT_IN_CATALOGUE',
        ...(opts.length ? { options: opts } : {}),
        context: 'from a list for ' + ((job.customer && job.customer.name) || 'the customer') + ': searched our catalogue, the portal and the web',
        staffThread: job.chatId,
        staffGroup: group,
        quiet: true,
      });
    } catch (e) {
      store.log('list', `${job.chatId}: could not ask Prateek Sir about "${u.item}": ` + String((e && e.message) || e).slice(0, 80));
      continue;
    }
    if (created && created.knownAlready && created.partNo) known.push({ item: u.item, partNumber: created.partNo, qty: u.qty });
    else if (typeof created === 'number') {
      ids.push(created);
      asked.push(u.item);
    } else if (created && created.alreadyOpen) waiting.push(u.item); // asked before, still open — shown, not waited on
  }
  if (asked.length) {
    escalation.openStaffGroup(group, { chatId: job.chatId, phone: job.phone, items: asked, source: 'take_list' });
    await escalation.askGroup(bot, ids, { who: job.asker }).catch((e) => store.log('list', `${job.chatId}: grouped question not sent: ` + String((e && e.message) || e).slice(0, 80)));
  }
  return { asked: asked.concat(waiting), known };
}

// ---------------------------------------------------------------- the portal
// NO LIST UNTIL THE PORTAL HAS ANSWERED (founder, 11 Nov: "If the portal doesn't answer, send no Complete list or
// Excel. Say once that the check is waiting on the portal. Keep retrying in the background until it answers, then send
// the real list"; live, Shubham Singh Rajput and Ronak: "Complete list — 30 lines received, 0 in the cart").
const PORTAL_RETRY_MIN = [1, 2, 4, 8, 15, 30];
const portalRetryMs = (tries) => PORTAL_RETRY_MIN[Math.min(Math.max(tries, 1), PORTAL_RETRY_MIN.length) - 1] * 60 * 1000;

// -> true: every line of this list's cart is answered, go on. false: the list waits (or its cart is gone).
async function portalAnswered(bot, job) {
  const draft = orders.findDraft(job.chatId);
  if (!job.orderId && draft) job.orderId = draft.id;
  const order = job.orderId ? store.orders().find((o) => o.id === job.orderId) : null;
  const clear = () => {
    delete job.portalWait;
    delete job.portalTries;
    delete job.portalNextAt;
  };
  if (!order || !orders.unchecked(order).length) {
    clear();
    return true;
  }
  // Cancelled, or placed some other way: nothing left to report.
  if (!['draft', 'parked'].includes(order.status)) {
    store.log('list', `${job.chatId}: ${order.id} is ${order.status} — the list is no longer waited on`);
    jobs.delete(job.chatId);
    return false;
  }
  const save = () => jobs.set(job.chatId, job);
  // Moved on to another customer: the list stays open and waits for them to come back.
  if (!draft || draft.id !== order.id) {
    job.portalWait = true;
    job.portalNextAt = Date.now() + portalRetryMs(1);
    save();
    return false;
  }
  if (job.portalWait) {
    const r = await orders.recheckUnchecked(order, job.customer).catch(() => ({ still: 1 }));
    if (!r.still) {
      clear();
      save();
      store.log('list', `${job.chatId}: the portal has answered — the list goes on`);
      return true;
    }
    job.portalTries = (job.portalTries || 1) + 1;
  } else {
    job.portalWait = true;
    job.portalTries = 1;
  }
  job.portalNextAt = Date.now() + portalRetryMs(job.portalTries);
  save();
  const n = orders.unchecked(order).length;
  store.log('list', `${job.chatId}: portal has not answered for ${n} part(s) — try ${job.portalTries}, again in ${Math.round((job.portalNextAt - Date.now()) / 60000)} min`);
  if (!job.portalTold) {
    job.portalTold = true;
    save();
    const staff = require('./agentPick').isAgentChat(job.phone);
    await say(
      bot,
      job.chatId,
      staff
        ? `⏳ Dealer Portal abhi jawab nahi de raha, isliye ${n} part ki details abhi nahi aayi. Main khud check karta rahunga — jaise hi details aayengi, poori list yahin bhej dunga.`
        : `⏳ ${n} part ki details abhi check ho rahi hain. Details aate hi poori list yahin bhej dunga.`,
    ).catch(() => {});
  }
  return false;
}

// ---------------------------------------------------------------- the run
const running = new Set(); // chats with a run in progress

// THE CART WAS CANCELLED WHILE ITS LIST WAS STILL BEING CHECKED (founder, 18 Dec; core/cartClear): the check stops,
// nothing more of it goes in a cart or to the chat, and an answer that comes later for one of its parts starts no cart.
const cancelled = require('./chatState').slot('listCancelled', { maxAgeMs: 7 * 24 * 60 * 60 * 1000 }); // chatId -> { at }
function drop(chatId, buyerId) {
  const job = jobs.get(chatId);
  if (!job) return false;
  const whose = job.customer && Number(job.customer.buyerId);
  if (Number(buyerId) && whose && whose !== Number(buyerId)) return false;
  job.dropped = true;
  jobs.delete(chatId);
  cancelled.set(chatId, { at: Date.now() });
  store.log('list', `${chatId}: list stopped — the cart was cancelled`);
  return true;
}
class Dropped extends Error {}
// A part that went in the cart in the moment of the cancel comes out again.
function checkOpen(job, items = []) {
  if (!job.dropped) return;
  const order = items.length ? orders.findDraft(job.chatId) : null;
  for (const i of items) if (order) orders.removeItem(order, i.partNumber);
  throw new Dropped('cancelled');
}

async function run(bot, job) {
  running.add(job.chatId);
  try {
    await require('./patience').run(() => steps(bot, job));
  } catch (e) {
    if (!(e instanceof Dropped)) throw e;
  } finally {
    running.delete(job.chatId);
  }
}

async function steps(bot, job) {
  const save = () => {
    checkOpen(job);
    jobs.set(job.chatId, job);
  };
  const cfg = { configurable: { bot, chatId: job.chatId, phone: job.phone, customer: job.customer, notAsked: true } };
  const numbers = job.list.filter((x) => looksLikeNumber(x.text));
  const words = job.list.filter((x) => !looksLikeNumber(x.text));

  // 1. part numbers, in batches of 30 — resumed at the batch it stopped at
  if (job.step === 'numbers') {
    for (let i = job.nextBatch || 0; i * 30 < numbers.length; i++) {
      const batch = numbers.slice(i * 30, i * 30 + 30);
      const r = JSON.parse(await cart().addToOrder.invoke({ items: batch.map((x) => ({ partNumber: x.text.toUpperCase().replace(/\s+/g, ''), qty: x.qty })), confirmed: true }, cfg).catch((e) => JSON.stringify({ error: String((e && e.message) || e) })));
      checkOpen(job, batch.map((x) => ({ partNumber: x.text.toUpperCase().replace(/\s+/g, '') })));
      if (!(r && r.cart)) store.log('list', `${job.chatId}: batch ${i + 1} not added: ` + String((r && r.error) || '').slice(0, 100));
      job.nextBatch = i + 1;
      save();
    }
    job.step = 'words';
    save();
    // A progress line on a long list (phase 4).
    if ((job.received || job.list.length) >= PROGRESS_FROM && words.length) {
      await say(bot, job.chatId, `✅ ${numbers.length} part number${numbers.length === 1 ? '' : 's'} checked — ab ${words.length} naam wale items search ho rahe hain…`).catch(() => {});
    }
  }

  // The portal first: a line it did not answer for cannot be told from a number it does not know.
  if (job.step === 'words' && !(await portalAnswered(bot, job))) return;

  // 2-3. named items, then what they found
  if (job.step === 'words') {
    const found = [];
    const unsettled = [];
    const outOfStock = [];
    const outAsked = (job.outAsked = []); // the same lines, for the enquiry record (kept on the job: the record is made in step 5)
    // ONE QUESTION FOR THE LIST, not a card per line as well (founder, 7 Nov).
    const quiet = { configurable: { ...cfg.configurable, noCards: true } };
    if (words.length) {
      const fp = JSON.parse(await require('../agent/tools/parts').findParts.invoke({ items: words.map((x) => ({ description: x.text, qty: x.qty, anyCar: true })) }, quiet));
      for (const it of fp.items || []) {
        const parts = it.parts || [];
        if (it.result === 'found' && parts[0]) found.push({ partNumber: parts[0].partNo, qty: Number(it.qty) || 1, asked: it.asked });
        else {
          const offer = inStockOnly(require('./askedBrand').keep(it.asked, await withStock(it.result === 'options' ? parts.map((p) => ({ partNo: p.partNo, name: p.name || undefined })) : [], job.customer, Number(it.qty) || 1)).items);
          if (offer.allOut) outOfStock.push(outLine(it.asked, Number(it.qty) || 1)) && outAsked.push({ item: it.asked, qty: Number(it.qty) || 1 });
          else unsettled.push({ item: it.asked, qty: Number(it.qty) || 1, options: offer.options });
        }
      }
    }
    checkOpen(job);
    if (found.length) await cart().addToOrder.invoke({ items: found.map((f) => ({ partNumber: f.partNumber, qty: f.qty })), confirmed: true }, cfg).catch(() => null);
    checkOpen(job, found);
    // part numbers the portal did not know: out of the cart, to Prateek Sir —
    // unless the portal has the SAME number with other last two digits
    // (founder, 13 Oct: "in maruti part no. check different last two digit and
    // ask agent for this is similar part no. i found"): that one is put to
    // the agent, not to him.
    const order = orders.findDraft(job.chatId);
    const unknown = ((order && order.lines) || []).filter((l) => l.source === 'unidentified');
    const similar = [];
    const learnedNow = [];
    const toHunt = [];
    for (const l of unknown) {
      const asked = l.partNo || l.item;
      // Chosen before (use_similar) or answered before: that part, no question.
      const learned = require('./knowledge').lookupAlias(asked);
      if (learned) {
        learnedNow.push({ partNumber: learned, qty: Number(l.qty) || 1 });
        continue;
      }
      const near = await similarByLastDigits(asked).catch(() => null);
      // Only the variants in stock are offered; none in stock: Not Available (founder, 7 Dec).
      const stocked = near ? (near.variants || [near]).filter((v) => Number(v.available) > 0) : [];
      if (near && !stocked.length) outOfStock.push(outLine(asked, Number(l.qty) || 1)) && outAsked.push({ item: asked, qty: Number(l.qty) || 1 });
      else if (near) similar.push({ asked, qty: Number(l.qty) || 1, ...near, ...stocked[0], variants: stocked });
      else toHunt.push({ description: asked, qty: Number(l.qty) || 1 });
    }
    // A NUMBER THE PORTAL DOES NOT KNOW IS SEARCHED LIKE ANY OTHER PART
    // (founder, 31 Oct: "no matter how much part list are big bot always
    // search each and every part"): the web, Boodmo and the number that
    // replaced it, then the portal's close numbers — before anyone is asked.
    if (toHunt.length) {
      const fp = JSON.parse(await require('../agent/tools/parts').findParts.invoke({ items: toHunt.map((x) => ({ description: x.description, qty: x.qty, anyCar: true })) }, quiet).catch(() => '{}'));
      for (let k = 0; k < toHunt.length; k++) {
        const x = toHunt[k];
        const it = (fp.items || [])[k] || {};
        const parts = it.parts || [];
        if (it.result === 'found' && parts[0]) learnedNow.push({ partNumber: parts[0].partNo, qty: x.qty });
        else {
          // THE NUMBER THEY WROTE IS NOT ON THE PORTAL: said so, and only the same kind of part as the closest.
          const near = sameKind(x.description, it.result === 'options' ? parts.map((p) => ({ partNo: p.partNo, name: p.name || undefined })) : []);
          const offer = inStockOnly(require('./askedBrand').keep(x.description, await withStock(near, job.customer, x.qty)).items);
          if (offer.allOut) outOfStock.push(outLine(x.description, x.qty)) && outAsked.push({ item: x.description, qty: x.qty });
          else unsettled.push({ item: x.description, qty: x.qty, notOnPortal: true, options: offer.options });
        }
      }
    }
    job.similar = similar;
    if (unknown.length && order) {
      order.lines = order.lines.filter((l) => l.source !== 'unidentified');
      store.save();
    }
    checkOpen(job);
    if (learnedNow.length) await cart().addToOrder.invoke({ items: learnedNow, confirmed: true }, cfg).catch(() => null);
    checkOpen(job, learnedNow);
    job.found = found.map((f) => f.asked);
    job.unsettled = unsettled;
    job.outOfStock = outOfStock;
    if (outOfStock.length) store.log('list', `${job.chatId}: ${outOfStock.length} line(s) not asked about — every close part is out of stock`);
    job.step = 'prateek';
    save();
  }

  // 4. Prateek Sir, once — what he taught before goes straight in the cart
  if (job.step === 'prateek') {
    let withPrateek = [];
    if ((job.unsettled || []).length) {
      const r = await askPrateek(bot, job, job.unsettled);
      // The lines with nothing close in stock are said at once, beside the question (the complete list repeats them).
      if ((job.outOfStock || []).length && r.asked.length) await say(bot, job.chatId, ['❌ *Not Available:*', ...job.outOfStock.map((x) => `• ${x} – Not Available`)].join('\n')).catch(() => {});
      if (r.known.length) await cart().addToOrder.invoke({ items: r.known.map((k) => ({ partNumber: k.partNumber, qty: k.qty })), confirmed: true }, cfg).catch(() => null);
      withPrateek = r.asked;
      job.qty = Object.fromEntries((job.unsettled || []).map((u) => [u.item, u.qty]));
    }
    job.withPrateek = withPrateek;
    job.step = 'list';
    save();
  }

  if ((job.step === 'list' || job.step === 'final') && !(await portalAnswered(bot, job))) return;
  checkOpen(job);

  // Prateek Sir's parts are in the cart and the portal has answered for them (finish()).
  if (job.step === 'final') {
    await sendList(bot, job, { notAvailable: job.finalNotAvailable || [], unreadable: job.unreadable || [], received: job.received || null, title: 'Complete list' });
    jobs.delete(job.chatId);
    store.log('list', `${job.chatId}: final list sent — ${job.finalAdded || 0} from Prateek Sir, ${(job.finalNotAvailable || []).length} not available`);
    return;
  }

  // 5. the complete list
  if (job.step === 'list') {
    // Similar part numbers (other last two digits) are put to the agent:
    // their "haan" puts them in the cart — the staff agent reads this message.
    if ((job.similar || []).length) {
      await say(
        bot,
        job.chatId,
        `🔁 *Similar part no. found* — not on the portal as written; the same number with other last two digits is:\n` +
          job.similar
            .map(
              (x, i) =>
                `${i + 1}. ${x.asked} ×${x.qty}${x.name ? ' — ' + String(x.name).split('|')[0].trim() : ''}\n` +
                (x.variants || [x]).map((v, k) => `   ${'abcdefghij'[k]}) *${v.partNo}* — ${v.available > 0 ? v.available + ' in stock' : 'not in stock'}`).join('\n'),
            )
            .join('\n') +
          `\n\nKaunsa chalega? e.g. *1a* (or "1 nahi") — your pick is added and remembered for next time.`,
      );
    }
    const items = (job.withPrateek || []).map((x) => `${x}${(job.qty || {})[x] > 1 ? ' ×' + job.qty[x] : ''}`);
    // ONE LIST, ONLY WHEN EVERY PART IS SETTLED (founder, 13 Oct: "in
    // background find all the part until or unless bot do all search and find
    // all the part"). Parts with Prateek Sir: a one-line note now, and the
    // complete list once he has answered them all (finish()).
    const customerList = !require('./agentPick').isAgentChat(job.phone);
    if (items.length && customerList) {
      // A customer: their choice question is already in the chat; the parts
      // not found are named in plain words (no names of our people).
      const nf = (job.notFoundAsked || []).map((x) => `• "${x}"${(job.qty || {})[x] > 1 ? ' ×' + job.qty[x] : ''}`);
      if (await sendSoFar(bot, job, job.withPrateek || [])) {
        await say(bot, job.chatId, `📄 Ab tak ki list upar PDF mein hai. ${items.length} part confirm ho rahe hain${nf.length ? ':\n' + nf.join('\n') : ''}\n\nConfirm hote hi updated list yahin bhej dunga.`);
      } else if (nf.length) await say(bot, job.chatId, `Ye part note kar liye hain — confirm karke batata hoon:\n${nf.join('\n')}\n\nBaaki sab confirm hote hi poori list yahin bhej dunga.`);
      job.waitingSince = Date.now();
    } else if (items.length && job.askedAgent) {
      job.waitingSince = Date.now(); // the agent's own numbered question is already in the chat
    } else if (items.length) {
      const n = job.received || job.list.length;
      await say(bot, job.chatId, `⏳ ${n} lines checked — ${items.length} part${items.length === 1 ? ' is' : 's are'} being confirmed by Prateek Sir. The complete list comes here once every part is settled.`);
      job.waitingSince = Date.now();
    } else await sendList(bot, job, { unreadable: job.unreadable || [], received: job.received || job.list.length, title: 'Complete list' });
    job.step = items.length ? 'waiting' : 'done';
    save();
    if (job.step === 'done') jobs.delete(job.chatId);
    keepEnquiries(job, job.outAsked || []);
    store.log('list', `${job.chatId}: list done — ${numbers.length} part no(s), ${(job.found || []).length} found by name, ${(job.withPrateek || []).length} with Prateek Sir`);
  }
}

// A LIST'S PARTS ARE ENQUIRIES TOO (founder, 8 Dec: Part trend counted a part asked one by one, never a part on a
// list). Once per list, when it is done: every cart line the list added (not one in the cart before), with what the
// portal said, and the named items with nothing in stock as not available. Never a gate.
function keepEnquiries(job, outAsked = []) {
  if (job.enquiriesKept) return 0;
  job.enquiriesKept = true;
  try {
    const before = new Set(job.cartBefore || []);
    const order = orders.findDraft(job.chatId);
    const lines = ((order && order.lines) || [])
      .filter((l) => !before.has(String(l.partNo || l.item || '').toUpperCase()))
      .map((l) => ({ ...l, source: l.source === 'unidentified' ? 'unknown' : l.source }));
    const out = (outAsked || []).filter((x) => x && x.item).map((x) => ({ item: String(x.item), qty: x.qty, source: 'unavailable', available: 0 }));
    const all = [...lines, ...out];
    if (all.length) require('./inquiries').recordMany(all, { customer: job.phone, chatId: job.chatId });
    return all.length;
  } catch (e) {
    store.log('list', `${job.chatId}: enquiries not kept: ` + String((e && e.message) || e).slice(0, 80));
    return 0;
  }
}

// PARTS SETTLED AFTER THE LIST (founder, 8 Dec): what Prateek Sir answered or the customer picked was not in the cart when
// the list was done, so it is kept here — the part put in the cart with the portal's answer, and "not available" as na.
// Once per asked item (a second call for the same item keeps nothing).
const settledKept = require('./chatState').slot('listSettledKept', { maxAgeMs: 7 * 24 * 60 * 60 * 1000 }); // chatId -> [item]
function keepSettled(chatId, phone, items, add, notAvailable) {
  try {
    const done = new Set(settledKept.get(chatId) || []);
    const fresh = (items || []).filter((it) => !done.has(String(it)));
    if (!fresh.length) return 0;
    const freshSet = new Set(fresh.map(String));
    const wanted = new Set((add || []).map((a) => String(a.partNumber).toUpperCase()));
    const order = orders.findDraft(chatId);
    const lines = ((order && order.lines) || []).filter((l) => wanted.has(String(l.partNo || l.item || '').toUpperCase()));
    const na = (notAvailable || []).filter((it) => freshSet.has(String(it))).map((it) => ({ item: String(it), qty: 1, source: 'unavailable', available: 0 }));
    const all = [...lines, ...na];
    if (all.length) require('./inquiries').recordMany(all, { customer: phone, chatId });
    settledKept.set(chatId, [...done, ...fresh.map(String)].slice(-500));
    return all.length;
  } catch (e) {
    store.log('list', `${chatId}: settled parts not kept as enquiries: ` + String((e && e.message) || e).slice(0, 80));
    return 0;
  }
}

// THE LIST, FROM THE MESSAGE ITSELF (phase 1): at 100+ lines a model's copy
// drops or garbles lines, so a message of 3+ lines is read by code
// (core/listParse); the model's items are the fallback.
// -> { items: [{ text, qty }], received, unreadable }
function readList(body, modelItems) {
  const text = String(body || '');
  if (text.split(/\n/).filter((l) => l.trim()).length >= 3) {
    const parsed = require('./listParse').parseList(text);
    const understood = modelsWording(text, parsed, modelItems);
    if (understood) return { items: understood, received: understood.length, unreadable: parsed.unreadable };
    if (parsed.items.length >= 2) return { items: parsed.items.map((x) => ({ text: x.text, qty: x.qty })), received: parsed.received, unreadable: parsed.unreadable };
  }
  const items = (modelItems || []).map((x) => ({ text: String((x && x.text) || '').trim(), qty: Math.max(1, Math.floor(Number(x && x.qty)) || 1) })).filter((x) => x.text);
  return { items, received: null, unreadable: [] };
}

// THE AGENT'S WORDING, ON A LIST SHORT ENOUGH TO COPY WHOLE (founder, 4 Nov; live, Bhupendra:
// "2 set 16 no cartrend wiper" searched as written finds an old code with no stock, while
// "Cartrend wiper blade 16 inch" is the part taught to us; and "Panwar Motor ka ye order punch
// hona hai" under the list is no part). Used only when every line with a quantity is there
// and every part number in it was really written; otherwise the message itself, as before.
const MODEL_WORDING_MAX = 30;
function modelsWording(text, parsed, modelItems) {
  const items = (modelItems || []).map((x) => ({ text: String((x && x.text) || '').trim(), qty: Math.max(1, Math.floor(Number(x && x.qty)) || 1) })).filter((x) => x.text);
  if (!items.length || parsed.items.length > MODEL_WORDING_MAX) return null;
  if (items.length > parsed.items.length || items.length < parsed.items.filter((x) => !x.qtyMissing).length) return null;
  const written = text.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const invented = items.some((x) => looksLikeNumber(x.text) && !written.includes(x.text.toUpperCase().replace(/[^A-Z0-9]/g, '')));
  if (invented) return null;
  // A name the assistant guessed is taken out of its wording (core/ownWords; founder, 7 Dec: "8000 perfomax
  // 5w40" became "Motul 8000 X-cess 5W40").
  const own = require('./ownWords');
  return items.map((x) => (looksLikeNumber(x.text) ? x : { ...x, text: own.keep(x.text, text).text }));
}

// Three lines or more, each read as a part: a list, whichever tool the agent reached for.
// A LIST CARRIES QUANTITIES OR PART NUMBERS (founder, 5 Dec; live, Nirmal: "Ha sir peti me 288 pcs h / Ishka do peti ka
// so bnega / Yani / 288×2=576 pcs total" — his answer about one part's quantity — was forced into a 4-"part" list, all
// "kuch close nahi mila"). At least half its lines, and two or more, must say how many or give a part number;
// sentences go to the assistant as they are.
function readsAsList(body, least = 3) {
  const text = String(body || '');
  if (text.split(/\n/).filter((l) => l.trim()).length < least) return false;
  const items = require('./listParse').parseList(text).items;
  if (items.length < least) return false;
  const ai = require('./ai');
  const partish = items.filter((x) => !x.qtyMissing || looksLikeNumber(x.text) || ai.partNumberIn(x.text)).length;
  return partish >= Math.max(2, Math.ceil(items.length / 2));
}

// -> { started, lines } | { error }
function start(bot, { chatId, phone, customer, list, received = null, unreadable = [], asker = null }) {
  if (!bot || !bot.transport) return { error: 'not available here' };
  if (!customer || !customer.buyerId) return { error: 'no customer' };
  const job = {
    chatId,
    phone,
    customer: { buyerId: customer.buyerId, name: customer.name || null, branchId: customer.branchId || null, phone: customer.phone || null },
    list: list.map((x) => ({ text: String(x.text), qty: Math.max(1, Number(x.qty) || 1) })),
    received,
    unreadable,
    asker: asker || customer.name || 'customer',
    step: 'numbers',
    nextBatch: 0,
    cartBefore: (((orders.findDraft(chatId) || {}).lines) || []).map((l) => String(l.partNo || l.item || '').toUpperCase()),
    startedAt: Date.now(),
  };
  jobs.set(chatId, job);
  run(bot, job).catch(async (e) => {
    store.log('list', `${chatId}: list stopped: ` + String((e && e.message) || e).slice(0, 120));
    await say(bot, chatId, 'List check beech mein ruk gaya — jitna hua wo cart mein hai. List dobara bhej dijiye, main baaki dekh leta hoon.').catch(() => {});
  });
  store.log('list', `${chatId}: list started — ${job.list.length} item(s) for ${job.customer.name || job.customer.buyerId}`);
  return { started: true, lines: received || job.list.length };
}

// PRATEEK SIR HAS ANSWERED EVERYTHING (core/escalation): his parts go in the
// cart at the list's quantities, and the FINAL list goes out.
// `part`: 'pick' (their own choices) or 'prateek' (his answers) — when a
// customer's list waits on both, the complete list goes once both are in.
async function finish({ bot, chatId, phone, items, answers, part = null }) {
  const job = jobs.get(chatId) || null;
  // An answer for a list that was cancelled meanwhile: its parts are not wanted.
  if (part === 'prateek' && cancelled.get(chatId) && !(job && (items || []).some((it) => Object.prototype.hasOwnProperty.call(job.qty || {}, it)))) {
    store.log('list', `${chatId}: ${(items || []).length} answer(s) for a cancelled list — nothing added`);
    return;
  }
  const customer = (job && job.customer) || require('./salesOrder').activeCustomer(chatId);
  if (!customer || !bot) return;
  const cfg = { configurable: { bot, chatId, phone, customer, notAsked: true } };
  const add = [];
  const notAvailable = [];
  for (const it of items || []) {
    const a = String((answers || {})[it] || '').trim();
    const pn = a.match(/\b[A-Z0-9][A-Z0-9-]{5,}\b/i);
    if (/not available|^no\b|nahi/i.test(a) || !pn) notAvailable.push(it);
    else add.push({ partNumber: pn[0].toUpperCase(), qty: Number(((job && job.qty) || {})[it]) || 1 });
  }
  if (add.length) await require('./patience').run(() => cart().addToOrder.invoke({ items: add, confirmed: true }, cfg)).catch(() => null);
  keepSettled(chatId, (job && job.phone) || phone, items, add, notAvailable);
  if (job && part && Array.isArray(job.pendingParts)) {
    job.pendingParts = job.pendingParts.filter((p) => p !== part);
    job.notAvailable = (job.notAvailable || []).concat(notAvailable);
    if (job.pendingParts.length) {
      jobs.set(chatId, job);
      store.log('list', `${chatId}: ${part} settled — still waiting on ${job.pendingParts.join(', ')}`);
      return { waiting: job.pendingParts };
    }
    notAvailable.splice(0, notAvailable.length, ...job.notAvailable);
  }
  if (job) {
    job.step = 'final';
    job.finalNotAvailable = [...notAvailable];
    job.finalAdded = add.length;
    jobs.set(chatId, job);
    return run(bot, job);
  }
  await sendList(bot, { chatId, customer, list: [], received: (items || []).length }, { notAvailable, unreadable: [], received: null, title: 'Complete list' });
  store.log('list', `${chatId}: final list sent — ${add.length} from Prateek Sir, ${notAvailable.length} not available`);
}

// Lines a customer could not choose ("pata nahi") go on to Prateek Sir; the
// list then waits for him too.
async function toPrateek(bot, chatId, items) {
  const job = jobs.get(chatId);
  if (!job || !items.length) return { asked: [] };
  const r = await escalateItems(bot, job, items);
  if (r.asked.length) job.pendingParts = [...new Set([...(job.pendingParts || []), 'prateek'])];
  job.qty = { ...(job.qty || {}), ...Object.fromEntries(items.map((u) => [u.item, u.qty])) };
  jobs.set(chatId, job);
  return r;
}

// AFTER A RESTART (phase 5): every job that had not reached its list picks up
// at the step it stopped at. A day-old one is let go.
function resume(bot) {
  let n = 0;
  for (const [chatId, job] of [...jobs.entries()]) {
    if (!job || ['waiting', 'done'].includes(job.step)) continue;
    if (!job.portalWait && Date.now() - (job.startedAt || 0) > 24 * 60 * 60 * 1000) {
      jobs.delete(chatId);
      continue;
    }
    n++;
    run(bot, job).catch((e) => store.log('list', `${chatId}: resumed list stopped: ` + String((e && e.message) || e).slice(0, 120)));
  }
  if (n) store.log('list', `${n} list check(s) resumed after the restart`);
  if (!resume.timer) {
    resume.timer = setInterval(() => overdue(bot).catch(() => {}), 15 * 60 * 1000);
    if (resume.timer.unref) resume.timer.unref();
    resume.portalTimer = setInterval(() => portalTick(bot), 60 * 1000);
    if (resume.portalTimer.unref) resume.portalTimer.unref();
  }
  return n;
}

// Lists waiting on the portal whose next try has come.
function portalTick(bot) {
  let n = 0;
  for (const [chatId, job] of [...jobs.entries()]) {
    if (!job || !job.portalWait || running.has(chatId) || (job.portalNextAt || 0) > Date.now()) continue;
    n++;
    run(bot, job).catch((e) => store.log('list', `${chatId}: list retry stopped: ` + String((e && e.message) || e).slice(0, 120)));
  }
  return n;
}

// A list of this chat is still on its way: it will send its own complete list.
function checking(chatId) {
  const job = jobs.get(chatId);
  return Boolean(job && !['waiting', 'done'].includes(job.step));
}

// PRATEEK SIR HAS NOT ANSWERED IN 4 HOURS: the list so far goes out, the
// open parts marked as still with him, so nobody waits blind; his answers
// still bring the complete list after.
const OVERDUE_MS = 4 * 60 * 60 * 1000;

// THE LIST'S OWN CUSTOMER IS NO LONGER THE ONE IN HAND (founder, 5 Nov; live, Roshan: "why bot give random file and
// text": the Himalaya cart had been parked for four hours when "List so far" came with "0 in the cart" and an Excel
// of one line). The list stays open; it is only not reported. Its cart is read from the chat's current draft, so
// anything else would report another customer's cart, or none.
function sameCustomer(order, c) {
  const a = order && order.customer;
  if (!a || typeof a !== 'object' || !c) return true; // not known: as before
  if (a.buyerId && c.buyerId) return Number(a.buyerId) === Number(c.buyerId);
  return !a.name || !c.name || String(a.name).trim().toLowerCase() === String(c.name).trim().toLowerCase();
}
function movedOn(job) {
  const draft = orders.findDraft(job.chatId);
  if (draft) return !sameCustomer(draft, job.customer);
  // An order for this customer from ANY chat counts (founder, 11 Nov; live, Car Shoppe: Ronak punched 3650 and 3657 from
  // his own chat, and "List so far" still came at 09:56). Another chat's order only on the same buyer id.
  const buyer = job.customer && job.customer.buyerId;
  const theirs = (o) => (o.chatId === job.chatId ? sameCustomer(o, job.customer) : Boolean(buyer) && Number(o.customer && o.customer.buyerId) === Number(buyer));
  return store.orders().some((o) => o.status !== 'cancelled' && theirs(o) && (o.status === 'parked' || Date.parse(o.createdAt) >= (job.startedAt || 0)));
}

async function overdue(bot) {
  let n = 0;
  for (const [, job] of [...jobs.entries()]) {
    if (!job || job.step !== 'waiting' || job.lateSent || Date.now() - (job.waitingSince || job.startedAt || 0) < OVERDUE_MS) continue;
    job.lateSent = Date.now();
    jobs.set(job.chatId, job);
    if (movedOn(job)) {
      store.log('list', `${job.chatId}: list so far not sent — ${(job.customer && job.customer.name) || 'that customer'} is no longer in hand; the list stays open`);
      continue;
    }
    // OUR TEAM TOOK IT ON (founder, 11 Nov: the bot and our sales team are one team): one of our people wrote in this
    // chat after the list began, so the list is theirs; no late card from the bot.
    if (require('./teamActive').lastAt(job.chatId) > (job.startedAt || 0)) {
      store.log('list', `${job.chatId}: list so far not sent — our team has been talking here since the list began; the list stays open`);
      continue;
    }
    const items = (job.withPrateek || []).map((x) => `${x}${(job.qty || {})[x] > 1 ? ' ×' + job.qty[x] : ''}`);
    // An agent's own question still open: Prateek Sir has not been asked, the agent has (5 Nov, live: "Prateek Sir is
    // confirming" for a part only Roshan was asked about). Their "pata nahi" closes it and goes on to him.
    const agentPick = require('./agentPick');
    const theirAnswer = Boolean(agentPick.isAgentChat(job.phone) && agentPick.get(job.chatId));
    await sendList(bot, job, { withPrateek: items, theirAnswer, unreadable: job.unreadable || [], received: job.received || job.list.length, title: 'List so far' }).catch(() => {});
    n++;
  }
  return n;
}

module.exports = {
  drop,
  _keepEnquiries: keepEnquiries,
  _keepSettled: keepSettled,
  _sameKind: sameKind, readsAsList, readList, start, finish, resume, overdue, fullList, looksLikeNumber, checking, _portalTick: portalTick, _jobs: jobs, _run: run , _similarByLastDigits: similarByLastDigits, toPrateek, _sendList: sendList, _listPdfData: listPdfData, withStock };
