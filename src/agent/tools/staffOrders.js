'use strict';
// THE STAFF ASSISTANT TAKES AN ORDER ITSELF (founder, 9 Oct: "make the agent
// fully agentic no regex or deterministic code used").
//
// Until now a salesman's order went through ONE tool, `desk`, which typed his
// words into the regex desk (bots/customerBot + core/salesOrder) — and the
// desk decided what "Final", "8 order krdo" or "haan" meant. 8 Oct, live,
// Bhupendra: "Final" became the same line again (x8 -> x16) and "8 order krdo"
// was read as nothing; he was told the order was punched and it never was.
//
// Here the MODEL decides — which customer, what goes in the cart, when he has
// said to place it — and these tools only DO: search the accounts, set the
// customer, change the cart, place the order. The cart tools are the
// customers' own (agent/tools/orders), run for the customer this salesman has
// chosen (core/salesOrder keeps who that is, exactly as the desk did), so the
// pricing, the payment hold, the approval route and the one-punch lock are the
// same code as before.
const { tool } = require('langchain');
const { z } = require('zod');

const store = require('../../store');
const orders = require('../../core/orders');
const salesOrder = require('../../core/salesOrder');
const chatState = require('../../core/chatState');
const cart = require('./orders');

// What find_customer last showed this chat: use_customer picks from it.
const found = chatState.slot('staffTools.found');

const cfgOf = (config) => (config && config.configurable) || {};
const chatOf = (config) => cfgOf(config).chatId || null;
const t = (chatId) => require('../../core/lang').for(chatId);

const shortRow = (r, i) => ({
  n: i + 1,
  accountId: Number(r.id),
  name: r.name || null,
  phone: r.phone || r.mobile || null,
  gst: r.gst_no || null,
  place: r.state_name || null,
});

const findCustomer = tool(
  async ({ phone, gst, name }, config) => {
    const chatId = chatOf(config);
    let rows = [];
    try {
      if (phone) rows = await salesOrder.findByKey({ phone: '91' + store.normPhone(phone).slice(-10) });
      else if (gst) rows = await salesOrder.findByKey({ gst: String(gst).trim().toUpperCase() });
      else if (name) rows = (await salesOrder.findCustomers(name)).top || [];
      else return JSON.stringify({ error: 'give a phone number, a GST number or a name' });
    } catch (e) {
      return JSON.stringify({ error: 'the customer list could not be read just now — try again in a minute' });
    }
    rows = (rows || []).slice(0, 8);
    if (chatId) found.set(chatId, { rows, at: Date.now() });
    store.log('staff-tools', `${chatId}: find_customer ${phone || gst || name} -> ${rows.length}`);
    if (!rows.length) return JSON.stringify({ found: 0, note: 'no account matches — ask for another spelling, the phone number or the GST number; or offer to open a new account' });
    return JSON.stringify({ found: rows.length, customers: rows.map(shortRow), next: rows.length === 1 ? 'confirm this is the customer with use_customer' : 'show the list numbered and ask which one; then use_customer with its accountId' });
  },
  {
    name: 'find_customer',
    description:
      'Find a customer account on the dealer portal by the phone number, the GST number or the name the staff member gave. Give ONE of the three. Returns the matching accounts; it chooses none of them.',
    schema: z.object({
      phone: z.string().optional().describe('a 10-digit mobile number, as written'),
      gst: z.string().optional().describe('a 15-character GSTIN'),
      name: z.string().optional().describe('the shop or customer name, as written'),
    }),
  },
);

const useCustomer = tool(
  async ({ accountId }, config) => {
    const chatId = chatOf(config);
    if (!chatId) return JSON.stringify({ error: 'no chat' });
    const last = found.get(chatId);
    const row = last && (last.rows || []).find((r) => Number(r.id) === Number(accountId));
    if (!row) return JSON.stringify({ error: 'that account was not in the last find_customer result — call find_customer first' });
    // The same two steps the desk takes when a salesman picks from its list.
    salesOrder.start(chatId, [row], null, 'order');
    const chosen = await salesOrder.choose(chatId, 0);
    if (!chosen || !chosen.customer) return JSON.stringify({ error: 'the account could not be opened — try again' });
    // The account row itself, for the ledger, invoices and orders below.
    found.set(chatId, { ...last, chosen: row, at: Date.now() });
    let card = null;
    try {
      card = await salesOrder.customerCard(row, t(chatId));
    } catch (_) {
      card = null;
    }
    store.log('staff-tools', `${chatId}: use_customer ${row.id} ${row.name}`);
    return JSON.stringify({
      customer: { accountId: chosen.customer.buyerId || Number(row.id), name: chosen.customer.name || row.name },
      card,
      next: 'the cart and the order are for this customer now; ask what to order',
    });
  },
  {
    name: 'use_customer',
    description: 'Work for this customer from now on: every cart and order tool acts for them. Pass the accountId from find_customer. Returns their details (balance, credit limit, collection days, agent) to show.',
    schema: z.object({ accountId: z.number().describe('the accountId from find_customer') }),
  },
);

// The customer's own cart tool, run for the customer this salesman has chosen.
function forChosen(base) {
  return tool(
    async (input, config) => {
      const c = cfgOf(config);
      const customer = c.chatId ? salesOrder.activeCustomer(c.chatId) : null;
      if (!customer) return JSON.stringify({ error: 'no customer is chosen yet — find_customer, then use_customer' });
      return base.invoke(input, { configurable: { ...c, customer } });
    },
    { name: base.name, description: 'For the customer chosen with use_customer. ' + base.description, schema: base.schema },
  );
}

const showCart = forChosen(cart.showCart);
const addToOrder = forChosen(cart.addToOrder);
const changeQuantity = forChosen(cart.changeQuantity);
const removeFromOrder = forChosen(cart.removeFromOrder);
const cancelOrder = forChosen(cart.cancelOrder);

// A WHOLE LIST, EVERY STEP, NO MATTER HOW LONG IT TAKES (founder, 13 Oct:
// "search agent search all the part didn't matter the time but give all the
// information with partno. part name, and stock available. if bot not find
// any item web search and still didn't find ask prateek sir for part no. and
// then make a complete final list to agent/customer").
//
// take_list answers at once ("checking N lines") and the list runs in the
// background — no chat-turn deadline. The steps are code, not instructions
// the model may skip:
//   1. every part number -> the cart (one call)
//   2. every named item -> searched together (find_parts: what we were taught,
//      our catalogue, the portal, then the web)
//   3. what the search found -> the cart
//   4. everything still unsettled — several parts fit, nothing found even on
//      the web, a part number the portal does not know — -> Prateek Sir as ONE
//      list; his answers are learned
//   5. the COMPLETE list goes to the chat: every line with part number, part
//      name, quantity, stock and price — and again, final, once Prateek Sir
//      has answered everything (finishList, from core/escalation).
const looksLikeNumber = (s) => {
  const t = String(s || '').trim();
  return /^[A-Za-z0-9][A-Za-z0-9\-_./ ]{4,28}$/.test(t) && /\d/.test(t) && /[A-Za-z]/.test(t) && t.split(/\s+/).length <= 2 && !/\b(inch|number|no\.?|pcs?|piece|ltr|litre|ml)\b/i.test(t);
};

// One line of the list, as the person reads it: number, name, qty, stock, price.
function listLine(l, i) {
  const q = Math.max(1, Number(l.qty) || 1);
  const have = Math.max(0, Number(l.available) || 0);
  const name = String(l.partName || l.name || '').replace(/\s*\|\s*#\S+\s*$/, '').replace(/\s+/g, ' ').trim();
  const pn = l.partNo || l.item;
  const eta = require('../../config').onOrderEtaDays;
  const stock =
    l.source === 'unidentified' || l.source === 'unknown'
      ? 'not recognised by the portal'
      : have >= q
        ? `✅ in stock (${q})`
        : have > 0
          ? `🟡 partially available — ${have} of ${q} now, ${q - have} in ~${eta} days`
          : `❌ not available — ~${eta} days`;
  const price = require('../../core/availability').priceOf(l).replace(/^\s*—\s*/, '');
  return `${i}. *${pn}*${name && name.toUpperCase() !== String(pn).toUpperCase() ? ' — ' + name.slice(0, 60) : ''}\n   Qty ${q} · ${stock}${price ? ' · ' + price : ''}`;
}

// The whole cart as the final list, plus what is still with Prateek Sir.
function fullList(chatId, customer, { withPrateek = [], notAvailable = [], unreadable = [], received = null, title = 'Complete list' } = {}) {
  const order = orders.findDraft(chatId);
  const lines = ((order && order.lines) || []).filter((l) => l.source !== 'unidentified' && l.source !== 'unknown');
  const eta = require('../../config').onOrderEtaDays;
  const have = (l) => Math.max(0, Number(l.available) || 0);
  const inStock = lines.filter((l) => have(l) >= (Number(l.qty) || 1)).length;
  const partial = lines.filter((l) => have(l) > 0 && have(l) < (Number(l.qty) || 1)).length;
  const none = lines.length - inStock - partial;
  // EVERY LINE ACCOUNTED FOR (phase 1): how many came in, and where each went.
  const summary = [
    received ? `${received} line${received === 1 ? '' : 's'} received` : null,
    `${lines.length} in the cart (✅ ${inStock} in stock · 🟡 ${partial} partial · ❌ ${none} not available, ~${eta} days)`,
    withPrateek.length ? `⏳ ${withPrateek.length} with Prateek Sir` : null,
    notAvailable.length ? `❌ ${notAvailable.length} not available (Prateek Sir)` : null,
    unreadable.length ? `⚠️ ${unreadable.length} line${unreadable.length === 1 ? '' : 's'} not readable` : null,
  ].filter(Boolean).join('\n');
  const out = [`📋 *${title}* — ${customer && customer.name ? customer.name : 'cart'}`, summary, ''];
  lines.forEach((l, i) => out.push(listLine(l, i + 1)));
  if (notAvailable.length) out.push('', '❌ *Not available (Prateek Sir):*', ...notAvailable.map((x) => `• ${x}`));
  if (withPrateek.length) out.push('', '⏳ *Prateek Sir is confirming these* — the final list comes here once he answers:', ...withPrateek.map((x) => `• ${x}`));
  if (unreadable.length) out.push('', '⚠️ *Could not read these lines* — please send them again:', ...unreadable.map((x) => `• ${x}`));
  out.push('', 'Order place kar dun? (haan / kuch badalna hai)');
  return out.join('\n');
}

// The quantity each item had on the list, for when Prateek Sir answers it.
const listQty = require('../../core/chatState').slot('takeList.qty', { maxAgeMs: 3 * 24 * 60 * 60 * 1000 });

async function sendTo(bot, chatId, text) {
  const id = await bot.transport.sendToChat(chatId, text);
  if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, text);
}

async function runList(c, customer, list) {
  const bot = c.bot;
  const cfg = { configurable: { ...c, customer } };
  const numbers = list.filter((x) => looksLikeNumber(x.text));
  const words = list.filter((x) => !looksLikeNumber(x.text));
  // 1. the part numbers, in batches of 30 (phase 2): one number the portal
  // does not know only holds up its own batch, and a long list never rides on
  // one huge request.
  let cartNow = null;
  for (let i = 0; i < numbers.length; i += 30) {
    const batch = numbers.slice(i, i + 30);
    const r = JSON.parse(await cart.addToOrder.invoke({ items: batch.map((x) => ({ partNumber: x.text.toUpperCase().replace(/\s+/g, ''), qty: x.qty })), confirmed: true }, cfg).catch((e) => JSON.stringify({ error: String((e && e.message) || e) })));
    if (r && r.cart) cartNow = r;
    else store.log('staff-tools', `${c.chatId}: take_list batch ${i / 30 + 1} not added: ` + String((r && r.error) || '').slice(0, 100));
  }
  // 2. the named items, together — our sources first, then the web
  const found = [];
  const unsettled = [];
  if (words.length) {
    const fp = JSON.parse(await require('./parts').findParts.invoke({ items: words.map((x) => ({ description: x.text, qty: x.qty, anyCar: x.anyCar })) }, cfg));
    for (const it of fp.items || []) {
      const parts = it.parts || [];
      if (it.result === 'found' && parts[0]) found.push({ partNumber: parts[0].partNo, qty: Number(it.qty) || 1, asked: it.asked });
      else unsettled.push({ item: it.asked, qty: Number(it.qty) || 1, options: it.result === 'options' ? parts.map((p) => ({ partNo: p.partNo, name: p.name || undefined })) : [] });
    }
  }
  // 3. what the search found
  if (found.length) {
    const r = JSON.parse(await cart.addToOrder.invoke({ items: found.map((f) => ({ partNumber: f.partNumber, qty: f.qty })), confirmed: true }, cfg));
    if (r.cart) cartNow = r;
  }
  // part numbers the portal did not know: out of the cart, to Prateek Sir
  const order = orders.findDraft(c.chatId);
  const unknown = ((order && order.lines) || []).filter((l) => l.source === 'unidentified');
  for (const l of unknown) unsettled.push({ item: l.partNo || l.item, qty: Number(l.qty) || 1, options: [] });
  if (unknown.length && order) {
    order.lines = order.lines.filter((l) => l.source !== 'unidentified');
    store.save();
  }
  // 4. Prateek Sir, once, for all of it
  if (unsettled.length) {
    listQty.set(c.chatId, { ...(listQty.get(c.chatId) || {}), ...Object.fromEntries(unsettled.map((u) => [u.item, u.qty])) });
    await require('../staff')._askPrateek.invoke({ items: unsettled, fromList: true, whatYouTried: 'from a list for ' + (customer.name || 'the customer') + ': searched our catalogue, the portal and the web' }, cfg);
  }
  // 5. the complete list
  await sendTo(bot, c.chatId, fullList(c.chatId, customer, { withPrateek: unsettled.map((u) => `${u.item}${u.qty > 1 ? ' ×' + u.qty : ''}`), unreadable: list.unreadable || [], received: list.received || list.length, title: unsettled.length ? 'List checked' : 'Complete list' }));
  store.log('staff-tools', `${c.chatId}: take_list done — ${numbers.length} part no(s), ${found.length} found by name, ${unsettled.length} to Prateek Sir`);
}

const takeList = tool(
  async ({ items }, config) => {
    const c = cfgOf(config);
    const customer = c.chatId ? salesOrder.activeCustomer(c.chatId) : null;
    if (!customer) return JSON.stringify({ error: 'no customer is chosen yet — find_customer, then use_customer' });
    // READ FROM THE MESSAGE ITSELF (phase 1): at 100+ lines the model's own
    // copy drops or garbles lines, so the list comes from the message the
    // staff member sent, by code (core/listParse). The model's items are the
    // fallback for a message that is not itself the list.
    let list = [];
    let received = null;
    let unreadable = [];
    const body = String((c.message && c.message.body) || '');
    if (body.split(/\n/).filter((l) => l.trim()).length >= 3) {
      const parsed = require('../../core/listParse').parseList(body);
      if (parsed.items.length >= 2) {
        list = parsed.items.map((x) => ({ text: x.text, qty: x.qty, anyCar: true }));
        received = parsed.received;
        unreadable = parsed.unreadable;
      }
    }
    if (!list.length) list = (items || []).map((x) => ({ text: String((x && x.text) || '').trim(), qty: Math.max(1, Math.floor(Number(x && x.qty)) || 1), anyCar: Boolean(x && x.anyCar) })).filter((x) => x.text);
    if (!list.length) return JSON.stringify({ error: 'no items given' });
    list.received = received;
    list.unreadable = unreadable;
    if (!c.bot || !c.bot.transport) return JSON.stringify({ error: 'not available here' });
    runList(c, customer, list).catch(async (e) => {
      store.log('staff-tools', `${c.chatId}: take_list failed: ` + String((e && e.message) || e).slice(0, 120));
      await sendTo(c.bot, c.chatId, 'List check beech mein ruk gaya — jitna hua wo cart mein hai. List dobara bhej dijiye, main baaki dekh leta hoon.').catch(() => {});
    });
    store.log('staff-tools', `${c.chatId}: take_list started — ${list.length} line(s) for ${customer.name || customer.buyerId}`);
    return JSON.stringify({
      started: true,
      lines: list.length,
      note: `Tell them in ONE short line that you are checking all ${list.length} lines for ${customer.name || 'the customer'} and the complete list (part number, name, stock, price) will come here in a few minutes. Say nothing about any part yet, and send nothing else — the list itself is sent separately.`,
    });
  },
  {
    name: 'take_list',
    description:
      'A LIST of parts for the chosen customer (3 or more lines — part numbers and/or parts named in words). Starts the whole check and returns at once: every part number goes in the cart, every named item is searched (our catalogue, the portal, then the web), what is found goes in the cart, and whatever is still unsettled goes to Prateek Sir. The complete list (part number, name, stock, price) is then sent to the chat by itself, and again, final, once Prateek Sir has answered. Never take a list line by line.',
    schema: z.object({
      items: z
        .array(z.object({ text: z.string().describe('the part number exactly as written, or the item in words with its brand and size (a heading like "Cartrend wiper blade" + "14 number" becomes "Cartrend wiper blade 14 inch")'), qty: z.number().optional(), anyCar: z.boolean().optional().describe('true for a named item that fits any car: car care, additives, oils, wipers or bulbs by size, horns') }))
        .describe('every line of their list, one entry per part'),
    }),
  },
);

// PRATEEK SIR HAS ANSWERED EVERYTHING the list sent him (core/escalation):
// his part numbers go in the cart, and the complete FINAL list goes out.
async function finishList({ bot, chatId, phone, items, answers }) {
  const customer = salesOrder.activeCustomer(chatId);
  if (!customer || !bot) return;
  const c = { chatId, phone, bot };
  const cfg = { configurable: { ...c, customer } };
  const add = [];
  const notAvailable = [];
  for (const it of items || []) {
    const a = String((answers || {})[it] || '').trim();
    const pn = a.match(/\b[A-Z0-9][A-Z0-9-]{5,}\b/i);
    if (/not available|^no\b|nahi/i.test(a) || !pn) notAvailable.push(it);
    else add.push({ partNumber: pn[0].toUpperCase(), qty: Number((listQty.get(chatId) || {})[it]) || 1, asked: it });
  }
  // The quantity they asked for, kept from the list question.
  if (add.length) await cart.addToOrder.invoke({ items: add.map((x) => ({ partNumber: x.partNumber, qty: x.qty })), confirmed: true }, cfg).catch(() => null);
  await sendTo(bot, chatId, fullList(chatId, customer, { notAvailable, title: 'Final list' }));
  store.log('staff-tools', `${chatId}: take_list final list sent — ${add.length} from Prateek Sir, ${notAvailable.length} not available`);
}

// LESS DISCOUNT ON A PART, FOR THIS ORDER (founder, 10 Oct: "add a feature
// agent can reduce the discount on part while punching order"). Only DOWN from
// what the cart line carries — a higher % is a discount request and goes to
// approval (request_discount). Kept on the line (discountCap), so the punch
// sends it in place of the customer's rule (dealerPortal.discountForPunch).
const reduceDiscount = tool(
  async ({ partNo, percent, salePrice }, config) => {
    const c = cfgOf(config);
    const customer = c.chatId ? salesOrder.activeCustomer(c.chatId) : null;
    if (!customer) return JSON.stringify({ error: 'no customer is chosen yet — find_customer, then use_customer' });
    const order = orders.findDraft(c.chatId);
    if (!order || !order.lines.length) return JSON.stringify({ error: 'the cart is empty' });
    const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const line = order.lines.find((l) => norm(l.partNo || l.item) === norm(partNo));
    if (!line) return JSON.stringify({ error: `${partNo} is not in the cart`, inCart: order.lines.map((l) => l.partNo || l.item) });
    const mrp = Number(line.mrp) || 0;
    const now = Number(line.discountPercent) || 0;
    let pct = percent;
    if (pct == null && salePrice != null) {
      if (!mrp) return JSON.stringify({ error: `${line.partNo || line.item} has no MRP here — give the discount as a %` });
      pct = Math.round((1 - Number(salePrice) / mrp) * 10000) / 100;
    }
    pct = Number(pct);
    if (!Number.isFinite(pct) || pct < 0) return JSON.stringify({ error: 'give the new discount as a % (0 or more), or the sale price per piece' });
    if (pct >= now) {
      return JSON.stringify({
        changed: false,
        currentPercent: now,
        why: pct === now ? 'that is already the discount on this part' : `this can only LOWER the discount (it is ${now}% now); a higher discount is a request for approval — request_discount`,
      });
    }
    const round2 = (v) => Math.round(v * 100) / 100;
    line.discountCap = pct;
    line.discountPercent = pct;
    if (mrp) line.rate = line.price = round2(mrp * (1 - pct / 100));
    store.save();
    store.log('staff-tools', `${c.chatId}: reduce_discount ${order.id} ${line.partNo || line.item} ${now}% -> ${pct}%`);
    return JSON.stringify({
      changed: true,
      partNo: line.partNo || line.item,
      from: now + '%',
      to: pct + '%',
      pricePerPiece: line.rate != null ? 'Rs.' + line.rate : null,
      mrp: mrp ? 'Rs.' + mrp : null,
      note: 'only for this order — the customer\'s discount rule is unchanged. Show the cart line with the new price.',
    });
  },
  {
    name: 'reduce_discount',
    description:
      'Give LESS discount on one part in the chosen customer\'s cart, for this order only — "is part pe 10% hi lagao", "ye 180 mein do". The new % (or the sale price per piece) must be lower than the discount the line has now; it is used when the order is punched instead of the customer\'s discount rule. A HIGHER discount is never this — that is request_discount, for approval.',
    schema: z.object({
      partNo: z.string().describe('the part in the cart'),
      percent: z.number().optional().describe('the new, lower discount %'),
      salePrice: z.number().optional().describe('or: the price per piece to sell at (MRP minus the new discount)'),
    }),
  },
);

// What the punch left out — not in stock, or the rest of a short line — read
// off the cart after it (core/orders keeps each line's stock on it).
function leftOut(order) {
  const real = (order.lines || []).filter((l) => l.source !== 'unidentified' && l.source !== 'unknown');
  return {
    skipped: real.filter((l) => !(Number(l.available) > 0)),
    short: real
      .filter((l) => Number(l.available) > 0 && Number(l.available) < Number(l.qty))
      .map((l) => ({ partNo: l.partNo || l.item, item: l.item, asked: Number(l.qty), punched: Number(l.available) })),
  };
}

const placeOrder = tool(
  async (_input, config) => {
    const c = cfgOf(config);
    const customer = c.chatId ? salesOrder.activeCustomer(c.chatId) : null;
    if (!customer) return JSON.stringify({ placed: false, error: 'no customer is chosen yet — find_customer, then use_customer' });
    const order = orders.findDraft(c.chatId);
    if (!order || !order.lines.length) return JSON.stringify({ placed: false, error: 'the cart is empty' });
    const out = JSON.parse(await cart.confirmOrder.invoke({}, { configurable: { ...c, customer, staffPlace: true } }));
    // The parts it could not punch go to the purchase bot for an ETA, as on
    // every other way an order is placed (core/etaAsk).
    const bot = c.bot;
    const nothingInStock = !out.placed && order.lines.every((l) => !(Number(l.available) > 0));
    if (bot && bot.offerEta && (out.placed || nothingInStock)) {
      const res = out.placed ? leftOut(order) : { skipped: order.lines, short: [] };
      if (res.skipped.length || res.short.length) {
        // ASKED SEPARATELY, AFTER THIS REPLY (founder, 13 Oct: "for ETA order
        // ask agent/customer sepratly for approval. and this problem never
        // come again" — ORD-1182: the ETA question went out before "order
        // placed", and the reply said the part had been sent to the purchase
        // bot when only the question had gone). The question is queued and
        // sent right after the agent's reply; nothing goes to the purchase
        // bot until they say haan.
        const asked = await bot.offerEta(order, res, out.orderNumber || null, { afterReply: true }).catch(() => null);
        if (asked && asked.viaPurchase) out.etaAskedOfPurchase = { ref: require('../../core/etaAsk').ref(asked.ask), parts: asked.ask.lines.length, note: 'the purchase bot was asked when these come; its answer comes to this chat' };
        else if (asked && asked.consentAsked) {
          out.etaQuestionFollows = {
            parts: asked.lines.map((l) => `${l.partNo || l.item} x${l.qty}`),
            note: 'NOTHING has been sent to the purchase bot or any vendor. Right after your reply, a SEPARATE message asks them whether to get these on ETA (haan / nahi). In your reply say only that these parts (or pieces) were not in stock and that a separate ETA question follows for their yes or no — never that anything was sent, ordered or asked for them.',
          };
        }
      }
    }
    store.log('staff-tools', `${c.chatId}: place_order ${order.id} -> ${out.placed ? 'placed ' + (out.orderNumber || '') : JSON.stringify(out).slice(0, 120)}`);
    return JSON.stringify(out);
  },
  {
    name: 'place_order',
    description:
      'Place the order in the cart for the chosen customer — on the dealer portal, or to the Sales Head when it needs approval. THIS CANNOT BE UNDONE. Call it only when the staff member has clearly told you to place it after seeing the cart ("final", "punch karo", "order kar do", "8 order krdo" for the 8 in stock). Only what is in stock is punched; anything else goes to the purchase bot for an ETA by itself. Say "placed" only when it returns placed:true with an orderNumber.',
    schema: z.object({}),
  },
);

// ---------------------------------------------------------------- documents
// The chosen customer's ledger, invoices, orders and signed bills — slice 2.
// Which invoice or which order is the model's choice, from the lists these
// return; the desk used to pick them out of the message with patterns.

// The account row use_customer chose, or null.
function chosenRow(config) {
  const chatId = chatOf(config);
  const f = chatId ? found.get(chatId) : null;
  const active = chatId ? salesOrder.activeCustomer(chatId) : null;
  if (!f || !f.chosen || !active) return null;
  return Number(f.chosen.id) === Number(active.buyerId || f.chosen.id) ? f.chosen : null;
}
const NOT_CHOSEN = JSON.stringify({ error: 'no customer is chosen yet — find_customer, then use_customer' });
// The message the senders expect: where to send, and who asked.
const msgOf = (config) => ({ chatId: chatOf(config), from: cfgOf(config).phone || null });

const sendLedger = tool(
  async (_input, config) => {
    const row = chosenRow(config);
    if (!row) return NOT_CHOSEN;
    const bot = cfgOf(config).bot;
    if (!bot) return JSON.stringify({ sent: false, why: 'files cannot be sent from here' });
    const ok = await salesOrder.sendLedgerPdf(bot, msgOf(config), row, t(chatOf(config))).catch(() => false);
    return JSON.stringify(ok ? { sent: true, file: 'ledger PDF of ' + row.name } : { sent: false, why: 'the ledger could not be made — the account may not be linked to Odoo, or Odoo did not answer' });
  },
  { name: 'send_ledger', description: 'Send the chosen customer\'s ledger (account statement, khata, hisab) as a PDF into this chat. Say it was sent only when this returns sent:true.', schema: z.object({}) },
);

const listInvoices = tool(
  async (_input, config) => {
    const row = chosenRow(config);
    if (!row) return NOT_CHOSEN;
    const odoo = require('../../integrations/odoo');
    const full = await salesOrder.withOdooPartner(row).catch(() => row);
    if (!odoo.enabled() || !full.odoo_partner_id) return JSON.stringify({ invoices: [], why: 'this account is not linked to Odoo, so its invoices cannot be read' });
    let list = [];
    try {
      list = await odoo.invoices(full.odoo_partner_id, { limit: 5 });
    } catch (_) {
      return JSON.stringify({ invoices: [], why: 'the invoices could not be read just now — try again in a minute' });
    }
    return JSON.stringify({ invoices: list.map((v) => ({ invoice: v.name, date: v.date || null, total: v.total, paid: Boolean(v.paid), pending: v.pending || 0 })) });
  },
  { name: 'list_invoices', description: 'List the chosen customer\'s latest invoices (newest first), to say which they have or to pick one to send.', schema: z.object({}) },
);

const sendInvoice = tool(
  async ({ invoice }, config) => {
    const row = chosenRow(config);
    if (!row) return NOT_CHOSEN;
    const bot = cfgOf(config).bot;
    const odoo = require('../../integrations/odoo');
    const full = await salesOrder.withOdooPartner(row).catch(() => row);
    if (!bot || !odoo.enabled() || !full.odoo_partner_id) return JSON.stringify({ sent: false, why: 'invoices cannot be read for this account' });
    const list = await odoo.invoices(full.odoo_partner_id, { limit: 20 }).catch(() => []);
    const inv = list.find((v) => String(v.name) === String(invoice));
    if (!inv) return JSON.stringify({ sent: false, why: 'no such invoice for this customer — use list_invoices' });
    const ok = await salesOrder.sendInvoicePdf(bot, msgOf(config), full, inv, t(chatOf(config))).catch(() => false);
    return JSON.stringify(ok ? { sent: true, file: 'invoice ' + inv.name } : { sent: false, why: 'the PDF of ' + inv.name + ' is not on the portal yet' });
  },
  { name: 'send_invoice', description: 'Send one invoice of the chosen customer as a PDF into this chat. Pass the invoice number exactly as list_invoices gave it. Say it was sent only when this returns sent:true.', schema: z.object({ invoice: z.string() }) },
);

const recentOrders = tool(
  async (_input, config) => {
    const row = chosenRow(config);
    if (!row) return NOT_CHOSEN;
    const facts = await require('../../core/customerLookup').orderListFacts(row).catch(() => null);
    return JSON.stringify(facts || { orders: [], why: 'the orders could not be read just now' });
  },
  { name: 'recent_orders', description: 'The chosen customer\'s recent orders on the dealer portal: order number, date, status, invoice, dispatch. For "order kahan hai", order status, and to pick the order for a signed bill.', schema: z.object({}) },
);

const sendSignedBill = tool(
  async ({ orderId }, config) => {
    if (!chosenRow(config)) return NOT_CHOSEN;
    const bot = cfgOf(config).bot;
    if (!bot) return JSON.stringify({ sent: false, why: 'files cannot be sent from here' });
    let said = null;
    const ok = await require('../../core/customerLookup')
      .sendPod(bot, msgOf(config), String(orderId), async (x) => {
        said = String(x || '');
        return true;
      }, t(chatOf(config)))
      .catch(() => false);
    // sendPod answers in words when there is no file; a file sent returns true without words.
    return JSON.stringify(ok === true && !said ? { sent: true, file: 'signed bill of order ' + orderId } : { sent: false, why: said || 'the signed bill could not be fetched' });
  },
  { name: 'send_signed_bill', description: 'Send the SIGNED bill (receiving copy, POD) of one of the chosen customer\'s delivered orders into this chat. Pass the portal order number from recent_orders. Say it was sent only when this returns sent:true.', schema: z.object({ orderId: z.string() }) },
);

// ---------------------------------------------------------------- discount
// Slice 3: a discount for the chosen customer. The desk walked a step form
// (Brand wise ya Part wise? — which — how much — min qty — max — amounts —
// how long — send?) and read each answer with patterns (readMode, SKIP,
// readDuration's "3 mahine"). Here the model gathers what the salesman wants
// in its own conversation and calls this once to check it, once to send it;
// the checks and the approval route are the desk's own.
const requestDiscount = tool(
  async (input, config) => {
    const row = chosenRow(config);
    if (!row) return NOT_CHOSEN;
    const c = cfgOf(config);
    const bot = c.bot;
    const chatId = chatOf(config);
    const tt = t(chatId);
    const portal = require('../../integrations/dealerPortal');
    const discountSetup = require('../../core/discountSetup');
    const accountId = Number(row.id);
    // Rules name the DEALER the portal bills this account as.
    let dealer;
    try {
      dealer = await portal.dealerIdForAccount(accountId, row);
    } catch (_) {
      return JSON.stringify({ error: 'the portal did not answer — try again in a minute' });
    }
    if (!dealer || !dealer.dealerId) return JSON.stringify({ error: 'a discount cannot be set for this customer: ' + ((dealer && dealer.why) || 'their dealer record is not found') + '. The portal team must fix the account first.' });

    // The checks a single rule and every row of a bulk sheet share (core/discountCheck).
    const checked = await require('../../core/discountCheck').checkRule(input, { row, dealer, bot });
    if (!checked.ok) return JSON.stringify(checked.needsChoice ? { needsChoice: checked.needsChoice, options: checked.options, next: 'ask which of these' } : checked.needs ? { needs: checked.needs } : { error: checked.why });
    const { d, change } = checked;

    if (!input.send) {
      return JSON.stringify({
        preview: discountSetup.describe(d, tt),
        sellsAt: d.mrp ? discountSetup.priceAt(d.mrp, d.value) : null,
        mrp: d.mrp || null,
        changesExistingRule: change ? { rule: change.ruleId, from: change.oldValue + '%', to: d.value + '%' } : null,
        next: 'show this to the staff member and ask whether to send it for approval; on their yes call request_discount again with the same fields and send:true',
      });
    }
    if (!bot || !bot.discountToApprover) return JSON.stringify({ sent: false, why: 'the request cannot be sent from here' });
    const by = (require('../../core/staffDirectory').whoIsSync(c.phone) || {}).name || null;
    const req = discountSetup.file({
      type: change ? 'change' : 'new',
      rule: d,
      customer: row.name,
      accountId,
      dealerId: dealer.dealerId,
      odooPartnerId: dealer.odooPartnerId || row.odoo_partner_id || null,
      phone: row.phone || row.mobile || null,
      by,
      chatId,
      ...(change || {}),
    });
    require('../../core/approvalLog').record({ kind: 'discount', id: req.id, event: 'requested', by, customer: row.name, detail: `${change ? 'change ' + change.oldValue + '% → ' : ''}${d.kind} ${d.target} ${d.value}%` });
    const sent = await bot.discountToApprover(req, chatId);
    store.log('staff-tools', `${chatId}: request_discount ${req.id} ${row.name} ${d.target} ${d.value}% -> ${sent.ok ? 'sent to ' + sent.approvers : 'NOT sent: ' + sent.why}`);
    return JSON.stringify(sent.ok ? { sent: true, requestId: req.id, approvers: sent.approvers, note: 'it waits for their OK on WhatsApp, then for the Super Admin on the portal — it is not applied yet' } : { sent: false, why: sent.why });
  },
  {
    name: 'request_discount',
    description:
      'Ask for a discount for the chosen customer — brand-wise (all parts of one brand) or part-wise (one part number). First call with send:false: it checks the brand or part on the portal, works out the % from a sale price, and returns the rule to show. Only after the staff member says yes to that rule, call again with the same fields and send:true — it then goes to the Sales Head for approval, and to the Super Admin on the portal after. Never say a discount is set or applied: it is only requested.',
    schema: z.object({
      kind: z.enum(['brand', 'part']),
      target: z.string().describe('the brand name or the part number, as they gave it'),
      percent: z.number().optional().describe('the discount in %'),
      salePrice: z.number().optional().describe('part-wise only: the price per piece to sell at, instead of a %'),
      minQty: z.number().optional().describe('minimum quantity (1 when not said)'),
      maxQty: z.number().optional(),
      minAmount: z.number().optional(),
      maxAmount: z.number().optional(),
      validDays: z.number().optional().describe('how many days it lasts from approval; leave out for no end date'),
      send: z.boolean().describe('false to check and preview; true only after their yes to the preview'),
    }),
  },
);

// ---------------------------------------------------------------- credit note
// Slice 4: a credit note request for the chosen customer. The desk asked
// bill, reason and amount one by one and guessed the reason from words
// (creditNotes.readReason: "wapas", "tuta", "kam aaya"…). The model chooses
// the reason from the fixed list and calls this; filing and sending to the
// accounts team and the warehouse are the desk's own (submitCreditNote).
const requestCreditNote = tool(
  async ({ reason, note, bill, amount, send }, config) => {
    const row = chosenRow(config);
    if (!row) return NOT_CHOSEN;
    const c = cfgOf(config);
    const creditNotes = require('../../core/creditNotes');
    const r = creditNotes.REASONS.find(([code]) => code === reason);
    if (!r) return JSON.stringify({ error: 'reason must be one of: ' + creditNotes.REASONS.map(([code]) => code).join(', ') });
    if (!amount) return JSON.stringify({ needs: 'the amount, or which parts and how many' });
    const f = {
      customer: { name: row.name, accountId: Number(row.id), phone: row.phone || row.mobile || null, found: true },
      bill: bill || null,
      reason: { code: r[0], label: r[1], note: note || null },
      amount: String(amount).slice(0, 200),
    };
    const tt = t(chatOf(config));
    if (!send) return JSON.stringify({ preview: creditNotes.summary(f, tt), next: 'show this and ask whether to send it; on their yes call again with the same fields and send:true' });
    const bot = c.bot;
    if (!bot || !bot.submitCreditNote) return JSON.stringify({ sent: false, why: 'it cannot be sent from here' });
    let said = '';
    await bot.submitCreditNote({ chatId: chatOf(config), from: c.phone }, f, async (x) => {
      said = String(x || '');
      return true;
    }, tt);
    // The request just filed from this chat, read off the records.
    const mine = creditNotes
      .all()
      .filter((x) => x.agent && x.agent.chatId === chatOf(config))
      .sort((a, b) => (b.at || 0) - (a.at || 0))[0];
    store.log('staff-tools', `${chatOf(config)}: request_credit_note ${row.name} ${r[0]} -> ${mine ? mine.id : '?'}`);
    return JSON.stringify({ sent: Boolean(mine), requestId: mine ? mine.id : null, deskSaid: said, note: 'it is a REQUEST: accounts and the warehouse decide; their answer comes back to this chat' });
  },
  {
    name: 'request_credit_note',
    description:
      'Ask for a credit note for the chosen customer — a return, damaged goods, short supply, a rate difference, a scheme/discount, or other. First call with send:false to show it; only after the staff member says yes, the same call with send:true. It goes to the accounts team and the warehouse; never say a credit note is issued.',
    schema: z.object({
      reason: z.enum(['return', 'damaged', 'short', 'rate', 'scheme', 'other']),
      note: z.string().optional().describe('what happened, in their words'),
      bill: z.string().optional().describe('the bill / invoice number, if they gave one'),
      amount: z.string().optional().describe('the amount, or the parts and quantities'),
      send: z.boolean(),
    }),
  },
);

// ---------------------------------------------------------------- held enquiries
// Slice 5: orders held because the customer owed money ("pending enquiry",
// "recall ORD-…"). The desk read "recall 2" / "recall ORD-1234" and a later
// "haan" with patterns; here the model picks the order from the list and
// says when to punch it.
const pendingEnquiries = tool(
  async (_input, config) => {
    const c = cfgOf(config);
    const held = require('../../core/pendency').heldFor(c.phone);
    return JSON.stringify({
      held: held.map((h, i) => ({ n: i + 1, order: h.id, customer: h.customer, items: h.items, value: h.value || null, owed: h.due || null, heldAt: h.heldAt ? new Date(h.heldAt).toISOString().slice(0, 10) : null })),
      note: held.length ? 'held until the customer pays; recall_enquiry to check and punch one' : 'nothing is held for this staff member',
    });
  },
  { name: 'pending_enquiries', description: 'The orders this staff member took that are held because the customer owes money.', schema: z.object({}) },
);

const recallEnquiry = tool(
  async ({ order: orderId, punch }, config) => {
    const c = cfgOf(config);
    const bot = c.bot;
    const order = store.orders().find((o) => o.id === String(orderId));
    if (!order || order.status !== 'awaitingPayment') return JSON.stringify({ error: `${orderId} is not waiting on a payment — pending_enquiries for the list` });
    const payments = require('../../core/payments');
    const due = await payments.dueOf(order.portalCustomer).catch(() => null);
    if (!due) return JSON.stringify({ error: 'the balance could not be read just now — try again in a minute' });
    if (!payments.settled(due.due)) return JSON.stringify({ held: true, owed: payments.money(due.due), note: 'it stays held until this is paid' });
    if (!punch) {
      // Today's stock and price, re-read, to show before it is punched.
      const fresh = await require('../../core/availability')
        .resolve(order.lines.map((l) => ({ item: l.partNo || l.item, qty: l.qty, ref: l.ref, key: l.key })), order.portalCustomer)
        .catch(() => null);
      if (fresh && fresh.length === order.lines.length) {
        order.lines = fresh.map((r, i) => ({ ...order.lines[i], ...r, qty: order.lines[i].qty }));
        store.save();
      }
      return JSON.stringify({
        balanceClear: true,
        customer: order.portalCustomer && order.portalCustomer.name,
        lines: order.lines.map((l) => ({ partNo: l.partNo || l.item, qty: l.qty, inStock: Number(l.available) || 0, price: l.price != null ? l.price : null })),
        next: 'show these with today\'s stock and ask "punch karun?"; on their yes call again with punch:true',
      });
    }
    if (!bot || !bot.punchRecalled) return JSON.stringify({ error: 'it cannot be punched from here' });
    let said = '';
    await bot.punchRecalled({ chatId: chatOf(config), from: c.phone }, order.id, async (x) => {
      said = String(x || '');
      return true;
    }, t(chatOf(config)));
    const after = store.orders().find((o) => o.id === order.id) || order;
    return JSON.stringify({ placed: after.status === 'confirmed', orderNumber: after.soNumber || null, status: after.status, deskSaid: said });
  },
  {
    name: 'recall_enquiry',
    description:
      'A held order (from pending_enquiries), once the customer has paid. punch:false re-checks the balance and today\'s stock and price, to show. Only after the staff member says to punch it, punch:true places it. Say it is placed only when this returns placed:true with an orderNumber.',
    schema: z.object({ order: z.string().describe('the order id, e.g. ORD-1234'), punch: z.boolean() }),
  },
);

// ---------------------------------------------------------------- new account
// Slice 6: a NEW customer account, opened by the salesman for a customer. The
// form (core/customerCreate) still holds what an account needs and checks it
// (the GST register, the shop photo, the location, a number already taken);
// the model starts it, asks its questions in its own words and hands each
// answer over — the desk used to decide from patterns whether a message was
// "customer bana do", an answer, or something else.
const newAccount = tool(
  async ({ action, answer }, config) => {
    const c = cfgOf(config);
    const bot = c.bot;
    const chatId = chatOf(config);
    if (!chatId || !bot) return JSON.stringify({ error: 'no chat to open an account in' });
    const customerCreate = require('../../core/customerCreate');
    const facts = (en) => en;
    if (action === 'cancel') {
      customerCreate.cancel(chatId);
      return JSON.stringify({ cancelled: true });
    }
    const open = customerCreate.pending(chatId);
    if (action === 'start') {
      if (open) return JSON.stringify({ alreadyInProgress: true, note: 'a form is already open — use answer with what they say' });
      const first = customerCreate.start(chatId, c.phone, facts, { forSomeoneElse: true });
      store.log('staff-tools', `${chatId}: new_account start`);
      return JSON.stringify({ started: true, nextQuestion: first });
    }
    if (action === 'answer') {
      if (!open) return JSON.stringify({ inProgress: false, note: 'no account form is open — start one if they want a new account' });
      const m = { ...(c.message || { chatId, from: c.phone }), chatId, from: c.phone };
      const said = String(answer != null ? answer : m.body || '').trim();
      const step = await customerCreate.answer(chatId, m, said, facts);
      if (!step) {
        const still = customerCreate.waitingFor(chatId);
        if (still) return JSON.stringify({ inProgress: true, accepted: false, stillWaitingFor: still.key, formAsks: still.ask[1], note: 'not an answer to the form, which still waits for this; nothing is sent yet' });
        return JSON.stringify({ inProgress: false });
      }
      const said2 = [];
      const reply = async (x) => {
        if (x) said2.push(String(x));
        return true;
      };
      if (step.done) {
        await bot.finishNewCustomer(m, step.form, reply, facts);
        return JSON.stringify({ done: true, requestId: (step.form && step.form.answers && step.form.answers.requestId) || null, whatHappened: said2 });
      }
      if (step.review) {
        await bot.reviewNewCustomer(m, step, reply, facts);
        return JSON.stringify({ done: 'sent_for_review', whatHappened: said2 });
      }
      return JSON.stringify({ inProgress: Boolean(customerCreate.pending(chatId)), formSays: step.reply || null });
    }
    if (open) {
      const still = customerCreate.waitingFor(chatId);
      return JSON.stringify({ inProgress: true, stillWaitingFor: still && still.key, sentForApproval: false });
    }
    const filed = customerCreate.parkedFor(chatId);
    if (filed) return JSON.stringify({ inProgress: false, withApprover: true, requestId: filed.requestId, name: filed.name });
    return JSON.stringify({ inProgress: false });
  },
  {
    name: 'new_account',
    description:
      'Open a NEW customer account on the portal for a customer of this salesman ("new party", "customer bana do", "naya account"). action "start"; then "answer" with each thing they say, exactly as they wrote it, while the form is open (a photo or location pin they send reaches the form by itself); "cancel" if they drop it; "status" to check. It returns the form\'s next question (nextQuestion / formSays): ask it in your own words, one at a time. It has gone for approval ONLY when it returns done:true with a requestId.',
    schema: z.object({
      action: z.enum(['start', 'answer', 'cancel', 'status']),
      answer: z.string().optional().describe('their answer, exactly as they wrote it'),
    }),
  },
);

// ---------------------------------------------------------------- bulk discount
// Many rules from one Excel file (founder, 9 Oct; core/bulkDiscount). "start"
// opens the discount setup for the chosen customer at the brand/part step and
// sends the template; the file they send back is read when it arrives (a file
// goes to the desk, never to the model) and they are shown which rows are
// ready; "send" after their yes files the batch for approval.
const bulkDiscountTool = tool(
  async ({ action, kind }, config) => {
    const c = cfgOf(config);
    const bot = c.bot;
    const chatId = chatOf(config);
    const discountSetup = require('../../core/discountSetup');
    const capture = [];
    const reply = async (x) => {
      if (x) capture.push(String(x));
      return true;
    };
    const m = { ...(c.message || {}), chatId, from: c.phone };
    if (action === 'cancel') {
      discountSetup.cancel(chatId);
      return JSON.stringify({ cancelled: true });
    }
    if (action === 'send') {
      const st = discountSetup.get(chatId);
      if (!st || st.step !== 'bulkConfirm') return JSON.stringify({ sent: false, why: 'no checked file is waiting — they must send the Excel first' });
      await bot.bulkDiscountSend(m, st, reply, t(chatId));
      return JSON.stringify({ sent: true, deskSaid: capture, note: 'it is REQUESTED: waiting for the approver\'s OK, then the Super Admin on the portal' });
    }
    const row = chosenRow(config);
    if (!row) return NOT_CHOSEN;
    if (!bot || !bot.sendBulkTemplate) return JSON.stringify({ error: 'it cannot be done from here' });
    const dealer = await require('../../integrations/dealerPortal').dealerIdForAccount(Number(row.id), row).catch(() => null);
    if (!dealer || !dealer.dealerId) return JSON.stringify({ error: 'a discount cannot be set for this customer: ' + ((dealer && dealer.why) || 'their dealer record is not found') });
    const st = {
      mode: 'change',
      step: 'target',
      draft: { kind: kind === 'part' ? 'part' : 'brand' },
      count: 0,
      setBy: (require('../../core/staffDirectory').whoIsSync(c.phone) || {}).name || null,
      customer: row.name,
      accountId: Number(row.id),
      dealerId: dealer.dealerId,
      odooPartnerId: dealer.odooPartnerId || null,
      lookedUpRow: row,
    };
    discountSetup.save(chatId, st);
    await bot.sendBulkTemplate(m, st, reply, t(chatId));
    return JSON.stringify({ started: true, templateSent: true, deskSaid: capture, next: 'ask them to fill it (or their own sheet) and send the Excel here; when it arrives they are shown which rows are ready — then, on their yes, bulk_discount send' });
  },
  {
    name: 'bulk_discount',
    description:
      'Many discount rules for the chosen customer from one Excel file — brand-wise or part-wise, each row a % or a sale rate, with optional min/max quantity, min/max amount and days. "start" with the kind sends them the template and waits for their file (it is read when it arrives, and they see which rows are ready). "send" only after their yes to those rows — one batch goes for approval. "cancel" to drop it.',
    schema: z.object({ action: z.enum(['start', 'send', 'cancel']), kind: z.enum(['brand', 'part']).optional() }),
  },
);

const TOOLS = [findCustomer, useCustomer, takeList, showCart, addToOrder, changeQuantity, removeFromOrder, reduceDiscount, cancelOrder, placeOrder, sendLedger, listInvoices, sendInvoice, recentOrders, sendSignedBill, requestDiscount, requestCreditNote, pendingEnquiries, recallEnquiry, require('./web').shopifyImage, newAccount, bulkDiscountTool];

module.exports = { TOOLS, findCustomer, useCustomer, placeOrder, takeList, finishList, _looksLikeNumber: looksLikeNumber, _fullList: fullList, _found: found, _leftOut: leftOut };
