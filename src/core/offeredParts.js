'use strict';
// THE PARTS THEY SEARCHED ONE BY ONE, BROUGHT TOGETHER TO ORDER (founder, 3 Nov, Khalsa Motors:
// "in last bot compile all the available parts to punch order"; live: 11710M67L10, then
// 55810M78L00, then 55810M75J..., and each answer asked only about its own part). What was
// offered with a quantity is kept per chat until it is ordered, declined or they start again.
const store = require('../store');
const slot = require('./chatState').slot('offeredParts');

const keyOf = (p) => String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const lineKey = (l) => keyOf(l && (l.partNo || l.item));

function note(chatId, lines) {
  const row = slot.get(chatId) || { at: 0, lines: [] };
  for (const l of lines || []) {
    const k = lineKey(l);
    if (!k) continue;
    row.lines = row.lines.filter((x) => lineKey(x) !== k);
    const { raw, ...kept } = l;
    row.lines.push(kept);
  }
  row.lines = row.lines.slice(-30);
  row.at = Date.now();
  slot.set(chatId, row);
  store.save();
}

// None named: all of them.
function forget(chatId, partNumbers) {
  const row = slot.get(chatId);
  if (!row) return;
  if (!partNumbers || !partNumbers.length) {
    slot.delete(chatId);
  } else {
    const out = new Set(partNumbers.map(keyOf));
    row.lines = row.lines.filter((x) => !out.has(lineKey(x)));
    if (row.lines.length) slot.set(chatId, row);
    else slot.delete(chatId);
  }
  store.save();
}

// What they were offered before, other than these: first the cart's, then the rest.
function earlier(chatId, shown, cartLines = []) {
  const now = new Set((shown || []).map(lineKey));
  const out = new Map();
  for (const l of cartLines || []) if (lineKey(l) && !now.has(lineKey(l))) out.set(lineKey(l), { ...l, inCart: true });
  const row = slot.get(chatId);
  for (const l of (row && row.lines) || []) if (!now.has(lineKey(l)) && !out.has(lineKey(l))) out.set(lineKey(l), l);
  return [...out.values()];
}

const inStock = (l) => l.source !== 'unavailable' && Number(l.available) > 0;

// The parts of this answer that are in stock, into the cart, through add_to_order's own
// checks. In the cart already at this quantity: left as it is. A quantity that can be read
// two ways, or another count of a part in the cart: not added, and returned to be asked.
async function addInStock({ chatId, shown, config }) {
  const out = { doubts: [], added: new Set() };
  const orders = require('./orders');
  const cart = (orders.findDraft(chatId) || {}).lines || [];
  const items = shown
    .filter(inStock)
    .filter((l) => {
      const have = cart.find((x) => lineKey(x) === lineKey(l));
      return !have || Number(have.qty) !== Number(l.qty);
    })
    .map((l) => ({ partNumber: l.partNo || l.item, qty: Math.max(1, Number(l.qty) || 1) }));
  if (!items.length) return out;
  const { addToOrder } = require('../agent/tools/orders');
  // No toolCall: with one, LangChain hands back a ToolMessage, not the tool's words (4 Nov, live: "parts
  // not put in the cart by themselves: [object ToolMessage]").
  const { toolCall, ...rest } = config || {};
  const auto = { ...rest, configurable: { ...((config && config.configurable) || {}), autoCart: true } };
  const add = async (list) => {
    const out = await addToOrder.invoke({ items: list }, auto);
    return JSON.parse(typeof out === 'string' ? out : out && out.content);
  };
  try {
    let r = await add(items);
    if (r.needsAnswer) {
      out.doubts = r.doubts || [];
      const held = new Set(out.doubts.map((d) => d.partNumber));
      const rest = items.filter((i) => !held.has(i.partNumber));
      r = rest.length ? await add(rest) : {};
    }
    if (r.addedToCart) for (const a of r.added || []) out.added.add(keyOf(a.partNumber));
  } catch (e) {
    store.log('agent', `${chatId}: parts not put in the cart by themselves: ${String((e && e.message) || e).slice(0, 80)}`);
  }
  return out;
}

// One message: what is there to order, what would follow as an advance order, and the question.
// withLater false: no advance orders here, so only what is there.
// Card rows with blank lines, in the order given — the caller puts the newest first (founder, 19 Nov). A part with only
// some in stock: what there is above, the rest below as an advance, each with its own count.
function text(lines, t, { withLater = true } = {}) {
  const { heldRows } = require('./partCard');
  const qtyOf = (l) => Math.max(1, Number(l.qty) || 1);
  const have = (l) => Math.floor(Number(l.available) || 0);
  // The part(s) just asked for, first of all, as they are — in stock or not (founder, 19 Nov).
  const fresh = lines.filter((l) => l._new);
  const rest = lines.filter((l) => !l._new);
  const readyL = rest.filter((l) => inStock(l) && have(l) > 0);
  // The part of a line that waits for an advance order shows as not in stock, with its own count.
  const laterL = !withLater ? [] : rest.filter((l) => !inStock(l) || have(l) < qtyOf(l)).map((l) => ({ ...l, available: 0, source: 'unavailable', _rest: inStock(l) ? qtyOf(l) - have(l) : qtyOf(l) }));
  const top = heldRows(fresh, t, (l) => (inStock(l) ? Math.min(qtyOf(l), have(l)) || qtyOf(l) : qtyOf(l)));
  const ready = heldRows(readyL, t, (l) => Math.min(qtyOf(l), have(l)), { start: fresh.length });
  const later = heldRows(laterL, t, (l) => l._rest, { start: fresh.length + readyL.length });
  return [
    ...(top ? [t('🆕 *Just added:*', '🆕 *Abhi add kiya:*'), top] : []),
    t('🛒 *These items are held in your order:*', '🛒 *Aapke order mein ye item rok rakha hai:*'),
    ...(ready ? [ready] : []),
    ...(later ? [t('⏳ *Not in stock (advance order):*', '⏳ *Stock mein nahi (advance order):*'), later] : []),
    later.length
      ? t('Shall I punch the order for what is in stock? The rest can go as an advance order right after it. (yes / no)', 'Jo stock mein hai uska order punch kar dun? Baaki parts ka advance order uske turant baad ho jayega. (haan / nahi)')
      : t('Shall I punch the order? (yes / no)', 'Order punch kar dun? (haan / nahi)'),
  ].join('\n\n');
}

module.exports = { note, forget, earlier, inStock, addInStock, lineKey, text };
