#!/usr/bin/env node
'use strict';
// A return written on the signed bill reaches the people set under Approvals › Returns (core/billReturns, 23 Nov).
// No real Gemini, portal or WhatsApp: the reader, the portal and the sender are stand-ins.
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'billret-'));
Object.assign(process.env, { DATA_DIR: scratch, SHARED_DIR: scratch, DEALER_PORTAL_BASE_URL: '', GEMINI_API_KEY: 'test-key-not-used', DATABASE_URL: '', WHATSAPP_ACCESS_TOKEN: '', WHAPI_TOKEN: '', RETURN_NOTIFY_NUMBERS: '', FYI_NUMBERS: '' });

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : '')); }
};

const R = require('../src/core/approvalRoutes');
const portal = require('../src/integrations/dealerPortal');
const ai = require('../src/core/ai');
const parts = require('../src/core/parts');
const agentMod = require('../src/core/customerAgent');
const escalation = require('../src/core/escalation');
const B = require('../src/core/billReturns');

let pods = 0;
portal.podFor = async () => { pods++; return { found: true, buffer: Buffer.from('%PDF-1.4 fake'), mime: 'application/pdf', invoiceNo: 'CT-DL-26-27/4681' }; };
portal.accountIdForDealer = async () => 7001;
let reads = 0;
let answer = { marked: true, wholeBill: false, lines: [{ sr: 1, partNo: '1703AW500011N', name: 'TAIL LAMP KUV100 RH REAR', qty: 1, written: 'Return' }], invoiceNo: 'CT-DL-26-27/4681', customer: 'Noida Body Parts' };
ai.geminiJson = async (sys, user) => { reads++; check('the bill goes to the reader as a PDF', user[1] && user[1].source && user[1].source.media_type === 'application/pdf'); if (/A first reading said/.test(user[0].text)) return { wholeBill: !!answer.wholeBill, lines: (answer.lines || []).map((l, i) => ({ n: i + 1, returned: true, seen: l.written })) }; return answer; };
parts.brandsOf = async () => new Map([['1703AW500011N', 'MAHINDRA']]);
agentMod.agentFor = async () => ({ phone: '919810000001', name: 'Mukesh' });
escalation.windowOpen = (p) => String(p).endsWith('0000003');

const sent = [];
const bot = { transport: {
  sendText: async (to, t) => { sent.push({ to, kind: 'text', t }); return 'id'; },
  sendTemplate: async (to) => { sent.push({ to, kind: 'template' }); return 'id'; },
  sendDocument: async (to, buf, file) => { sent.push({ to, kind: 'doc', file }); return 'id'; },
  sendDocumentTemplate: async (to, tpl, lang, buf, file, body) => { sent.push({ to, kind: 'doctemplate', tpl, file, body }); return 'id'; },
} };
const ev = (n, extra = {}) => ({ so: String(n), podOrder: String(n), podId: 'P' + n, customer: 'Noida Body Parts', dealerId: 9054, at: new Date().toISOString(), ...extra });

(async () => {
  // Nobody set: the bill is not even read.
  check('nobody set: not read', (await B.check(bot, ev(1))) === 0 && reads === 0 && pods === 0, { reads, pods });

  const tree = R.all();
  tree.return_parts.notify = { '919810000002': 'Store head' };
  tree.return_parts.subs = {
    mahindra: { name: 'Mahindra returns', brands: ['mahindra'], agents: [], notify: { '919810000003': 'Mahindra desk' }, approvers: {} },
    maruti: { name: 'Maruti returns', brands: ['MARUTI'], agents: [], notify: { '919810000004': 'Maruti desk' }, approvers: {} },
    mukesh: { name: "Mukesh's customers", brands: [], agents: ['919810000001'], notify: { '919810000005': 'Mukesh lead' }, approvers: {} },
    empty: { name: 'Nothing named', brands: [], agents: [], notify: { '919810000006': 'Nobody' }, approvers: {} },
  };
  const saved = R.save({ categories: tree });
  check('saved with no approver (notification only)', saved.ok, saved.error);
  check('brands kept, upper case', JSON.stringify(R.all().return_parts.subs.mahindra.brands) === '["MAHINDRA"]', R.all().return_parts.subs.mahindra);

  const who = Object.keys(R.returnRecipients({ agent: '919810000001', brands: ['MAHINDRA'] })).sort();
  check('recipients: category + brand sub + agent sub, not others', JSON.stringify(who) === JSON.stringify(['919810000002', '919810000003', '919810000005']), who);

  const told = await B.check(bot, ev(2));
  check('return marked: three told', told === 3, told);
  const texts = sent.filter((x) => x.kind === 'text');
  check('the notice names the part, bill and customer', texts.length && /1703AW500011N/.test(texts[0].t) && /CT-DL-26-27\/4681/.test(texts[0].t) && /Noida Body Parts/.test(texts[0].t), texts[0] && texts[0].t);
  check('outside 24 h: the words as a template', sent.some((x) => x.to === '919810000002' && x.kind === 'template') && !sent.some((x) => x.to === '919810000002' && x.kind === 'doc'));
  const dt = sent.find((x) => x.to === '919810000002' && x.kind === 'doctemplate');
  check('outside 24 h: the signed bill in the invoice_pdf template', dt && dt.tpl === 'invoice_pdf' && /CT-DL-26-27\/4681 \(signed, return marked\)/.test(dt.body[0]) && /2 - Noida Body Parts/.test(dt.body[1]), dt);
  const doc = sent.find((x) => x.kind === 'doc');
  check('the signed bill file names the customer', doc && doc.file === 'Signed bill CT-DL-26-27-4681 - Noida Body Parts.pdf', doc && doc.file);
  check('inside 24 h: no file template', !sent.some((x) => x.to === '919810000003' && x.kind === 'doctemplate'));
  check('inside 24 h: the words and the signed bill', sent.some((x) => x.to === '919810000003' && x.kind === 'text') && sent.some((x) => x.to === '919810000003' && x.kind === 'doc'));
  check('not the Maruti desk, not the empty sub', !sent.some((x) => ['919810000004', '919810000006'].includes(x.to)));

  const before = reads;
  check('the same bill is read once', (await B.check(bot, ev(2))) === 0 && reads === before);

  answer = { marked: false, lines: [] };
  sent.length = 0;
  check('no return marked: nobody told', (await B.check(bot, ev(3))) === 0 && !sent.length);

  const old = reads;
  check('a bill uploaded 4 days ago is not read', (await B.check(bot, ev(4, { at: new Date(Date.now() - 4 * 864e5).toISOString() }))) === 0 && reads === old);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('ERROR', e); process.exit(1); });
