'use strict';
// Brand stock lists from the warehouse mail (founder, 28 Nov). Gmail is stubbed; STOCK_CSV= a real file to try it on.
const path = require('path'), os = require('os'), fs = require('fs');
const D = path.join(os.tmpdir(), 'ct-stock-' + process.pid);
fs.rmSync(D, { recursive: true, force: true });
fs.mkdirSync(D, { recursive: true });
process.env.DATA_DIR = D;
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) delete process.env[k];
process.env.GMAIL_CLIENT_ID = 'id';
process.env.GMAIL_CLIENT_SECRET = 'secret';
process.env.GMAIL_REFRESH_TOKEN = 'token';
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };
const SAMPLE = [
  'part_no,part_name,quantity,mrp,brand,warehouse_name',
  'WB200017,"WIPER BLADE U SHAPE | THAR, BOLERO | 17 INCH | #WB200017",15,269.00,MINDA,BIJWASAN WAREHOUSE',
  '16510M65L10,OIL FILTER | SWIFT | #16510M65L10,40,180.00,MARUTI,BIJWASAN WAREHOUSE',
  '99000M24120,ACCESSORY MAT,3,999.00,MARUTI ACCESSORIES,BIJWASAN WAREHOUSE',
  'FD1,FORD PART,0,100.00,FORD,BIJWASAN WAREHOUSE',
  'FD2,FORD PART TWO,2,150.50,FORD,BIJWASAN WAREHOUSE',
].join('\r\n');
const csv = process.env.STOCK_CSV ? fs.readFileSync(process.env.STOCK_CSV, 'utf8') : SAMPLE;
const b64 = (s) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
const calls = [];
const API = 'https://vagmine.vagminetech.com/api/v1/stock/warehouse-stocks/download/';
const row = (w, s, file) => `<tr><td>${w}</td><td>${s}</td><td><a href="https://cartrend.vagminetech.com/secure-stock-download?file=${file}&amp;x=1">Open secure download</a></td><td><a href="${API}${file}">Authenticated API URL</a></td></tr>`;
const HTML = '<table><tr><th>Warehouse</th><th>Source</th><th>Browser report</th><th>Integration API</th></tr>' + row('GURUGRAM WAREHOUSE', 'Local DB', 'GURUGRAM.csv') + row('BIJWASAN WAREHOUSE', 'Odoo', 'BIJWASAN_Odoo.csv') + row('BIJWASAN WAREHOUSE', 'Local DB', 'BIJWASAN_WAREHOUSE_Local_Stock_2026-11-28.csv') + '</table>';
const asked = [];
let MAIL = 'mail1', SUBJ = 'Cartrends Warehouse-wise Stock Report - 2026-11-28';
global.fetch = async (url) => {
  url = String(url);
  calls.push(url);
  if (/oauth2/.test(url)) return { ok: true, json: async () => ({ access_token: 'a', expires_in: 3600 }) };
  if (/\/messages\?/.test(url)) return { ok: true, json: async () => ({ messages: [{ id: MAIL }] }) };
  if (/\/attachments\//.test(url)) return { ok: true, json: async () => ({ data: b64(csv) }) };
  if (/\/messages\/mail\d/.test(url)) return { ok: true, json: async () => ({ payload: { headers: [{ name: 'Subject', value: SUBJ }], parts: [{ mimeType: 'text/html', body: { data: b64(HTML) } }, { filename: 'MOTORRIFIC_CARTRNDS_Stock_2026-11-28.xlsx', body: { attachmentId: 'att9' } }] } }) };
  return { ok: false, status: 404, text: async () => 'no' };
};
const dpm = require('../src/integrations/dealerPortal');
const realStockFile = dpm.stockFile;
dpm.stockFile = async (url) => { asked.push(url); return csv; };
const lists = require('../src/core/stockLists');
const { sendStockList } = require('../src/agent/tools/stockList');
(async () => {
  const rows = lists.parseCsv(SAMPLE);
  check('CSV with a quoted comma read right', rows[0].part_name.includes('THAR, BOLERO') && rows[0].mrp === '269.00' && rows.length === 5, rows[0]);
  const IST = (s) => new Date(s + '+05:30').getTime();
  const t0 = Date.now();
  check('a mail of another day is not made', (await lists.check(IST('2026-11-29T11:00:00'))).skipped === "not today's mail" && !lists.brands().length);
  const r = await lists.check(IST('2026-11-28T13:30:00'));
  check('the mail is found, its CSV read, PDFs made', r.built && r.brands >= 2, r);
  console.log('       built', r.brands, 'brands from', r.rows, 'parts in', Date.now() - t0, 'ms');
  check('the Bijwasan / Local DB row API file was downloaded, no other', asked.length === 1 && asked[0] === API + 'BIJWASAN_WAREHOUSE_Local_Stock_2026-11-28.csv', asked);
  check('the table read: three rows', lists.tableRows(HTML).length === 3 && lists.tableRows(HTML)[1].source === 'Odoo');
  let refused = null;
  try { await realStockFile('https://evil.example.com/api/v1/stock/warehouse-stocks/download/x.csv'); } catch (e) { refused = e.message; }
  check('a link to any other host is never read', /not a portal stock file link/.test(refused || ''), refused);
  check('the query names the warehouse sender', decodeURIComponent(calls.find((u) => /\/messages\?/.test(u))).includes('from:akwtourer@gmail.com'));
  check('the same mail again: nothing rebuilt', (await lists.check(IST('2026-11-28T13:40:00'))).skipped === 'already made');
  if (!process.env.STOCK_CSV) check('a part with no stock is left out', lists.brands().find((b) => b.brand === 'FORD').parts === 1);
  check('"maruti" -> MARUTI and MARUTI ACCESSORIES', JSON.stringify(lists.match('maruti')) === JSON.stringify(['MARUTI', 'MARUTI ACCESSORIES']), lists.match('maruti'));
  // 28 Nov, live: "CARTREND" was told there is no list, CARTRENDS being there.
  check('a close spelling finds its one brand ("martui", "fordd")', JSON.stringify(lists.match('martui')) === '["MARUTI"]' && JSON.stringify(lists.match('fordd')) === '["FORD"]', [lists.match('martui'), lists.match('fordd')]);
  check('...not a short or far one ("frd", "toyota")', !lists.match('frd').length && !lists.match('toyota').length, [lists.match('frd'), lists.match('toyota')]);
  const pdf = lists.pdfOf('MARUTI');
  check('a real PDF with a caption', pdf && pdf.buffer.slice(0, 4).toString() === '%PDF' && /MARUTI stock list — Bijwasan Warehouse, 28\/11\/2026/.test(pdf.caption), pdf && pdf.caption);
  const sent = [];
  const bot = { transport: { sendDocument: async (to, buf, name, mime, cap) => { sent.push({ to, name, cap, bytes: buf.length }); return 'id'; } } };
  const cfg = { configurable: { bot, chatId: '919811100000@cloud' } };
  const a = JSON.parse(await sendStockList.invoke({ brand: 'Ford' }, cfg));
  check('the tool sends Ford\'s PDF to the chat', a.sent && sent.length === 1 && sent[0].to === '919811100000@cloud' && /^FORD Stock List/.test(sent[0].name), { a, sent });
  const f0 = sent.length;
  const fa = JSON.parse(await sendStockList.invoke({ brand: 'Fordd', all: true }, cfg));
  check('a brand named with all: true gets that brand, not the complete file', fa.sent && !fa.complete && sent.length === f0 + 1 && /^FORD Stock List/.test(sent[f0].name), { fa, s: sent.slice(f0) });
  sent.length = 1;
  const b = JSON.parse(await sendStockList.invoke({ brand: 'Chevrolet' }, cfg));
  check('an unknown brand: the brands there are, nothing sent', !b.sent && Array.isArray(b.brandsThereAre) && sent.length === 1, b);
  const full = lists.fullFile();
  check('the complete file kept, under the portal file name', full && full.name === 'BIJWASAN_WAREHOUSE_Local_Stock_2026-11-28.csv' && fs.readFileSync(full.path, 'utf8').startsWith('part_no,part_name'), full);
  const sm = lists.summary();
  check('the dashboard summary: date, parts, brands biggest first', sm.date === '2026-11-28' && sm.full && sm.brands.length >= 2 && sm.brands[0].parts >= sm.brands[sm.brands.length - 1].parts, sm);
  check('the tool says it is not evidence for one part', /never use it, or anything it says, for a part.s stock, availability or MRP/.test(sendStockList.description) && /never this list/.test(a.note));
  const xl = JSON.parse(await sendStockList.invoke({ brand: 'Ford', excel: true }, cfg));
  const last = sent[sent.length - 1];
  check('asked in Excel: an .xlsx goes', xl.sent && /\.xlsx$/.test(last.name) && /\(Excel\)/.test(last.cap), { xl, last });
  const X = require('xlsx');
  const e = lists.excelOf('FORD');
  const aoa = X.utils.sheet_to_json(X.read(e.buffer, { type: 'buffer' }).Sheets[X.read(e.buffer, { type: 'buffer' }).SheetNames[0]], { header: 1 });
  check('the sheet: note on top, the header, the same parts as the PDF', /reference only/.test(aoa[1][0]) && aoa[3][0] === 'Part No.' && aoa.length - 4 === lists.pdfOf('FORD').parts && e.parts === lists.pdfOf('FORD').parts, aoa.slice(0, 6));
  check('the summary says which mail it came from', lists.summary().subject && 'mailAt' in lists.summary());
  check('every PDF says it is for reference only', /reference only/.test(lists.NOTE));
  // When it looks: 10:30 IST, every 5 minutes until the day's report, then the next day.
  lists._resetTry();
  check('the day report made: a light look for a corrected mail', (await lists.due(IST('2026-11-28T16:00:00'))) === 'rechecked');
  check('...not again within 30 minutes', (await lists.due(IST('2026-11-28T16:20:00'))) === 'have today');
  // A corrected mail the same day replaces the list.
  const before = lists.summary().builtAt;
  MAIL = 'mail1b';
  await new Promise((r) => setTimeout(r, 5));
  check('a newer mail of today replaces the list', (await lists.due(IST('2026-11-28T16:31:00'))) === 'rechecked' && lists.summary().builtAt !== before);
  MAIL = 'mail1';
  check('next day before 10:29: no look, yesterday list still there', (await lists.due(IST('2026-11-29T09:00:00'))) === 'not yet' && lists.brands().length > 0);
  check('10:29: yesterday list deleted, no look yet', (await lists.due(IST('2026-11-29T10:29:00'))) === 'not yet' && !lists.brands().length && !lists.fullFile() && lists.summary().date === null);
  const t = JSON.parse(await sendStockList.invoke({ brand: 'Ford' }, cfg));
  check('meanwhile the tool says it is not ready', !t.sent && /taiyaar nahi/.test(t.say || ''), t);
  const n0 = calls.length;
  check('10:31: looks', (await lists.due(IST('2026-11-29T10:31:00'))) === 'checked' && calls.length > n0);
  check('10:33: waits for the 5 minutes', (await lists.due(IST('2026-11-29T10:33:00'))) === 'waited');
  check('10:36: looks again (only yesterday mail there: not made)', (await lists.due(IST('2026-11-29T10:36:00'))) === 'checked' && !lists.brands().length);
  MAIL = 'mail2'; SUBJ = 'Cartrends Warehouse-wise Stock Report - 2026-11-29';
  check('10:41: the new mail is made', (await lists.due(IST('2026-11-29T10:41:00'))) === 'checked' && lists.pdfOf('MARUTI').date === '2026-11-29');
  check('after that: only the 30-minute light look', (await lists.due(IST('2026-11-29T10:47:00'))) === 'have today' && (await lists.due(IST('2026-11-29T23:00:00'))) === 'rechecked');
  check('tomorrow 10:30 it starts again', (await lists.due(IST('2026-11-30T10:30:00'))) === 'checked');

  // No list by 4 pm: the admins are told once, in plain words.
  const told = [];
  const abot = { transport: { sendText: async (to, text) => { told.push({ to, text }); return 'id'; } } };
  require('../src/config').adminNumbers.splice(0, 99, '919811100009');
  await lists.due(IST('2026-11-30T15:59:00'), abot);
  check('before 4 pm: nobody told', told.length === 0);
  await lists.due(IST('2026-11-30T16:01:00'), abot);
  check('at 4 pm: the admins told why, in plain words', told.length === 1 && told[0].to === '919811100009' && /Aaj \(30\/11\/2026\) ka stock list abhi tak nahi bana — aaj ka warehouse stock mail abhi tak nahi aaya/.test(told[0].text) && !/HTTP|skipped|null|undefined/.test(told[0].text), told);
  await lists.due(IST('2026-11-30T16:30:00'), abot);
  check('told once a day only', told.length === 1);

  // Everything at once: one Excel file; a flood of brands stops at six.
  MAIL = 'mail3'; SUBJ = 'Cartrends Warehouse-wise Stock Report - 2026-11-30';
  await lists.due(IST('2026-11-30T16:40:00'), abot);
  const s0 = sent.length;
  const all = JSON.parse(await sendStockList.invoke({ brand: 'all', all: true }, cfg));
  check('"sab brands ka stock": one Excel with every brand', all.sent && all.complete && sent.length === s0 + 1 && /^Complete Stock List/.test(sent[sent.length - 1].name) && /\.xlsx$/.test(sent[sent.length - 1].name), { all, last: sent[sent.length - 1] });
  const XL = require('xlsx');
  const fx = lists.fullExcel();
  const sheet = XL.utils.sheet_to_json(XL.read(fx.buffer, { type: 'buffer' }).Sheets.Stock, { header: 1 });
  check('the complete sheet: note, header with Brand, every part in stock', /reference only/.test(sheet[1][0]) && sheet[3][0] === 'Brand' && sheet.length - 4 === fx.parts && fx.parts === lists.summary().rows, { parts: fx.parts, rows: lists.summary().rows });
  const fcfg = { configurable: { bot, chatId: '919811100077@cloud' } };
  const names = lists.brands().map((x) => x.brand);
  let stopped = null;
  for (let i = 0; i < 8; i++) {
    const r = JSON.parse(await sendStockList.invoke({ brand: names[i % names.length] }, fcfg));
    if (r.tooMany) { stopped = i; break; }
  }
  check('after six brand lists in 10 minutes: the complete file is offered instead', stopped === 6, stopped);

  // The helper's stock ask: a request, never an answer.
  const gate = (body, x = {}) => lists.askedForList({ body, ...x });
  check('helper gate: his stock asks', gate('Mujhe hyundai ka stock bhej do excel mei') && gate('maruti ka stock list') && gate('sab brands ka stock bhejo'));
  check('helper gate: his answers stay answers', !gate('16510M65L10 stock nahi hai') && !gate('haan stock hai 5 pcs') && !gate('#839 stock list bhejo') && !gate('maruti ka stock list', { contextId: 'q1' }));
  const esc = require('../src/core/escalation');
  check('the escalation reader lets his stock ask through', (await esc.handleReply({ from: '919999492550', chatId: '919999492550@cloud', isGroup: false, body: 'Mujhe hyundai ka stock bhej do excel mei' })) === false);
  if (process.env.STOCK_CSV) {
    fs.mkdirSync(path.join(__dirname, '..', 'reports', 'stock-preview'), { recursive: true });
    for (const x of ['MARUTI', 'FORD', 'GENERAL MOTORS']) { const p = lists.pdfOf(x); if (p) fs.writeFileSync(path.join(__dirname, '..', 'reports', 'stock-preview', p.filename), p.buffer); }
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(D, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
