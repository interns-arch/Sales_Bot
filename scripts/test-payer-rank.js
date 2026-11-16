'use strict';
// Nirmal's "Auto pluse and hardware": his own #1830 Auto Pulse Upgrade And Repair comes first, not the first five
// of his "Auto ..." customers by account number (founder, 16 Nov).
process.env.DATA_DIR = require('path').join(require('os').tmpdir(), 'payer-rank-' + process.pid);
const gp = require('../src/core/groupPayment');
const am = require('../src/core/agentMap');
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
const P = '919588536736';
const names = { 125: 'Dayal Automotive Ct', 291: 'Krishna Auto Mobil', 405: 'Mubarak Auto Parts - Registered', 428: 'Nisha Automobiles', 496: 'Riddhi Siddhi Auto Parts', 556: 'Shiv Kripa Automobiles', 561: 'Shivam Auto Spares', 1823: 'Auto Defender', 1830: 'Auto Pulse Upgrade And Repair', 1924: 'Banagal Auto Parts' };
const byAccount = {};
for (const [id, name] of Object.entries(names)) byAccount[id] = { id: Number(id), name, agent: 'Nirmal', agentPhone: P };
byAccount[1829] = { id: 1829, name: 'Auto Pulse', agent: 'Ronak', agentPhone: '919217030415' };
am.load = () => ({ byAccount });

const a = gp.matchForAgent('Auto pluse and hardware', P, 'Nirmal');
ok(a.options[0] && a.options[0].id === 1830, '"Auto pluse and hardware" -> #1830 first (got ' + (a.options[0] && a.options[0].id) + ')');
ok(a.options.length <= 5, 'still at most five');
const b = gp.matchForAgent('Auto pluse and upgrade', P, 'Nirmal');
ok(b.options[0] && b.options[0].id === 1830, '"Auto pluse and upgrade" -> #1830 first');
ok(!b.options.some((o) => o.id === 1829), 'another agent\'s Auto Pulse is not in his list');
const c = gp.matchForAgent('Auto Pulse Upgrade And Repair', P, 'Nirmal');
ok(c.exact && c.exact.id === 1830, 'the whole name is that one customer');
ok(gp.sameName('Auto pluse', 'Auto Pulse'), 'two swapped letters are one slip');
ok(!gp.sameName('Auto Defender', 'Auto Pulse'), 'a different name is still different');
const d = gp.matchForAgent('Shivam auto', P, 'Nirmal');
ok((d.exact && d.exact.id === 561) || (d.options[0] && d.options[0].id === 561), 'Shivam auto -> #561 first');
require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
console.log(fail ? fail + ' FAILED' : 'all passed');
process.exit(fail ? 1 : 0);
