'use strict';
// CUSTOMER BEHAVIOUR — THE PROFILE. Counted from core/behavior/events, and
// from nothing else.
//
// Every trait is one of a fixed list, says how many events it rests on, and
// is shown only past a minimum sample. The words are templates filled with
// numbers: there is no free text and no model writing it, so a label such as
// "cheap", "difficult" or "rude" cannot come out of here — only "asked for a
// better rate in 3 of 20 messages". The bot uses it to shape a reply (short,
// price first, the usual quantity); it is never said to the customer.

const store = require('../../store');

const CACHE_MS = 10 * 60 * 1000;
const cache = new Map(); // key -> { at, profile }
const keyOf = (phone, accountId) => (phone || '-') + '|' + (Number(accountId) > 0 ? Number(accountId) : '-');
const median = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const normNo = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const top = (counts, n = 5) =>
  [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
    .slice(0, n);
const money = (v) => 'Rs.' + Math.round(v).toLocaleString('en-IN');

// Words that must never describe a customer. Checked on every profile built,
// as a last guard behind the templates.
const FORBIDDEN = /\b(cheap|stingy|miser|kanjoos|difficult|rude|lazy|bad|annoying|greedy|fraud|liar|stupid|angry|demanding|problem\s*customer)\b/i;

// events (newest first) + brands (normPartNo -> brand) -> profile
function build(events, { brands = new Map() } = {}) {
  const ev = events || [];
  const of = (type) => ev.filter((e) => e.type === type);
  const traits = [];
  const add = (key, text, evidence) => traits.push({ key, text, evidence });

  // ---- how they write
  const msgs = of('message');
  const typed = msgs.filter((m) => m.data.kind === 'text' && m.data.chars > 0);
  const langs = new Map();
  for (const m of msgs) if (m.data.lang) langs.set(m.data.lang, (langs.get(m.data.lang) || 0) + 1);
  const langN = [...langs.values()].reduce((a, b) => a + b, 0);
  if (langN >= 3) {
    const [lang, c] = top(langs, 1)[0];
    if (c / langN >= 0.6) add('language', `Writes in ${lang === 'hi' ? 'Hindi / Hinglish' : 'English'} (${c} of ${langN} messages)`, langN);
  }
  if (msgs.length >= 4) {
    const kinds = new Map();
    for (const m of msgs) kinds.set(m.data.kind, (kinds.get(m.data.kind) || 0) + 1);
    const [k, c] = top(kinds, 1)[0];
    add('orderingMethod', `Mostly sends ${k === 'voice' ? 'voice notes' : k === 'photo' ? 'photos' : k === 'file' ? 'files' : 'typed messages'} (${c} of ${msgs.length})`, msgs.length);
    for (const [kk, label] of [['photo', 'photos'], ['voice', 'voice notes']]) {
      const n = kinds.get(kk) || 0;
      if (kk !== k && n >= 3 && n / msgs.length >= 0.2) add(kk === 'photo' ? 'sendsPhotos' : 'sendsVoice', `Often sends ${label} (${n} of ${msgs.length})`, msgs.length);
    }
  }
  if (typed.length >= 5) {
    const med = median(typed.map((m) => m.data.chars));
    if (med <= 30) add('shortMessages', `Writes short messages (typically ${Math.round(med)} characters, over ${typed.length} messages)`, typed.length);
    else if (med >= 120) add('longMessages', `Writes long, detailed messages (typically ${Math.round(med)} characters)`, typed.length);
  }
  if (typed.length >= 4) {
    const withNo = typed.filter((m) => m.data.hasPartNo).length;
    if (withNo / typed.length >= 0.5) add('givesPartNumbers', `Usually gives exact part numbers (${withNo} of ${typed.length} messages)`, typed.length);
  }
  const askCount = (k) => typed.filter((m) => m.data.asks && m.data.asks[k]).length;
  if (typed.length >= 4) {
    const price = askCount('price');
    if (price >= 2 && price / typed.length >= 0.25) add('priceFirst', `Asks the price / rate often (${price} of ${typed.length} messages)`, typed.length);
    const stock = askCount('stock');
    if (stock >= 2 && stock / typed.length >= 0.25) add('stockFirst', `Asks about stock / availability often (${stock} of ${typed.length} messages)`, typed.length);
  }
  const disc = askCount('discount');
  if (disc >= 2) add('discountAsks', `Asked about a discount or a better rate in ${disc} messages`, typed.length);
  const human = askCount('human');
  const esc = of('escalation');
  if (human >= 2 || esc.length >= 3) {
    add('personAsks', [human ? `asked for a person / a call ${human} time${human === 1 ? '' : 's'}` : '', esc.length ? `handed to a person ${esc.length} time${esc.length === 1 ? '' : 's'}` : ''].filter(Boolean).join('; ').replace(/^./, (c) => c.toUpperCase()), human + esc.length);
  }

  // ---- what they buy
  const placed = of('order_placed');
  const lines = placed.flatMap((o) => (o.data.lines || []).map((l) => ({ ...l, order: o.data.orderId || o.at })));
  const boughtIn = new Map(); // part -> Set(order)
  const qtyOf = new Map();
  for (const l of lines) {
    const k = normNo(l.partNo);
    if (!k) continue;
    if (!boughtIn.has(k)) boughtIn.set(k, { partNo: l.partNo, orders: new Set() });
    boughtIn.get(k).orders.add(l.order);
    qtyOf.set(k, (qtyOf.get(k) || 0) + (Number(l.qty) || 0));
  }
  if (boughtIn.size) {
    const byOrders = [...boughtIn.values()].sort((a, b) => b.orders.size - a.orders.size || String(a.partNo).localeCompare(String(b.partNo)));
    add('topBought', 'Most bought: ' + byOrders.slice(0, 5).map((x) => `${x.partNo} (${x.orders.size} order${x.orders.size === 1 ? '' : 's'}, ${qtyOf.get(normNo(x.partNo))} pcs)`).join(', '), lines.length);
    const repeat = byOrders.filter((x) => x.orders.size >= 2);
    if (repeat.length) add('repeatPurchases', 'Buys again and again: ' + repeat.slice(0, 5).map((x) => `${x.partNo} (${x.orders.size} orders)`).join(', '), repeat.length);
  }
  const asked = of('part_enquiry').filter((e) => e.data.partNo);
  if (asked.length >= 3) {
    const c = new Map();
    for (const e of asked) c.set(String(e.data.partNo).toUpperCase(), (c.get(String(e.data.partNo).toUpperCase()) || 0) + 1);
    const repeated = top(c, 5).filter(([, n]) => n >= 2);
    if (repeated.length) add('topAsked', 'Asks for these most: ' + repeated.map(([p, n]) => `${p} (${n}×)`).join(', '), asked.length);
  }
  // Brands: of the parts they bought (or asked for, when nothing was bought).
  if (brands.size) {
    const pool = lines.length ? lines.map((l) => ({ partNo: l.partNo, w: Number(l.qty) || 1 })) : asked.map((e) => ({ partNo: e.data.partNo, w: 1 }));
    const c = new Map();
    let known = 0;
    for (const x of pool) {
      const b = brands.get(normNo(x.partNo));
      if (!b) continue;
      known++;
      c.set(b, (c.get(b) || 0) + 1);
    }
    if (known >= 3) add('brands', `${lines.length ? 'Brands bought' : 'Brands asked for'}: ` + top(c, 4).map(([b, n]) => `${b} (${n})`).join(', '), known);
  }
  if (lines.length >= 3) {
    const q = median(lines.map((l) => Number(l.qty)).filter((x) => x > 0));
    if (q) add('typicalQty', `Typical quantity per part: ${q % 1 ? q.toFixed(1) : q}`, lines.length);
  }
  if (placed.length >= 2) {
    const v = median(placed.map((o) => Number(o.data.value)).filter((x) => x > 0));
    if (v) add('typicalOrderValue', `Typical order: ${money(v)} (${placed.length} orders)`, placed.length);
  }
  if (placed.length >= 3) {
    const days = placed
      .map((o) => Date.parse(o.at))
      .sort((a, b) => a - b)
      .map((t, i, a) => (i ? (t - a[i - 1]) / 86400000 : null))
      .filter((d) => d != null);
    const d = median(days);
    if (d != null) add('orderFrequency', `Orders about every ${d < 1 ? 'day' : Math.round(d) + ' day' + (Math.round(d) === 1 ? '' : 's')} (${placed.length} orders)`, placed.length);
  }
  if (placed.length) {
    const last = placed[0];
    add('lastOrder', `Last order ${new Date(last.at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}${last.data.so ? ' (' + last.data.so + ')' : ''}`, 1);
    const viaAgent = placed.filter((o) => o.data.via === 'agent');
    if (placed.length >= 2 && viaAgent.length / placed.length >= 0.6) {
      const who = new Map();
      for (const o of viaAgent) if (o.data.by) who.set(o.data.by, (who.get(o.data.by) || 0) + 1);
      const name = top(who, 1)[0];
      add('ordersViaAgent', `Orders mostly through an agent${name ? ' (' + name[0] + ')' : ''}: ${viaAgent.length} of ${placed.length}`, placed.length);
    }
    const discs = lines.map((l) => Number(l.disc)).filter((x) => x > 0);
    if (discs.length >= 3) add('discountOnOrders', `Average discount on what they bought: ${Math.round(median(discs))}%`, discs.length);
  }

  // ---- alternatives and offers
  const took = of('alternative_accepted').length;
  const refused = of('alternative_rejected').length;
  if (took + refused >= 2) add('alternatives', `Shown options for a part: took one ${took} time${took === 1 ? '' : 's'}, asked for a person instead ${refused} time${refused === 1 ? '' : 's'}`, took + refused);
  const etaYes = of('eta_offer_accepted').length;
  const etaNo = of('eta_offer_declined').length;
  if (etaYes + etaNo >= 2) add('etaOffers', `Advance order with an ETA: booked ${etaYes}, declined ${etaNo}`, etaYes + etaNo);
  const cancelled = of('order_cancelled').length;
  if (cancelled >= 2) add('cancelledCarts', `Cleared the cart without ordering ${cancelled} times`, cancelled);

  // ---- cars
  const cars = new Map();
  for (const e of of('vehicle')) {
    const name = [e.data.maker, e.data.model].filter(Boolean).join(' ').trim();
    if (name) cars.set(name, (cars.get(name) || 0) + 1);
  }
  if (cars.size) add('vehicles', 'Cars they asked about: ' + top(cars, 4).map(([c, n]) => `${c}${n > 1 ? ' (' + n + ')' : ''}`).join(', '), [...cars.values()].reduce((a, b) => a + b, 0));

  const safe = traits.filter((t) => !FORBIDDEN.test(t.text));
  return {
    events: ev.length,
    since: ev.length ? ev[ev.length - 1].at : null,
    counts: { messages: msgs.length, orders: placed.length, enquiries: of('part_enquiry').length, escalations: esc.length },
    traits: safe,
  };
}

// How the bot should use it — derived from the traits, never stored.
function guidance(p) {
  const has = (k) => p.traits.some((t) => t.key === k);
  const g = [];
  if (has('shortMessages')) g.push('keep the reply short and direct');
  if (has('priceFirst')) g.push('put the price first');
  if (has('stockFirst')) g.push('say stock / availability up front');
  if (has('givesPartNumbers')) g.push('they know their part numbers — do not ask which car for a part number');
  if (has('typicalQty') && has('repeatPurchases')) g.push('for a repeat part with no quantity given, you may suggest their usual quantity, but ask');
  return g;
}

// The note for the agent's prompt (empty when there is too little to say).
function note(p) {
  if (!p || !p.traits.length) return '';
  const g = guidance(p);
  return (
    `OBSERVED HABITS of this customer (counted from ${p.events} past messages, enquiries and orders — background only: use it to shape your reply, never mention it to them, and the live cart, stock and prices always win):\n` +
    p.traits.map((t) => '- ' + t.text).join('\n') +
    (g.length ? '\nSo: ' + g.join('; ') + '.' : '')
  );
}

// Brand per part, from our parts index (bot_parts). Best effort.
async function brandsFor(events) {
  const nos = [...new Set(events.filter((e) => e.type === 'order_placed' || e.type === 'part_enquiry').flatMap((e) => (e.type === 'order_placed' ? (e.data.lines || []).map((l) => l.partNo) : [e.data.partNo])).map(normNo).filter(Boolean))].slice(0, 500);
  if (!nos.length) return new Map();
  const res = await require('../kb/db').query('SELECT norm_part_no, brand FROM bot_parts WHERE norm_part_no = ANY($1) AND brand IS NOT NULL', [nos], null);
  return new Map(((res && res.rows) || []).map((r) => [r.norm_part_no, r.brand]));
}

// The profile for a customer, built on demand and kept for ten minutes.
async function forCustomer({ phone, accountId } = {}, { fresh = false } = {}) {
  const events = require('./events');
  const p = events.norm(phone);
  const k = keyOf(p, accountId);
  const hit = cache.get(k);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.profile;
  const list = await events.list({ phone: p, accountId });
  const profile = build(list, { brands: await brandsFor(list).catch(() => new Map()) });
  cache.set(k, { at: Date.now(), profile });
  return profile;
}
// Warmed before the agent answers, read back synchronously inside it.
async function warm(subject, ms = 1500) {
  let timer;
  try {
    return await Promise.race([forCustomer(subject), new Promise((ok) => (timer = setTimeout(() => ok(null), ms)))]);
  } catch (e) {
    store.log('behavior', 'profile not built: ' + String((e && e.message) || e).slice(0, 80));
    return null;
  } finally {
    clearTimeout(timer);
  }
}
function cached({ phone, accountId } = {}) {
  const p = require('./events').norm(phone);
  const hit = cache.get(keyOf(p, accountId)) || (p ? [...cache.entries()].find(([k]) => k.startsWith(p + '|')) : null)?.[1];
  return hit ? hit.profile : null;
}
function invalidate(phone, accountId) {
  for (const k of [...cache.keys()]) {
    const [p, a] = k.split('|');
    if ((phone && p === phone) || (accountId && a === String(Number(accountId)))) cache.delete(k);
  }
}

module.exports = { build, note, guidance, forCustomer, warm, cached, invalidate, FORBIDDEN, _cache: cache };
