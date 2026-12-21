'use strict';
// BRAND STOCK LISTS FROM THE WAREHOUSE MAIL (founder, 28 Nov: "i want bot check stock list from a email like i send in
// reference download it and make multiple pdf accroding to each brand and when anyone say maruti ka stock list or ford
// ka stocklist like that bot send that pdf of brand stcok list" — staff and customers both).
//
//   1. From 10:30 every day (see due), every 5 minutes until that day's report is in, the IT-support Gmail (integrations/mailbox, read-only) is searched for the newest
//      "Cartrends Warehouse-wise Stock Report" from the warehouse (STOCK_MAIL_QUERY).
//      Its table's row for BIJWASAN WAREHOUSE / Local DB (STOCK_WAREHOUSE, STOCK_SOURCE) names the file, which is
//      downloaded from the portal's stock API with the bot's admin login (dealerPortal.stockFile).
//   2. Its CSV (part_no, part_name, quantity, mrp, brand, warehouse_name) is read and one PDF is made per brand:
//      part no., name, qty, MRP — DATA_DIR/stock-lists/<brand>.pdf, the newest mail replacing the last.
//   3. send_stock_list (customer and staff agents) sends the brand's PDF to the chat that asked.
// STOCK_LISTS=off stops the mail check; the PDFs already made are still sent.
const fs = require('fs');
const path = require('path');
const store = require('../store');

// THE ROW TO READ (founder, 28 Nov: "bot use bijwasan warehouse, for source local DB and download stocklist of that
// row"): the mail's table has one row per warehouse and source, each with an "Integration API" download link.
const WAREHOUSE = () => (process.env.STOCK_WAREHOUSE || 'BIJWASAN WAREHOUSE').trim().toUpperCase();
const SOURCE = () => (process.env.STOCK_SOURCE || 'Local DB').trim().toUpperCase();
// The mail's HTML table -> [{ warehouse, source, links: [href…] }].
function tableRows(html) {
  const cell = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  return [...String(html || '').matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)]
    .map((r) => {
      const cells = [...r[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1]);
      if (cells.length < 2) return null;
      return { warehouse: cell(cells[0]), source: cell(cells[1]), links: [...r[1].matchAll(/href="([^"]+)"/gi)].map((x) => x[1].replace(/&amp;/g, '&')) };
    })
    .filter(Boolean);
}
// The download link of our row: the one on the portal's stock API.
function rowLink(html) {
  const row = tableRows(html).find((r) => r.warehouse.toUpperCase() === WAREHOUSE() && r.source.toUpperCase() === SOURCE());
  return row ? row.links.find((l) => /\/api\/v1\/stock\/warehouse-stocks\/download\//.test(l)) || null : null;
}

// NOT EVIDENCE (founder, 28 Nov: "maksure that bot not treat the stock list as source of evidence about stock and
// mrp"): the list is a copy of the morning's report for people to read. No tool reads a part's stock or MRP from it;
// the part tools ask the portal, live. Every PDF says so.
const NOTE = 'For reference only: stock and MRP as in the warehouse report of this date. Live stock and the final price are confirmed when the order is placed.';

const QUERY = () => (process.env.STOCK_MAIL_QUERY || 'from:akwtourer@gmail.com subject:("Warehouse-wise Stock Report") newer_than:7d').trim();
const dir = () => path.join(process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data'), 'stock-lists');
const indexFile = () => path.join(dir(), 'index.json');
const safe = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'OTHER';

// RFC 4180: quoted fields may hold commas, quotes ("") and new lines.
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  const s = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((x) => x !== '')) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])));
}

function readIndex() {
  try {
    return JSON.parse(fs.readFileSync(indexFile(), 'utf8'));
  } catch (_) {
    return null;
  }
}

const dmy = (iso) => {
  const [y, m, d] = String(iso || '').slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : String(iso || '');
};

async function brandPdf(brand, rows, { date, warehouses }) {
  const PDFDocument = require('pdfkit');
  const { table, heading, toBuffer, fullName } = require('./pdf');
  const doc = new PDFDocument({ size: 'A4', margin: 28 });
  heading(doc, `${brand} - Stock List`, `${warehouses.join(', ')}  |  ${dmy(date)}  |  ${rows.length} parts`);
  doc.font('Helvetica').fontSize(7.5).fillColor('#666').text(NOTE, { align: 'center' }).fillColor('#000');
  doc.moveDown(0.5);
  const many = warehouses.length > 1;
  const cols = [
    { label: 'Part No.', width: 95 },
    { label: 'Part Name', width: many ? 280 : 340 },
    ...(many ? [{ label: 'Warehouse', width: 60 }] : []),
    { label: 'Qty', width: 40, align: 'right' },
    { label: 'MRP (Rs.)', width: 64, align: 'right' },
  ];
  const sorted = [...rows].sort((a, b) => String(a.part_no).localeCompare(String(b.part_no)));
  table(doc, cols, sorted.map((r) => [r.part_no, fullName(r.part_name, r.part_no) || r.part_name, ...(many ? [String(r.warehouse_name || '').replace(/\s*WAREHOUSE\s*$/i, '')] : []), String(Math.round(Number(r.quantity) || 0)), (Number(r.mrp) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })]), { fontSize: 7.5 });
  return toBuffer(doc);
}

// One mail's CSV text(s) -> the PDFs and the index. -> { brands, rows }
async function build(csvTexts, { mailId = null, date = null, subject = null, fileName = null, mailAt = null } = {}) {
  const rows = [];
  // A part always shown out of stock (core/forcedOutOfStock, founder, 16 Dec) is left out of the brand lists.
  const forced = require('./forcedOutOfStock').isForced;
  for (const t of csvTexts) for (const r of parseCsv(t)) if (r.part_no && r.brand && Number(r.quantity) > 0 && !forced(r.part_no)) rows.push(r);
  if (!rows.length) throw new Error('no stock rows in the attachment');
  const day = date || (String(subject || '').match(/\d{4}-\d{2}-\d{2}/) || [])[0] || new Date().toISOString().slice(0, 10);
  const byBrand = new Map();
  for (const r of rows) {
    const b = r.brand.trim().toUpperCase();
    if (!byBrand.has(b)) byBrand.set(b, []);
    byBrand.get(b).push(r);
  }
  const tmp = dir() + '.new';
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const brands = {};
  for (const [b, list] of byBrand) {
    const warehouses = [...new Set(list.map((r) => String(r.warehouse_name || '').trim()).filter(Boolean))].map((w) => w.replace(/\b\w+/g, (x) => x[0] + x.slice(1).toLowerCase()));
    const file = safe(b) + '.pdf';
    fs.writeFileSync(path.join(tmp, file), await brandPdf(b, list, { date: day, warehouses: warehouses.length ? warehouses : ['Warehouse'] }));
    brands[b] = { file, parts: list.length, warehouses };
  }
  // THE COMPLETE FILE, as the portal gave it, for the dashboard's download (founder, 28 Nov).
  const full = csvTexts.map((t, i) => (i ? String(t).replace(/^\uFEFF/, '').split(/\r?\n/).slice(1).join('\r\n') : String(t))).join('\r\n');
  fs.writeFileSync(path.join(tmp, 'full.csv'), full);
  const index = { date: day, mailId, subject, mailAt: mailAt ? new Date(mailAt).toISOString() : null, builtAt: new Date().toISOString(), rows: rows.length, full: { file: 'full.csv', name: fileName || `Stock_${day}.csv` }, brands };
  fs.writeFileSync(path.join(tmp, 'index.json'), JSON.stringify(index, null, 1));
  // The new set replaces the old at once: a list asked for meanwhile is the old one, never half of the new.
  const old = dir() + '.old';
  fs.rmSync(old, { recursive: true, force: true });
  if (fs.existsSync(dir())) fs.renameSync(dir(), old);
  fs.renameSync(tmp, dir());
  fs.rmSync(old, { recursive: true, force: true });
  store.log('stock-lists', `${Object.keys(brands).length} brand stock lists made from ${rows.length} parts (${day}${mailId ? ', mail ' + mailId : ''})`);
  return { brands: Object.keys(brands).length, rows: rows.length };
}

// THE NEWEST WAREHOUSE MAIL, once. -> { built } | { skipped }
async function check(now = Date.now()) {
  const mb = require('../integrations/mailbox');
  if (!mb.enabled()) return { skipped: 'no mailbox' };
  const list = await mb.api(`/messages?maxResults=5&q=${encodeURIComponent(QUERY())}`);
  const ref = (list.messages || [])[0];
  if (!ref) return { skipped: 'no stock mail' };
  const idx = readIndex();
  if (idx && idx.mailId === ref.id) return { skipped: 'already made' };
  const msg = await mb.api(`/messages/${ref.id}?format=full`);
  const subject = mb.header(msg, 'Subject');
  // ONLY TODAY'S REPORT (founder, 28 Nov: yesterday's is deleted at 10:29): a mail of another day is not made.
  const mailDay = (String(subject || '').match(/\d{4}-\d{2}-\d{2}/) || [])[0] || null;
  if (mailDay && mailDay !== ist(now).day) return { skipped: "not today's mail", subject };
  const parts = [];
  const walk = (p) => {
    if (!p) return;
    if (p.filename && /\.csv$/i.test(p.filename) && p.body && (p.body.attachmentId || p.body.data)) parts.push(p);
    for (const c of p.parts || []) walk(c);
  };
  walk(msg.payload);
  const decode = (d) => Buffer.from(String(d || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  const texts = [];
  // Our row's file, from the portal: what the founder wants. A CSV attached to the mail only when the mail has no row.
  const link = rowLink(mb.bodyOf(msg.payload));
  if (link) {
    texts.push(await require('../integrations/dealerPortal').stockFile(link));
    const r = await build(texts, { mailId: ref.id, subject, mailAt: mb.header(msg, 'Date') || null, fileName: decodeURIComponent(link.split('?')[0].split('/').pop() || '') || null });
    return { built: true, ...r, subject, from: 'row ' + WAREHOUSE() + ' / ' + SOURCE() };
  }
  if (!parts.length) return { skipped: `no ${WAREHOUSE()} / ${SOURCE()} row and no CSV in the mail` };
  for (const p of parts) {
    const data = p.body.data || (await mb.api(`/messages/${ref.id}/attachments/${p.body.attachmentId}`)).data;
    texts.push(decode(data));
  }
  const r = await build(texts, { mailId: ref.id, subject, mailAt: mb.header(msg, 'Date') || null, fileName: parts[0].filename || null });
  return { built: true, ...r, subject };
}

// WHEN TO LOOK (founder, 28 Nov: "bot check daily stock at 10:30 am if it not there in current day check after 5 min
// until bot get today's stock list and when bot get the stock mail then bot check next day on that time"):
//   from 10:30 IST (STOCK_CHECK_AT), every 5 minutes, until today's report (its date in the subject) is made;
//   then nothing until 10:30 the next day. Only a mail dated today is made.
// THE DAY BEFORE GOES AT 10:29 (founder, 28 Nov: "bot should delete previous day stock from dashboard and his database
// exactly at 10:29 and then update latest stocklist"): from 10:29, a list of another day is deleted — the PDFs, the
// full file, the index — and nothing is sent or shown until today's is made.
const AT = () => {
  const [h, m] = String(process.env.STOCK_CHECK_AT || '10:30').split(':').map((x) => parseInt(x, 10));
  return (Number.isFinite(h) ? h : 10) * 60 + (Number.isFinite(m) ? m : 30);
};
const EVERY_MS = 5 * 60 * 1000;
const ist = (ms) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, min: (Number(p.hour) % 24) * 60 + Number(p.minute) };
};
let lastTry = 0;
let lastWhy = null; // why the last look made nothing: for the 4 pm notice
let alertedDay = null;
// A CORRECTED MAIL THE SAME DAY (founder, 28 Nov): once today's list is made, a newer mail of today is still looked
// for every 30 minutes, and replaces it.
const RECHECK_MS = 30 * 60 * 1000;
// NO LIST BY 4 PM (founder, 28 Nov): the admins are told once, in plain words, why.
const ALERT_AT = () => {
  const [h, m] = String(process.env.STOCK_ALERT_AT || '16:00').split(':').map((x) => parseInt(x, 10));
  return (Number.isFinite(h) ? h : 16) * 60 + (Number.isFinite(m) ? m : 0);
};
const WHY_WORDS = (why) => {
  const w = String(why || '');
  if (/no stock mail|not today/.test(w)) return 'aaj ka warehouse stock mail abhi tak nahi aaya';
  if (/row and no CSV/.test(w)) return `mail aaya, par usme ${WAREHOUSE().replace(/\b\w+/g, (x) => x[0] + x.slice(1).toLowerCase())} / ${(process.env.STOCK_SOURCE || 'Local DB').trim()} wali line nahi mili`;
  if (/no mailbox/.test(w)) return 'bot ka email connection band hai';
  if (/stock file|portal|HTTP|page, not the file/.test(w)) return 'mail aaya, par stock file portal se download nahi hui';
  if (/no stock rows/.test(w)) return 'stock file khali aayi';
  return 'stock mail padhte waqt dikkat aayi';
};
// -> 'have today' | 'rechecked' | 'not yet' | 'waited' | 'checked'
async function due(now = Date.now(), bot = null) {
  const idx = readIndex();
  const t = ist(now);
  if (idx && idx.date === t.day) {
    if (lastTry && now - lastTry < RECHECK_MS) return 'have today';
    lastTry = now;
    const r = await check(now).catch((e) => ({ skipped: String((e && e.message) || e) }));
    if (r && r.built) store.log('stock-lists', `a newer stock mail today replaced the list: ${r.subject}`);
    return 'rechecked';
  }
  if (idx && t.min >= AT() - 1) wipe(`the ${idx.date} list, at ${String(Math.floor(t.min / 60)).padStart(2, '0')}:${String(t.min % 60).padStart(2, '0')}`);
  if (t.min < AT()) return 'not yet';
  if (t.min >= ALERT_AT() && alertedDay !== t.day && bot) await alertAdmins(bot, t.day).catch((e) => store.log('stock-lists', 'notice not sent: ' + String((e && e.message) || e).slice(0, 100)));
  if (lastTry && now - lastTry < EVERY_MS) return 'waited';
  lastTry = now;
  let r;
  try {
    r = await check(now);
  } catch (e) {
    r = { skipped: String((e && e.message) || e) };
  }
  if (r && r.built) {
    lastWhy = null;
    store.log('stock-lists', `new stock mail: ${r.subject}`);
  } else {
    lastWhy = (r && r.skipped) || '?';
    store.log('stock-lists', `today's stock mail not in yet (${lastWhy.slice(0, 140)}) — next look in 5 minutes`);
  }
  return 'checked';
}

async function alertAdmins(bot, day) {
  alertedDay = day;
  const config = require('../config');
  const text = `⚠️ Aaj (${dmy(day)}) ka stock list abhi tak nahi bana — ${WHY_WORDS(lastWhy)}. Bot har 5 minute check kar raha hai; jaise hi milega, list ban jayegi.`;
  let told = 0;
  for (const n of config.adminNumbers || []) {
    try {
      await require('./escalation').ensureWindow(bot.transport, n, 'Bot alert — details follow');
      await bot.transport.sendText(n, text);
      told++;
    } catch (e) {
      store.log('stock-lists', `notice to ${n} failed: ` + String((e && e.message) || e).slice(0, 80));
    }
  }
  store.log('stock-lists', `no stock list by ${String(Math.floor(ALERT_AT() / 60)).padStart(2, '0')}:${String(ALERT_AT() % 60).padStart(2, '0')} — ${told} admin(s) told (${String(lastWhy || '').slice(0, 80)})`);
  return told;
}

let timer = null;
function start(bot = null) {
  if (timer || String(process.env.STOCK_LISTS || '').toLowerCase() === 'off') return;
  const run = () => due(Date.now(), bot).catch((e) => store.log('stock-lists', 'mail check failed: ' + String((e && e.message) || e).slice(0, 140)));
  setTimeout(run, 60 * 1000).unref();
  timer = setInterval(run, 60 * 1000);
  if (timer.unref) timer.unref();
}

function wipe(why) {
  fs.rmSync(dir(), { recursive: true, force: true });
  store.log('stock-lists', `stock list deleted — ${why}`);
}

// FOR THE DASHBOARD: today's list, its full file, and each brand's PDF.
function summary() {
  const idx = readIndex();
  if (!idx) return { date: null, brands: [] };
  return {
    date: idx.date,
    builtAt: idx.builtAt,
    subject: idx.subject || null,
    rows: idx.rows,
    warehouse: WAREHOUSE(),
    source: (process.env.STOCK_SOURCE || 'Local DB').trim(),
    full: idx.full && fs.existsSync(path.join(dir(), idx.full.file)) ? { name: idx.full.name } : null,
    // Where the lists came from (founder, 28 Nov: "why it does not show from which file it make brand wise list").
    mailAt: idx.mailAt || null,
    brands: Object.entries(idx.brands).map(([brand, b]) => ({ brand, parts: b.parts })).sort((a, b) => b.parts - a.parts || a.brand.localeCompare(b.brand)),
  };
}
function fullFile() {
  const idx = readIndex();
  const f = idx && idx.full && path.join(dir(), idx.full.file);
  return f && fs.existsSync(f) ? { path: f, name: idx.full.name } : null;
}

// The brands there are lists for: [{ brand, parts }].
function brands() {
  const idx = readIndex();
  return idx ? Object.entries(idx.brands).map(([brand, b]) => ({ brand, parts: b.parts })) : [];
}

// Which lists a brand name asks for: the brand itself, and the brands that start with it ("MARUTI" -> MARUTI and MARUTI
// ACCESSORIES). The model passes the brand as the list writes it; the tool says which brands there are when none fits.
function match(name) {
  const idx = readIndex();
  if (!idx) return [];
  const want = String(name || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!want) return [];
  const all = Object.keys(idx.brands);
  const exact = all.filter((b) => b === want);
  const starts = all.filter((b) => b !== want && b.startsWith(want + ' '));
  if (exact.length || starts.length) return [...exact, ...starts];
  return close(want, all);
}

// A CLOSE SPELLING FINDS ITS BRAND (founder, 28 Nov: "why bot unable to give cartrend brand stock ?" — the agent asked
// for "CARTREND" twice and was told there is no list; CARTRENDS was there). Letters only; one brand within a letter or
// two (or one name the start of the other), and only when it is the one brand that close — two as close: none.
function close(want, all) {
  const flat = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const w = flat(want);
  if (w.length < 4) return [];
  const dist = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  };
  const room = w.length >= 6 ? 2 : 1;
  const scored = all
    .map((b) => {
      const f = flat(b);
      const n = f.startsWith(w) || w.startsWith(f) ? Math.abs(f.length - w.length) : dist(w, f);
      return { b, n, ok: n <= room && f.length >= 4 };
    })
    .filter((x) => x.ok)
    .sort((x, y) => x.n - y.n);
  if (!scored.length || (scored[1] && scored[1].n === scored[0].n)) return [];
  return [scored[0].b];
}

// The PDF of one brand: { buffer, filename, caption, parts } | null.
function pdfOf(brand) {
  const idx = readIndex();
  const b = idx && idx.brands[brand];
  if (!b) return null;
  const file = path.join(dir(), b.file);
  if (!fs.existsSync(file)) return null;
  const where = (b.warehouses || []).join(', ');
  const title = `${brand} Stock List ${dmy(idx.date)}`.replace(/[\\/:*?"<>|]+/g, ' ');
  return { buffer: fs.readFileSync(file), filename: title + '.pdf', caption: `📦 ${brand} stock list — ${where ? where + ', ' : ''}${dmy(idx.date)} (${b.parts} parts)`, parts: b.parts, date: idx.date };
}

// THE SAME LIST AS EXCEL, when they ask for it (founder, 28 Nov; live, Prateek Sir: "Mujhe hyundai ka stock bhej do
// excel mei" got "abhi direct yahan nahi bhej pa raha" — there was only the PDF). Made from today's complete file, the
// same rows the PDF has, with the reference-only note on top. -> { buffer, filename, caption, parts, date } | null
function excelOf(brand) {
  const idx = readIndex();
  const b = idx && idx.brands[brand];
  const f = fullFile();
  if (!b || !f) return null;
  const rows = parseCsv(fs.readFileSync(f.path, 'utf8'))
    .filter((r) => String(r.brand || '').trim().toUpperCase() === brand && Number(r.quantity) > 0)
    .sort((x, y) => String(x.part_no).localeCompare(String(y.part_no)));
  const X = require('xlsx');
  const aoa = [[`${brand} - Stock List  |  ${(b.warehouses || []).join(', ')}  |  ${dmy(idx.date)}  |  ${rows.length} parts`], [NOTE], [], ['Part No.', 'Part Name', 'Qty', 'MRP (Rs.)', 'Warehouse']];
  for (const r of rows) aoa.push([r.part_no, require('./pdf').fullName(r.part_name, r.part_no) || r.part_name, Math.round(Number(r.quantity) || 0), Number(r.mrp) || 0, r.warehouse_name || '']);
  const ws = X.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 18 }, { wch: 70 }, { wch: 8 }, { wch: 12 }, { wch: 22 }];
  ws['!autofilter'] = { ref: `A4:E${aoa.length}` };
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, ws, safe(brand).slice(0, 31));
  const title = `${brand} Stock List ${dmy(idx.date)}`.replace(/[\\/:*?"<>|]+/g, ' ');
  return { buffer: X.write(wb, { type: 'buffer', bookType: 'xlsx' }), filename: title + '.xlsx', caption: `📦 ${brand} stock list (Excel) — ${(b.warehouses || []).join(', ')}${b.warehouses && b.warehouses.length ? ', ' : ''}${dmy(idx.date)} (${rows.length} parts)`, parts: rows.length, date: idx.date };
}

// EVERY BRAND AT ONCE (founder, 28 Nov: "sab brands ka stock" must not become 64 PDFs): today's complete file as one
// Excel sheet, the note on top. -> { buffer, filename, caption, parts, date } | null
function fullExcel() {
  const idx = readIndex();
  const f = fullFile();
  if (!idx || !f) return null;
  const rows = parseCsv(fs.readFileSync(f.path, 'utf8'))
    .filter((r) => r.part_no && Number(r.quantity) > 0)
    .sort((x, y) => String(x.brand).localeCompare(String(y.brand)) || String(x.part_no).localeCompare(String(y.part_no)));
  const X = require('xlsx');
  const where = [...new Set(Object.values(idx.brands).flatMap((b) => b.warehouses || []))].join(', ');
  const aoa = [[`Complete Stock List  |  ${where}  |  ${dmy(idx.date)}  |  ${rows.length} parts`], [NOTE], [], ['Brand', 'Part No.', 'Part Name', 'Qty', 'MRP (Rs.)', 'Warehouse']];
  for (const r of rows) aoa.push([String(r.brand || '').trim().toUpperCase(), r.part_no, require('./pdf').fullName(r.part_name, r.part_no) || r.part_name, Math.round(Number(r.quantity) || 0), Number(r.mrp) || 0, r.warehouse_name || '']);
  const ws = X.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 20 }, { wch: 18 }, { wch: 70 }, { wch: 8 }, { wch: 12 }, { wch: 22 }];
  ws['!autofilter'] = { ref: `A4:F${aoa.length}` };
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, ws, 'Stock');
  return { buffer: X.write(wb, { type: 'buffer', bookType: 'xlsx' }), filename: `Complete Stock List ${dmy(idx.date)}`.replace(/[\\/:*?"<>|]+/g, ' ') + '.xlsx', caption: `📦 Complete stock list (Excel) — ${where ? where + ', ' : ''}${dmy(idx.date)} (${rows.length} parts, ${Object.keys(idx.brands).length} brands)`, parts: rows.length, date: idx.date };
}

// A STOCK LIST ASKED FOR BY THE HELPER (founder, 28 Nov; live, Prateek Sir's "Mujhe hyundai ka stock bhej do excel
// mei" reached the code that reads his answers, which has no stock list, and got "abhi nahi bhej pa raha"). A gate
// for WHO answers, as his "group bana do" has (agent/staff.takes, core/escalation.handleReply) — the agent then reads
// what he wants. Not a swipe onto a question, not "#id …": those are answers.
function askedForList(m) {
  const said = String((m && m.body) || '');
  if (!said.trim() || (m && m.contextId) || /^\s*#\d+/.test(said)) return false;
  return /\bstock\s*-?\s*lists?\b|\bstocklists?\b/i.test(said) || /\bstock\b[^\n]{0,40}\b(bhej\w*|send|excel|xls|xlsx|pdf|sheet)\b|\b(bhej\w*|send)\b[^\n]{0,40}\bstock\b/i.test(said);
}

module.exports = { askedForList, fullExcel, alertAdmins, excelOf, NOTE, summary, fullFile, wipe, tableRows, rowLink, due, _resetTry: () => { lastTry = 0; alertedDay = null; lastWhy = null; }, start, check, build, brands, match, pdfOf, parseCsv, QUERY };
