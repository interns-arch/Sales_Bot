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
    const eta = require('../config').onOrderEtaDays;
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
  const eta = require('../config').onOrderEtaDays;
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

function discountText(m, t, { short = false, unpriced = null } = {}) {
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
  const rows = [`${o.n ? o.n + '.' : '•'} *${line.partNo || line.item}*`, `  Name: ${nameOf(line) || '—'}`, ...(line.brand ? [`  Brand: ${line.brand}`] : []), `  MRP: ${m.mrp ? rupees(m.mrp) + pc : '—'}`, `  Discount: ${discountText(m, t, o)}${m.priced ? pc : ''}`, `  Stock: ${where.stock}`];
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
  const disc = !m.priced && o.unpriced === '—' ? null : discountText(m, t, { ...o, short: true }) + (m.priced ? pc : '');
  const price = [`MRP ${m.mrp ? rupees(m.mrp) + pc : '—'}`, ...(disc ? [disc] : []), ...(!qtyUnknown && qty > 1 && each ? [`Total ${rupees(each * qty)}`] : [])].join(' · ');
  const where = stockLine(line, t, o);
  const rows = [`*${i}. ${line.partNo || line.item}*${qtyUnknown ? '' : ' × ' + qty}`, ...(name ? [`   ${name}`] : []), `   ${price}`, `   ${where.stock}`];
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

// The same parts as spreadsheet rows, for the Excel sent with a long list.
function sheetRows(lines) {
  return (lines || []).filter(Boolean).map((l, i) => {
    const m = money(l);
    const qty = Math.max(1, Math.floor(Number(l.qty) || 1));
    const each = m.priced ? m.rate : m.mrp;
    return {
      '#': i + 1,
      'Part No': l.partNo || l.item,
      Name: nameOf(l) || '',
      Brand: l.brand || '',
      MRP: m.mrp || '',
      'Discount %': m.priced ? m.pct : 'on choosing the customer',
      Rate: m.priced ? m.rate : '',
      Qty: qty,
      Amount: each ? Math.round(each * qty) : '',
      Stock: stockSay(l).replace(/^[^A-Za-z]+/, ''),
    };
  });
}

// The long list as an Excel file (6 parts or more), easy to forward.
function excel(lines) {
  const XLSX = require('xlsx');
  const ws = XLSX.utils.json_to_sheet(sheetRows(lines));
  ws['!cols'] = [{ wch: 4 }, { wch: 22 }, { wch: 46 }, { wch: 16 }, { wch: 10 }, { wch: 14 }, { wch: 10 }, { wch: 6 }, { wch: 10 }, { wch: 36 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Parts');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

// Queued after the agent's reply, so the file follows the text. Only for a
// list longer than the blocks; never fails the reply.
function sheetAfterReply(bot, chatId, lines, caption) {
  if (!bot || !chatId || !bot.transport || typeof bot.transport.sendDocument !== 'function') return false;
  if (!lines || lines.length <= BLOCKS_UP_TO) return false;
  const send = async () => {
    try {
      const name = 'Parts - ' + new Date().toISOString().slice(0, 10) + '.xlsx';
      await bot.transport.sendDocument(chatId, excel(lines), name, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', caption || lines.length + ' parts');
    } catch (e) {
      require('../store').log('parts', chatId + ': parts sheet not sent: ' + String((e && e.message) || e).slice(0, 80));
    }
  };
  if (typeof bot.afterReply === 'function') bot.afterReply(chatId, send);
  else send();
  return true;
}

module.exports = { sections, shortLine, vendorCode, placeName, render, row, sheetRows, excel, sheetAfterReply, nameOf, BLOCKS_UP_TO };
