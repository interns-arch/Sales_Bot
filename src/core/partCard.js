'use strict';
// EVERY PART, IN FULL, EVERY TIME (founder, 14 Oct: "when you get part
// number from any customer or agent you will send the full details like with
// part number then part name then mrp if discount is set on that part number
// if applicable according to the customer then discount and it is for
// everytime this is mandatory"). One format, built here and pasted as it is,
// so no reply can drop the name or the discount:
//
//   up to 5 parts — a block each:      6 or more — a line each:
//   • 45201M55R00                       1. 45201M55R00 · Tie Rod End | Swift ·
//     Name: Tie Rod End | Swift            MRP ₹1,460 · 15% → ₹1,241 · Qty 1 ·
//     MRP: ₹1,460                          ✅ In stock (1).
//     Discount: 15% → Rate: ₹1,241/pc
//     Stock: ✅ In stock (1).
//
// No customer chosen yet: the portal priced it for nobody, so only the MRP
// is shown and the discount waits for the customer.

const BLOCKS_UP_TO = 5;

const rupees = (n) => '₹' + Math.round(Number(n)).toLocaleString('en-IN');
const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// The catalogue's name, without the trailing "| #PARTNO"; null when the
// portal gave none or only repeated the number.
function nameOf(line) {
  const raw = String(line.partName || line.name || line.description || '')
    .replace(/\s*\|\s*#\S+\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw || norm(raw) === norm(line.partNo || line.item)) return null;
  return raw.slice(0, 90);
}

function stockSay(line, t) {
  // A CUSTOMER'S ANSWER, AGAINST WHAT THEY NEED (founder, 2 Nov: "bot give full
  // info with quantity customer needed and is dealer portal has that much").
  // Their number, never how many we hold. No number said: only whether it is there.
  if (t && line.qtyKnown !== undefined) {
    const need = Math.max(1, Math.floor(Number(line.qty) || 1));
    const s = require('../agent/tools/partFacts').stockOf(line, need);
    // Founder, 5 Nov: no number said, how many there are; more asked than there are, only what there is.
    if (s.status === 'in_stock' && !line.qtyKnown && Number(line.stockTotal) > 0) return t(`✅ ${line.stockTotal} pcs available`, `✅ ${line.stockTotal} pcs available hain`);
    if (s.status === 'in_stock') return line.qtyKnown ? t(`✅ ${need} pcs available`, `✅ ${need} pcs available hain`) : t('✅ In stock', '✅ Stock mein hai');
    // Less than they need reads as less (founder, 7 Nov: a list easy to read): "🟡 5 mein se 3".
    if (s.status === 'partially_available') return t(`🟡 ${s.canSupplyNow} of ${need} pcs available`, `🟡 ${need} mein se ${s.canSupplyNow} pcs available hain`);
  }
  // No quantity said (agents): the whole count at the home branch.
  if (line.qtyMissing && line.stockTotal != null) {
    const eta = require('../agent/tools/partFacts').etaFor(line, 1);
    return line.stockTotal > 0 ? `✅ ${line.stockTotal} available` : `❌ Not available — comes in about ${eta} days.`;
  }
  const qty = Math.max(1, Math.floor(Number(line.qty) || 1));
  return require('../agent/tools/partFacts').stockOf(line, qty).say;
}

// WHERE ELSE IT IS, FOR OUR AGENTS ONLY (founder, 14 Oct: "only for agents
// ... if the part is not available on home branch then it will show that the
// part is available at different branch"). Only when the home branch is
// short; the order still takes home stock only.
// A VENDOR'S NAME IS NEVER SHOWN, ITS STOCK IS (founder, 20 Oct: "bot show in
// code word like CT_ + first letter of each word of the vendor"): "Mohan Spares
// Parts Pvt. Ltd." -> CT_MSP. Our own warehouses keep their names.
const OWN_WAREHOUSE = /bijwasan|ma+nsarovar|mansrovar/i;
const SKIP_WORDS = new Set(['PVT', 'PRIVATE', 'LTD', 'LIMITED', 'LLP', 'M', 'S', 'MS', 'AND', 'THE', 'CO', 'COMPANY', 'INC']);
function vendorCode(name) {
  const words = String(name || '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !SKIP_WORDS.has(w));
  return 'CT_' + (words.map((w) => w[0]).join('') || 'V');
}
// A name already made a code is left as it is (founder, 6 Nov; live, Ronak: the tools made "CT_CM" and the card
// made it again, "CT_CC").
const placeName = (name) => (OWN_WAREHOUSE.test(String(name || '')) || /^CT_[A-Z0-9]+$/.test(String(name || '').trim()) ? name : vendorCode(name));

function elsewhere(line, t) {
  const qty = Math.max(1, Math.floor(Number(line.qty) || 1));
  // Only when the home branch is short: no quantity asked → only when it has
  // none (founder, 24 Oct, Shubham Maurya: 64 at home and still "Dusri branch").
  const home = Number(line.available) || 0;
  if (line.qtyMissing ? home > 0 : home >= qty) return null;
  const at = (line.otherBranches || []).filter((b) => b && b.qty > 0);
  if (!at.length) return null;
  return at.map((b) => `${placeName(b.name)} ${b.qty}${b.tatDays != null ? ' (' + t(b.tatDays + ' day' + (b.tatDays === 1 ? '' : 's'), b.tatDays + ' din') + ')' : ''}`).join(', ');
}

// NONE AT HOME, SOME ELSEWHERE: one line that says so (founder, 6 Nov; live, Ronak, 33400M68P21: "❌ Not available"
// above "Dusri branch mein: 5" read as none anywhere). The rest still has its wait.
function stockLine(line, t, o) {
  const other = o.staff ? elsewhere(line, t) : null;
  const home = Number(line.available) || 0;
  if (!other || home > 0) return { stock: stockSay(line, t), other };
  const need = Math.max(1, Math.floor(Number(line.qty) || 1));
  const there = (line.otherBranches || []).reduce((n, b) => n + (b && b.qty > 0 ? Number(b.qty) : 0), 0);
  // The part the other branches do not hold comes as a part on order.
  const eta = require('../agent/tools/partFacts').etaFor({}, 1);
  const rest = !line.qtyMissing && there < need ? t(` · the other ${need - there} in about ${eta} days`, ` · baaki ${need - there} lagbhag ${eta} din mein`) : '';
  return { stock: t(`❌ Not at the home branch · 📍 Other branch: ${other}${rest}`, `❌ Apni branch mein nahi · 📍 Dusri branch mein: ${other}${rest}`), other: null };
}

// What one part costs THIS customer, in parts: { mrp, pct, rate, priced }.
function money(line) {
  const mrp = Number(line.mrp) > 0 ? Number(line.mrp) : null;
  const priced = Boolean(line.pricedForCustomer) && Number(line.rate) > 0;
  const rate = priced ? Number(line.rate) : null;
  let pct = priced ? Number(line.discountPercent) : null;
  if (priced && !(pct > 0) && mrp && rate < mrp) pct = Math.round((1 - rate / mrp) * 10000) / 100;
  return { mrp, pct: pct > 0 ? pct : 0, rate, priced };
}

function discountText(m, t, { short = false, unpriced = null, missed = false } = {}) {
  // The customer IS chosen but the portal's price check did not answer (founder, 30 Nov): said so, not "on choosing".
  if (!m.priced && missed) return t('rate not received from the system yet — checking again', 'rate abhi system se nahi mila — dobara check kar raha hoon');
  if (!m.priced) return unpriced || (short ? t('discount on choosing the customer', 'discount customer select karne par') : t('on choosing the customer', 'customer select karne par'));
  const rate = m.rate || m.mrp;
  if (m.pct > 0) return short ? `${m.pct}% → ${rupees(rate)}` : `${m.pct}% → Rate: ${rupees(rate)}`;
  return short ? t(`no discount → ${rupees(rate)}`, `no discount → ${rupees(rate)}`) : t(`none → Rate: ${rupees(rate)}`, `none → Rate: ${rupees(rate)}`);
}

function block(line, t, o = {}) {
  const qty = Math.max(1, Math.floor(Number(line.qty) || 1));
  const m = money(line);
  const pc = qty > 1 ? '/pc' : '';
  const where = stockLine(line, t, o);
  const rows = [`${o.n ? o.n + '.' : '•'} *${line.partNo || line.item}*`, `  Name: ${nameOf(line) || '—'}`, ...(line.brand ? [`  Brand: ${line.brand}`] : []), `  MRP: ${m.mrp ? rupees(m.mrp) + pc : line.priceMissed ? t('not received yet', 'abhi nahi mila') : '—'}`, `  Discount: ${discountText(m, t, { ...o, missed: Boolean(line.priceMissed) })}${m.priced ? pc : ''}`, `  Stock: ${where.stock}`];
  // More asked than there is: only what there is, and its total (founder, 5 Nov).
  const have = Math.floor(Number(line.available) || 0);
  const short = Boolean(line.qtyKnown) && have > 0 && have < qty;
  const billed = short ? have : qty;
  if (line.qtyKnown && !short) rows.splice(rows.length - 1, 0, `  ${t('You need', 'Aapko chahiye')}: ${qty} pcs`);
  const other = where.other;
  if (other) rows.push(`  📍 ${t('Other branch', 'Dusri branch mein')}: ${other}`);
  const each = m.priced ? m.rate : m.mrp;
  if (billed > 1 && each && !line.qtyMissing) rows.push(`  Qty ${billed} = ${rupees(each * billed)}`);
  // HOW MANY IN ONE BOX, when we know it (core/packs; founder, 7 Nov). None known: nothing said.
  const box = require('./packs').boxLine(line, t, each);
  if (box) rows.push(`  ${box}`);
  return rows.join('\n');
}

// The name in short, its pieces apart: "Clutch Cable| | Maruti Swift 2nd Gen | Petrol" -> "Clutch Cable · Maruti
// Swift 2nd Gen · Petrol".
function shortName(line) {
  const n = nameOf(line);
  if (!n) return null;
  const s = n.split('|').map((x) => x.trim()).filter((x) => x && !x.startsWith('#')).join(' · ');
  return s.length > 80 ? s.slice(0, 78).replace(/\s+\S*$/, '').replace(/[\s·/]+$/, '') + '…' : s;
}

// A LONG LIST, EASY TO READ (founder, 7 Nov: "i want to make long list result come very clean card which is very to
// easy to read about part detail"; it was one run-on line a part). A small card a part, a blank line between:
//   *1. 22400M83K02* × 3
//      Clutch Plate · Ritz / Swift / Swift Dzire · MARUTI
//      MRP ₹1,190 · 12% → ₹1,047/pc · Total ₹3,141
//      ✅ 3 pcs available hain
function row(line, i, t, o = {}) {
  const qty = Math.max(1, Math.floor(Number(line.qty) || 1));
  const qtyUnknown = Boolean(line.qtyMissing || line.qtyKnown === false);
  const m = money(line);
  const name = [shortName(line), line.brand && !new RegExp(`\\b${String(line.brand).replace(/[^A-Za-z0-9 ]/g, '')}\\b`, 'i').test(shortName(line) || '') ? line.brand : null].filter(Boolean).join(' · ');
  const each = m.priced ? m.rate : m.mrp;
  const pc = !qtyUnknown && qty > 1 ? '/pc' : '';
  const disc = !m.priced && o.unpriced === '—' ? null : discountText(m, t, { ...o, short: true, missed: Boolean(line.priceMissed) }) + (m.priced ? pc : '');
  const price = [`MRP ${m.mrp ? rupees(m.mrp) + pc : line.priceMissed ? t('not received yet', 'abhi nahi mila') : '—'}`, ...(disc ? [disc] : []), ...(!qtyUnknown && qty > 1 && each ? [`Total ${rupees(each * qty)}`] : [])].join(' · ');
  const where = stockLine(line, t, o);
  const rows = [`${line._new ? '🆕 ' : ''}*${i}. ${line.partNo || line.item}*${qtyUnknown ? '' : ' × ' + qty}`, ...(name ? [`   ${name}`] : []), `   ${price}`, `   ${where.stock}`];
  if (where.other) rows.push(`   📍 ${t('Other branch', 'Dusri branch')}: ${where.other}`);
  const pcs = require('./packs').pcsOf(line.partNo || line.item);
  if (pcs) rows.push(`   📦 1 box = ${pcs} pcs`);
  return rows.join('\n');
}

// -> the text to send, as it is. `unpriced`: the discount words when the
// portal priced it for nobody (default: wait for the customer to be chosen).
function render(lines, t, o = {}) {
  const list = (lines || []).filter(Boolean);
  if (!list.length) return '';
  if (list.length <= BLOCKS_UP_TO) return list.map((l, i) => block(l, t, o.numbered ? { ...o, n: i + 1 } : o)).join('\n\n');
  return list.map((l, i) => row(l, i + 1, t, o)).join('\n\n');
}

// SEVERAL PARTS, MADE EASY TO READ (founder, 4 Nov: "first he show part availavle then partial
// available and then not in stock"). Against the quantity they need. One kind only: no headings.
function sections(lines, t, o = {}) {
  const list = (lines || []).filter(Boolean);
  const need = (l) => Math.max(1, Math.floor(Number(l.qty) || 1));
  const have = (l) => (l.source === 'unavailable' ? 0 : Math.floor(Number(l.available) || 0));
  const groups = [
    [t('✅ *In stock*', '✅ *Stock mein hai*'), list.filter((l) => have(l) >= need(l))],
    [t('🟡 *Part available*', '🟡 *Thoda stock hai*'), list.filter((l) => have(l) > 0 && have(l) < need(l))],
    [t('❌ *Not in stock*', '❌ *Stock mein nahi*'), list.filter((l) => have(l) <= 0)],
  ].filter(([, g]) => g.length);
  if (list.length < 2 || groups.length < 2) return render([...groups.flatMap(([, g]) => g)], t, o);
  const asRows = list.length > BLOCKS_UP_TO;
  let n = 0;
  return groups
    .map(([head, g]) => [head, asRows ? g.map((l) => row(l, ++n, t, o)).join('\n\n') : g.map((l) => block(l, t, o.numbered ? { ...o, n: ++n } : o)).join('\n\n')].join('\n\n'))
    .join('\n\n');
}

// ONE SHORT LINE for a part not in stock: number, how many, name, price.
function shortLine(line, t, qty) {
  const m = money(line);
  const each = m.priced ? m.rate : m.mrp;
  const name = nameOf(line);
  return [`• *${line.partNo || line.item}*${qty > 1 ? ' × ' + qty : ''}`, name, each ? rupees(each) + (qty > 1 ? '/pc' : '') : null].filter(Boolean).join(' — ');
}

// THE HELD LIST, WELL FORMATTED (founder, 19 Nov, M/S Car Place: "always in well formated and new part which added
// always show on top"; live: 23 parts as run-on one-liners, names cut mid-word, the part just asked for at the bottom).
// Each part a card row — number, name, MRP / rate, stock — with a blank line between; numbered from `start`.
// `qtyOf(line)`: how many this list is about. A line with `_new` is marked 🆕.
function heldRows(lines, t, qtyOf = (l) => Math.max(1, Number(l.qty) || 1), o = {}) {
  let n = o.start || 0;
  return (lines || []).filter(Boolean).map((l) => row({ ...l, qty: qtyOf(l) }, ++n, t, { unpriced: '—', ...o })).join('\n\n');
}

// ---------------------------------------------------------------- THE TWO CARDS OF A LIST
// (founder, 30 Nov: "bot first punch available part (complete part available + partial available) and other remaining
// (remaining part which is in partial + other branch part + not available) is advance order msg card"; "MRP · % off ·
// Final rate × qty = total rate, also in every line of partial and total available"; "no part name" for these.)
const paise = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const need = (l) => Math.max(1, Math.floor(Number(l.qty) || 1));
const haveOf = (l) => (l.source === 'unavailable' ? 0 : Math.max(0, Math.floor(Number(l.available) || 0)));
const pc = (n) => (Number(n) === Math.round(Number(n)) ? String(Math.round(Number(n))) : String(Math.round(Number(n) * 100) / 100));

// One line of Card 1: what goes in now, its price and its total. -> { text, total }
// THE NAME ONLY WHEN THEY DID NOT GIVE THE FULL NUMBER (founder, 30 Nov: "this is all available and partial available
// card when customer or agent give complete part number. if they give incomplete part number then show part name
// also"): `typed` = what they wrote; a part whose full number is not in it shows its name.
function typedSet(typed) {
  if (!typed) return null;
  const s = new Set();
  for (const x of typed) {
    s.add(norm(x));
    for (const w of String(x || '').split(/[\s,;:×xX*]+/)) if (w) s.add(norm(w));
  }
  return s;
}
// A full number they wrote — even one a digit off that they then chose a close part for (22400M76KC1 -> 22400M76M01) —
// is no name; only a name ("parking brake cable") or an incomplete number ("5w30", "58730") shows it (founder, 30 Nov:
// "part name only show when agent or customer ask by name and incomplete part no. like 5w30").
function fullNumberAsked(line, typed) {
  const p = norm(line.partNo || line.item);
  if (!p || typed.has(p)) return true;
  for (const w of typed) if (w.length >= p.length - 1 && w.length >= 8 && w.slice(0, 5) === p.slice(0, 5) && /\d/.test(w) && /[A-Z]/.test(w)) return true;
  return false;
}
const showName = (line, typed) => Boolean(typed) && !fullNumberAsked(line, typed) && Boolean(nameOf(line));

function punchRow(line, i, t, typed = null) {
  const want = need(line);
  const have = Math.min(want, haveOf(line));
  const m = money(line);
  const each = m.priced ? m.rate : m.mrp;
  const total = each ? Math.round(each * have * 100) / 100 : 0;
  const head = `${i}. *${line.partNo || line.item}* × ${have}${have < want ? t(` 🟡 _(${want} asked, ${have} available — the other ${want - have} in the advance order)_`, ` 🟡 _(${want} mein se ${have} — baaki ${want - have} advance order mein)_`) : ''}`;
  const price = each
    ? `   MRP ${m.mrp ? paise(m.mrp) : '—'}${m.priced ? ' · ' + (m.pct > 0 ? `${pc(m.pct)}% off` : t('no discount', 'no discount')) : ''} · ${t('Final rate', 'Final rate')} ${paise(each)}/pc × ${have} = *${paise(total)}*`
    : `   ${t('Rate not received from the system yet', 'Rate abhi system se nahi mila')}`;
  const name = showName(line, typed) ? `   ${nameOf(line)}\n` : '';
  return { text: `${head}\n${name}${price}`, total, full: have >= want };
}

// The ETA of what the home branch does not have: the other branch's own days, else the usual wait.
function etaOf(line, short) {
  return require('../agent/tools/partFacts').etaFor(line, short);
}

// -> [card1, card2]: what is punched now (the home branch has it, all or some), and the advance order for the rest —
// the rest of a partial, a part at another branch (with that branch's days), a part nowhere (the usual wait). `extra`:
// part names / numbers settled as not available elsewhere (not in the cart).
function punchCards(lines, t, { customer = null, extra = [], title = null, typed = null } = {}) {
  const list = (lines || []).filter(Boolean);
  const said = typedSet(typed);
  // Fully available first, then partial (founder's sample, 30 Nov).
  const now = [...list.filter((l) => haveOf(l) >= need(l)), ...list.filter((l) => haveOf(l) > 0 && haveOf(l) < need(l))];
  let n = 0;
  const rows = now.map((l) => punchRow(l, ++n, t, said));
  const fullTotal = rows.filter((r) => r.full).reduce((s, r) => s + r.total, 0);
  const partTotal = rows.filter((r) => !r.full).reduce((s, r) => s + r.total, 0);
  const who = customer && customer.name ? ' — ' + customer.name : '';
  let card1;
  if (rows.length) {
    card1 = [
      `✅ *${title || t('Order punch', 'Order punch')}*${who}`,
      t('_What is in stock now goes in the order:_', '_Jo abhi stock mein hai, wo order mein:_'),
      '',
      rows.map((r) => r.text).join('\n\n'),
      '',
      '━━━━━━━━━━━━',
      ...(rows.some((r) => r.full) ? [t(`Fully available (${rows.filter((r) => r.full).length} part${rows.filter((r) => r.full).length === 1 ? '' : 's'}): ${paise(fullTotal)}`, `Poora available (${rows.filter((r) => r.full).length} part): ${paise(fullTotal)}`)] : []),
      ...(rows.some((r) => !r.full) ? [t(`Partly available (${rows.filter((r) => !r.full).length} part${rows.filter((r) => !r.full).length === 1 ? '' : 's'}): ${paise(partTotal)}`, `Partial available (${rows.filter((r) => !r.full).length} part): ${paise(partTotal)}`)] : []),
      `*${t('Order total', 'Order total')}: ${paise(fullTotal + partTotal)}*`,
      '',
      t('Place the order? (yes / something to change)', 'Order place kar dun? (haan / kuch badalna hai)'),
    ].join('\n');
  } else card1 = t(`✅ *Order punch*${who}\nNothing of this list is in stock at the home branch right now.`, `✅ *Order punch*${who}\nIs list ka koi part abhi apni branch mein stock mein nahi hai.`);

  // Card 2: the rest, with its wait.
  const usual = require('../config').onOrderEtaDays;
  const partRest = list.filter((l) => haveOf(l) > 0 && haveOf(l) < need(l)).map((l) => ({ l, q: need(l) - haveOf(l) }));
  const elsewhere = new Map(); // branch -> [{ l, q, days, rest }]
  const none = [];
  for (const l of list.filter((x) => haveOf(x) === 0)) {
    const at = (l.otherBranches || []).filter((b) => b && Number(b.qty) > 0).sort((a, b) => (a.tatDays == null) - (b.tatDays == null) || Number(a.tatDays) - Number(b.tatDays));
    if (!at.length) {
      none.push({ l, q: need(l) });
      continue;
    }
    const b = at[0];
    const q = Math.min(need(l), Number(b.qty));
    const key = String(placeName(b.name) || '').replace(/\s*WAREHOUSE\s*$/i, '').replace(/MAANSAROVAR/i, 'Mansarovar').replace(/\b([A-Z])([A-Z]+)\b/g, (x, f, r) => f + r.toLowerCase()) || t('another branch', 'dusri branch');
    if (!elsewhere.has(key)) elsewhere.set(key, []);
    elsewhere.get(key).push({ l, q, days: b.tatDays != null ? Number(b.tatDays) : null, rest: need(l) - q });
  }
  let k = 0;
  const line2 = (l, q) => `${++k}. ${l.partNo || l.item} × ${q}${showName(l, said) ? ' — ' + nameOf(l) : ''}`;
  const blocks = [];
  if (partRest.length) blocks.push([t(`🟡 *Rest of the partial parts* — ETA ~${etaOf({}, 1)} days`, `🟡 *Partial ka baaki* — ETA ~${etaOf({}, 1)} din`), ...partRest.map(({ l, q }) => line2(l, q))].join('\n'));
  for (const [branch, items] of elsewhere) {
    const days = items.map((x) => x.days).filter((d) => d != null);
    const eta = days.length ? Math.max(...days) : null;
    blocks.push([t(`📍 *From ${branch}*${eta != null ? ` — ETA ~${eta} day${eta === 1 ? '' : 's'}` : ''}`, `📍 *Dusri branch (${branch}) se*${eta != null ? ` — ETA ~${eta} din` : ''}`), ...items.map(({ l, q, rest }) => line2(l, q) + (rest > 0 ? t(` _(+${rest} more ~${usual} days)_`, ` _(+${rest} baaki ~${usual} din)_`) : ''))].join('\n'));
  }
  const noneLines = [...none.map(({ l, q }) => line2(l, q)), ...(extra || []).map((x) => `${++k}. ${x}`)];
  if (noneLines.length) blocks.push([t(`❌ *Not in stock anywhere* — ETA ~${usual} days`, `❌ *Abhi kahin stock nahi* — ETA ~${usual} din`), ...noneLines].join('\n'));
  // NOTHING IN STOCK: ONE CARD, NOT TWO (founder, 1 Dec sample) — the empty "✅ Order punch" read as if something was
  // punched. Where all of it waits the usual days, that block's own heading goes and the ETA sits on "Advance order".
  if (!rows.length && blocks.length) {
    const onlyNone = blocks.length === 1 && noneLines.length && !partRest.length && !elsewhere.size;
    return [
      null,
      [
        t(`❌ *Not in stock*${who}`, `❌ *Stock mein nahi*${who}`),
        t('_Nothing of this list is at the home branch right now._', '_Is list ka koi part abhi apni branch mein nahi hai._'),
        '',
        onlyNone ? [t(`📦 *Advance order* — ETA ~${usual} days`, `📦 *Advance order* — ETA ~${usual} din`), ...noneLines.map((x) => x.replace(/^(\d+)\. (\S+)/, '$1. *$2*'))].join('\n') : [t('📦 *Advance order*', '📦 *Advance order*'), '', blocks.join('\n\n')].join('\n'),
        '',
        t('Book these as an advance order?', 'Advance order book kar dun?'),
        t('👉 *yes* / *no*', '👉 *haan* / *nahi*'),
      ].join('\n'),
    ];
  }
  const card2 = blocks.length
    ? [
        t('📦 *Advance order — the rest*', '📦 *Advance order — baaki parts*'),
        '',
        blocks.join('\n\n'),
        '',
        rows.length
          ? t('The order above goes in first; then I ask about booking these as an advance order.', 'Pehle upar wala order punch hoga — uske baad inka advance order book karne ke liye poochhunga.')
          : t('Book these as an advance order? (yes / no)', 'Advance order book kar dun? (haan / nahi)'),
      ].join('\n')
    : null;
  return [card1, card2];
}

module.exports = { punchCards, punchRow, heldRows, sections, shortLine, vendorCode, placeName, render, row, nameOf, BLOCKS_UP_TO };
