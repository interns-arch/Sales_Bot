'use strict';
// A list of damaged / short / extra parts with one MRP line is not one MRP report, and a customer never hears our
// staff's names for the MRP team (founder, 5 Dec; live, Motorrific: MRP-0008 for "part CT-DL-26-27").
const fs = require('fs');
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL']) process.env[k] = '';
const mrp = require('../src/core/mrpIssues');
let fail = 0;
const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fail++; };
ok(mrp.looksLikeReport('16510M65L10 ka MRP galat hai, box pe 445 hai'), 'one-line MRP report: still a report');
ok(mrp.looksLikeReport('16510M65L10\nMRP galat hai'), 'two lines: still a report');
const vimit = ['CT-DL-26-27/4945\tDamaged\tT97690762\t1', 'CT-DL-26-27/4978\tDamaged\t83841M56R00\t1', 'CT-DL-26-27/4959\tShort\t55210M79G10\t3', 'CT-DL-26-27/4969\tMRP Mismatch / Label Issue\t48810M67L00\t1'].join('\n');
ok(!mrp.looksLikeReport(vimit), 'the damaged / short / MRP list: not one MRP report');
ok(!mrp.looksLikeReport(vimit.replace(/\n/g, '\r\n')), 'the same list with CRLF line ends');
const src = fs.readFileSync(require.resolve('../src/bots/customerBot'), 'utf8');
ok(/const names = staff && !theirGroup \? mrpIssues\.team\(\)/.test(src) && /'Hamari MRP team'/.test(src), 'customers (and staff in a customer group) hear "MRP team", staff the names');
console.log(fail ? `❌ ${fail} FAILED` : 'all passed');
process.exit(fail ? 1 : 0);
