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
global.fetch = async (url) => {
  url = String(url);
  calls.push(url);
  if (/oauth2/.test(url)) return { ok: true, json: async () => ({ access_token: 'a', expires_in: 3600 }) };
  if (/\/messages\?/.test(url)) return { ok: true, json: async () => ({ messages: [{ id: 'mail1' }] }) };
  if (/\/attachments\//.test(url)) return { ok: true, json: async () => ({ data: b64(csv) }) };
  if (/\/messages\/mail1/.test(url)) return { ok: true, json: async () => ({ payload: { headers: [{ name: 'Subject', value: 'Cartrends Warehouse-wise Stock Report - 2026-11-28' }], parts: [{ mimeType: 'text/plain', body: { data: b64('report') } }, { filename: 'BIJWASAN_WAREHOUSE_Local_Stock_2026-11-28.csv', body: { attachmentId: 'att1' } }] } }) };
  return { ok: false, status: 404, text: async () => 'no' };
};
const lists = require('../src/core/stockLists');
const { sendStockList } = require('../src/agent/tools/stockList');
(async () => {
  const rows = lists.parseCsv(SAMPLE);
  check('CSV with a quoted comma read right', rows[0].part_name.includes('THAR, BOLERO') && rows[0].mrp === '269.00' && rows.length === 5, rows[0]);
  const t0 = Date.now();
  const r = await lists.check();
  check('the mail is found, its CSV read, PDFs made', r.built && r.brands >= 2, r);
  console.log('       built', r.brands, 'brands from', r.rows, 'parts in', Date.now() - t0, 'ms');
  check('the query names the warehouse sender', decodeURIComponent(calls.find((u) => /\/messages\?/.test(u))).includes('from:akwtourer@gmail.com'));
  check('the same mail again: nothing rebuilt', (await lists.check()).skipped === 'already made');
  if (!process.env.STOCK_CSV) check('a part with no stock is left out', lists.brands().find((b) => b.brand === 'FORD').parts === 1);
  check('"maruti" -> MARUTI and MARUTI ACCESSORIES', JSON.stringify(lists.match('maruti')) === JSON.stringify(['MARUTI', 'MARUTI ACCESSORIES']), lists.match('maruti'));
  const pdf = lists.pdfOf('MARUTI');
  check('a real PDF with a caption', pdf && pdf.buffer.slice(0, 4).toString() === '%PDF' && /MARUTI stock list — Bijwasan Warehouse, 28\/11\/2026/.test(pdf.caption), pdf && pdf.caption);
  const sent = [];
  const bot = { transport: { sendDocument: async (to, buf, name, mime, cap) => { sent.push({ to, name, cap, bytes: buf.length }); return 'id'; } } };
  const cfg = { configurable: { bot, chatId: '919811100000@cloud' } };
  const a = JSON.parse(await sendStockList.invoke({ brand: 'Ford' }, cfg));
  check('the tool sends Ford\'s PDF to the chat', a.sent && sent.length === 1 && sent[0].to === '919811100000@cloud' && /^FORD Stock List/.test(sent[0].name), { a, sent });
  const b = JSON.parse(await sendStockList.invoke({ brand: 'Chevrolet' }, cfg));
  check('an unknown brand: the brands there are, nothing sent', !b.sent && Array.isArray(b.brandsThereAre) && sent.length === 1, b);
  if (process.env.STOCK_CSV) {
    fs.mkdirSync(path.join(__dirname, '..', 'reports', 'stock-preview'), { recursive: true });
    for (const x of ['MARUTI', 'FORD', 'GENERAL MOTORS']) { const p = lists.pdfOf(x); if (p) fs.writeFileSync(path.join(__dirname, '..', 'reports', 'stock-preview', p.filename), p.buffer); }
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(D, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
