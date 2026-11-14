'use strict';
// BULK DISCOUNTS FROM AN EXCEL FILE (founder, 9 Oct: "bulk discount setup
// using bot where agent select brand wise or part wise and then they give
// excel file which has multiple partwise or brand wise with discount or sale
// rate with minimum and max. credit or quantity").
//
//   1. The agent picks the customer and brand-wise or part-wise (the discount
//      setup), and sends an Excel (or CSV) instead of typing one rule. "format"
//      sends our template.
//   2. readRules: the MODEL reads the sheet — whatever its headers — into
//      rules (brand or part, a % or a sale rate, min/max quantity, min/max
//      amount, days). Our own template's headers are the backup reading when
//      no model can be reached.
//   3. checkAll: every rule through the same checks as a single one
//      (core/discountCheck). The agent sees which rows are ready and which are
//      not, and why, and says yes.
//   4. file: each ready rule is filed as a discount request (discountSetup),
//      all under ONE batch, DSB-xxxx, and the batch goes to the discount
//      approver (Arun Sir) as one message — "OK DSB-xxxx" decides them all
//      (customerBot.decideDiscountBatch).
const XLSX = require('xlsx');
const store = require('../store');
const chatState = require('./chatState');
const discountSetup = require('./discountSetup');

// batchId -> { id, customer, accountId, chatId, by, kind, requestIds, at, status }
// Kept as long as discount requests are (a year): a batch waits until decided.
const batches = chatState.slot('discountBatches', { maxAgeMs: 365 * 24 * 60 * 60 * 1000 });
const MAX_ROWS = 300;

const isSheetFile = (m) => Boolean(m && m.hasMedia && m.mediaBase64 && require('./sheet').isSheet(m.mediaMime, m.fileName));

// The first sheet as rows of cell texts, empty rows dropped.
function tableOf(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });
  return rows
    .map((r, i) => ({ row: i + 1, cells: (r || []).map((c) => String(c == null ? '' : c).trim()) }))
    .filter((r) => r.cells.some((c) => c !== ''))
    .slice(0, MAX_ROWS);
}

const SYSTEM = [
  'You read a spreadsheet of DISCOUNT RULES for one customer of an Indian car-parts dealer.',
  'You get JSON: "kind" ("brand", "part", or null when either) and "rows" — the sheet\'s rows, each { row: <sheet row number>, cells: [...] }, header rows included.',
  'For every data row that names a brand (brand-wise) or a part number (part-wise) together with a discount, return one rule:',
  '{ "row": <its row number>, "kind": "brand"|"part", "target": <the brand name or part number exactly as written>, "percent": <the discount % as a number, or null>, "salePrice": <the price per piece to sell at, when the row gives a rate instead of a %, else null>, "minQty": <number or null>, "maxQty": <number or null>, "minAmount": <number or null>, "maxAmount": <number or null>, "validDays": <number of days, or null> }.',
  'Read the columns from the headers and the data, whatever the headers are called ("disc", "dis %", "net rate", "sale price", "min", "moq", "max qty", "credit limit"/"amount" for amounts, "days"/"validity"). A "%" sign or a small number in a discount column is a percent; a rupee amount in a rate column is a salePrice.',
  'When "kind" is given, a row of the other kind is skipped. A row with no brand/part, or no % and no rate, is skipped with why. Header, title and total rows are not rules and are not listed.',
  'Never invent or round a value; leave out (null) what the row does not give.',
  'Return ONLY JSON: {"rules":[...],"skipped":[{"row":<n>,"why":"<few words>"}]}.',
].join('\n');

// The model's reading; our template's headers when no model can be reached.
// -> { rules: [{ row, kind, target, percent, salePrice, minQty, maxQty, minAmount, maxAmount, validDays }], skipped: [{ row, why }], by }
async function readRules(table, kind) {
  const ai = require('./ai');
  if (ai.modelAvailable() || ai._stubbed()) {
    try {
      const r = await ai._model(SYSTEM, JSON.stringify({ kind: kind || null, rows: table }), { timeoutMs: 90000 });
      if (r && Array.isArray(r.rules)) {
        const rules = r.rules
          .filter((x) => x && String(x.target || '').trim())
          .map((x) => ({ ...x, kind: kind || (x.kind === 'brand' ? 'brand' : 'part'), target: String(x.target).trim() }));
        return { rules, skipped: Array.isArray(r.skipped) ? r.skipped : [], by: 'model' };
      }
    } catch (e) {
      store.log('bulk-discount', 'model could not read the sheet — reading it as our template: ' + String((e && e.message) || e).slice(0, 100));
    }
  }
  return { ...templateRead(table, kind), by: 'template' };
}

// OUR TEMPLATE's columns, by their header names (the backup reading).
const COLS = {
  brand: ['brand', 'brand name'],
  part: ['part', 'part no', 'part number', 'part no.', 'item code'],
  percent: ['discount %', 'discount', 'disc %', 'disc', '%'],
  salePrice: ['sale rate', 'rate', 'sale price', 'net rate'],
  minQty: ['min qty', 'minimum qty', 'min quantity'],
  maxQty: ['max qty', 'maximum qty', 'max quantity'],
  minAmount: ['min amount', 'minimum amount', 'min credit'],
  maxAmount: ['max amount', 'maximum amount', 'max credit'],
  validDays: ['valid days', 'days', 'validity'],
};
function templateRead(table, kind) {
  const norm = (s) => String(s || '').toLowerCase().trim();
  const headerAt = table.findIndex((r) => r.cells.some((c) => COLS.brand.includes(norm(c)) || COLS.part.includes(norm(c))));
  if (headerAt < 0) return { rules: [], skipped: [{ row: 1, why: 'no "Brand" or "Part Number" header — use the template ("format")' }] };
  const head = table[headerAt].cells.map(norm);
  const col = (key) => head.findIndex((h) => COLS[key].includes(h));
  const at = { brand: col('brand'), part: col('part'), percent: col('percent'), salePrice: col('salePrice'), minQty: col('minQty'), maxQty: col('maxQty'), minAmount: col('minAmount'), maxAmount: col('maxAmount'), validDays: col('validDays') };
  const num = (v) => {
    const s = String(v || '').split(',').join('').split('%').join('').split('₹').join('').trim();
    return s === '' || Number.isNaN(Number(s)) ? null : Number(s);
  };
  const rules = [];
  const skipped = [];
  for (const r of table.slice(headerAt + 1)) {
    const k = kind || (at.brand >= 0 && r.cells[at.brand] ? 'brand' : 'part');
    const target = k === 'brand' ? r.cells[at.brand] : r.cells[at.part];
    if (!target) {
      skipped.push({ row: r.row, why: `no ${k === 'brand' ? 'brand' : 'part number'}` });
      continue;
    }
    rules.push({
      row: r.row,
      kind: k,
      target,
      percent: at.percent >= 0 ? num(r.cells[at.percent]) : null,
      salePrice: at.salePrice >= 0 ? num(r.cells[at.salePrice]) : null,
      minQty: at.minQty >= 0 ? num(r.cells[at.minQty]) : null,
      maxQty: at.maxQty >= 0 ? num(r.cells[at.maxQty]) : null,
      minAmount: at.minAmount >= 0 ? num(r.cells[at.minAmount]) : null,
      maxAmount: at.maxAmount >= 0 ? num(r.cells[at.maxAmount]) : null,
      validDays: at.validDays >= 0 ? num(r.cells[at.validDays]) : null,
    });
  }
  return { rules, skipped };
}

// Every rule through the single-rule checks. -> { ok: [{ row, d, change }], bad: [{ row, target, why }] }
async function checkAll(rules, ctx) {
  const { checkRule } = require('./discountCheck');
  const ok = [];
  const bad = [];
  const seen = new Set();
  for (const r of rules) {
    const res = await checkRule(r, ctx).catch((e) => ({ ok: false, why: 'could not be checked: ' + String((e && e.message) || e).slice(0, 60) }));
    if (!res.ok) {
      bad.push({ row: r.row, target: r.target, why: res.why });
      continue;
    }
    const key = res.d.kind + ':' + String(res.d.target).toUpperCase();
    if (seen.has(key)) {
      bad.push({ row: r.row, target: r.target, why: `${res.d.target} is already in this sheet above` });
      continue;
    }
    seen.add(key);
    ok.push({ row: r.row, d: res.d, change: res.change });
  }
  return { ok, bad };
}

const ruleLine = (x) => {
  const d = x.d;
  const limits = [d.minQty > 1 ? `min qty ${d.minQty}` : null, d.maxQty ? `max qty ${d.maxQty}` : null, d.minAmount ? `min ₹${d.minAmount}` : null, d.maxAmount ? `max ₹${d.maxAmount}` : null, d.days ? `${d.days} days` : null].filter(Boolean);
  const how = d.minPrice ? `₹${d.minPrice} (${d.value}% off MRP ₹${d.mrp})` : `${d.value}%`;
  return `${d.partName ? `${d.target} (${String(d.partName).slice(0, 50)})` : d.target} — ${x.change ? `${x.change.oldValue}% → ` : ''}${how}${limits.length ? ' · ' + limits.join(', ') : ''}`;
};

// What the agent reads before saying yes.
function summaryText(customer, checked, t, by) {
  const lines = checked.ok.slice(0, 40).map((x, i) => `${i + 1}. ${ruleLine(x)}`);
  const more = checked.ok.length > 40 ? [t(`…and ${checked.ok.length - 40} more`, `…aur ${checked.ok.length - 40}`)] : [];
  const bad = checked.bad.slice(0, 15).map((b) => `• ${t('row', 'row')} ${b.row}${b.target ? ' (' + b.target + ')' : ''}: ${b.why}`);
  const badMore = checked.bad.length > 15 ? [t(`…and ${checked.bad.length - 15} more rows not taken`, `…aur ${checked.bad.length - 15} rows nahi liye`)] : [];
  return [
    t(`*Bulk discount — ${customer}*`, `*Bulk discount — ${customer}*`) + (by === 'template' ? t(' (read as our template)', ' (template ke hisaab se padha)') : ''),
    checked.ok.length ? t(`${checked.ok.length} rule(s) ready:`, `${checked.ok.length} rule taiyaar:`) : t('No rule in the file can be set.', 'File mein koi rule set nahi ho sakta.'),
    ...lines,
    ...more,
    ...(checked.bad.length ? ['', t(`${checked.bad.length} row(s) NOT taken:`, `${checked.bad.length} row nahi liye:`), ...bad, ...badMore] : []),
  ].join('\n');
}

const newBatchId = () => {
  let id;
  do id = 'DSB-' + Math.random().toString(36).slice(2, 6).toUpperCase();
  while (batches.get(id));
  return id;
};

// The ready rules filed, one discount request each, under one batch.
// ctx: { customer, accountId, dealerId, odooPartnerId, phone, by, chatId }
function file(ctx, ok) {
  const id = newBatchId();
  const requestIds = [];
  for (const x of ok) {
    const req = discountSetup.file({
      type: x.change ? 'change' : 'new',
      rule: x.d,
      customer: ctx.customer,
      accountId: ctx.accountId,
      dealerId: ctx.dealerId,
      odooPartnerId: ctx.odooPartnerId || null,
      phone: ctx.phone || null,
      by: ctx.by || null,
      byPhone: ctx.byPhone || null,
      chatId: ctx.chatId,
      batchId: id,
      ...(x.change || {}),
    });
    requestIds.push(req.id);
  }
  const batch = { id, customer: ctx.customer, accountId: ctx.accountId, chatId: ctx.chatId, by: ctx.by || null, byPhone: ctx.byPhone || null, requestIds, at: Date.now(), status: 'pending' };
  batches.set(id, batch);
  require('./approvalLog').record({ kind: 'discount', id, event: 'requested', by: ctx.by || null, customer: ctx.customer, detail: `bulk: ${requestIds.length} rule(s)` });
  store.log('bulk-discount', `${id}: ${requestIds.length} rule(s) for ${ctx.customer} filed by ${ctx.by || ctx.chatId}`);
  return batch;
}

const get = (id) => batches.get(String(id || '').toUpperCase()) || null;
const requestsOf = (batch) => (batch.requestIds || []).map((id) => discountSetup.find(id)).filter(Boolean);
function close(id, status) {
  const b = get(id);
  if (!b) return;
  b.status = status;
  batches.set(b.id, b);
}
const open = () => [...batches.values()].filter((b) => b && b.status === 'pending');

// What the approver reads: who asked, for whom, every rule, and how to answer.
function approvalText(batch) {
  const reqs = requestsOf(batch);
  const lines = reqs.slice(0, 40).map((r, i) => `${i + 1}. ${ruleLine({ d: r.rule, change: r.type === 'change' ? { oldValue: r.oldValue } : null })}`);
  return [
    `*Bulk discount* — ${batch.id}`,
    `Customer: ${batch.customer}`,
    `${reqs.length} rule(s)${batch.by ? ' · asked by ' + batch.by : ''}:`,
    ...lines,
    reqs.length > 40 ? `…and ${reqs.length - 40} more (in the file)` : null,
    '',
    `Reply *OK ${batch.id}* to approve all, or *NO ${batch.id}* to reject all.`,
  ]
    .filter((l) => l !== null)
    .join('\n');
}

// Our template, for "format": the columns the backup reading knows.
function template(kind) {
  const head = [kind === 'brand' ? 'Brand' : 'Part Number', 'Discount %', ...(kind === 'brand' ? [] : ['Sale Rate']), 'Min Qty', 'Max Qty', 'Min Amount', 'Max Amount', 'Valid Days'];
  const ex =
    kind === 'brand'
      ? [['BOSCH', 12, 1, '', '', '', ''], ['MINDA', 8, 5, 100, '', '', 90]]
      : [['16510M65L10', 12, '', 1, '', '', '', ''], ['22400M66R00', '', 950, 2, 50, '', '', 30]];
  const ws = XLSX.utils.aoa_to_sheet([head, ...ex]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Discounts');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = { isSheetFile, tableOf, readRules, templateRead, checkAll, summaryText, file, get, requestsOf, close, open, approvalText, template, SYSTEM, ruleLine, _batches: batches };
