'use strict';
// A bill PDF's parts are kept, not searched; asked about later, parts_from_pdf runs its real lines (founder, 28 Nov;
// live, Shubham Maurya's "MGP 27-11.pdf": 117 lines read, then thrown away, and made-up part numbers searched).
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-bill-pdf-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const ai = require('../src/core/ai');
const documents = require('../src/core/documents');
const billPdf = require('../src/core/billPdf');
const listJob = require('../src/core/listJob');
const incoming = require('../src/agent/incoming');

let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };

const parts = Array.from({ length: 40 }, (_, i) => ({ partNo: `1378${String(i).padStart(2, '0')}M68P00`, description: 'Air Filter', qty: (i % 3) + 1 }));
let kind = 'our_paperwork';
ai.modelAvailable = () => true;
ai._model = async () => ({ kind, lines: parts, buyer: null, summary: 'an invoice' });

(async () => {
  const doc = { how: 'text', text: 'TAX INVOICE ... lots of parts', tables: [] };
  const bill = await documents.orderLinesFrom(doc, 'MGP 27-11.pdf');
  check('a bill: nothing to search now', Array.isArray(bill) && bill.length === 0, bill);
  check('...but its 40 lines ride along', bill.billLines && bill.billLines.length === 40, bill.billLines && bill.billLines.length);

  kind = 'order';
  const order = await documents.orderLinesFrom(doc, 'list.pdf');
  check('a plain parts list: searched at once, as before', order.length === 40 && !order.billLines, order.length);

  const chat = '917355374975@cloud';
  billPdf.remember(chat, { fileName: 'MGP 27-11.pdf', lines: bill.billLines, kind: 'our_paperwork' });
  billPdf._reset(); // read back from disk, as after a restart
  const h = billPdf.get(chat);
  check('kept per chat, survives a restart', h && h.lines.length === 40 && h.fileName === 'MGP 27-11.pdf', h);
  check('another chat has none', billPdf.get('919999999999@cloud') === null);

  const cfg = billPdf.configWithPdf({ configurable: { chatId: chat, message: { id: 'w9', body: 'is pdf ko padho isme jitne bhi parts hai unka order karna hai mujhe' } } }, h);
  const read = listJob.readList(cfg.configurable.message.body, []);
  const nums = read.items.map((x) => x.text);
  check('take_list reads every real line of the PDF, quantities kept', read.items.length === 40 && nums[0] === '137800M68P00'.replace('137800', '137800') && read.items[1].qty === 2, read.items.slice(0, 3));
  check('no made-up number in it', nums.every((n) => parts.some((p) => p.partNo === n)), nums.filter((n) => !parts.some((p) => p.partNo === n)));

  const note = incoming.envelope ? null : null;
  const said = require('../src/agent/incoming');
  const text = said.forAgent({ chatId: chat, from: '917355374975', body: '' }, { attachment: { kind: 'document', fileName: 'MGP 27-11.pdf', lines: [], billParts: 40 } });
  check('the agent is told: a bill, do not check until asked, then parts_from_pdf', /bill \/ invoice with 40 part line/.test(text) && /parts_from_pdf/.test(text), text.slice(-300));

  const staffTools = require('../src/agent/tools/staffOrders').TOOLS.map((x) => x.name);
  const custTools = require('../src/agent/index');
  check('staff agent has parts_from_pdf', staffTools.includes('parts_from_pdf'));
  const wf = require('../src/agent/tools/workflows');
  const none = JSON.parse(await wf.partsFromPdf.invoke({}, { configurable: { chatId: '919999999999@cloud' } }));
  check('nothing kept: says so, and never writes numbers itself', none.started === false && /NEVER write part numbers/.test(none.note), none);

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
