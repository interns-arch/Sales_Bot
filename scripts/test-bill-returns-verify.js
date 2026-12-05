// A return alert goes out only when a second look sees the return word again (founder, 5 Dec, ATUL TRADING CO:
// ticks and a circled "Box-3" were read as "R/T" on all 4 lines). Gemini stubbed: no real call.
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'brv-'));
const config = require('../src/config');
config.gemini.apiKey = config.gemini.apiKey || 'test-key';
const ai = require('../src/core/ai');
const B = require('../src/core/billReturns');
let fails = 0;
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' -> ' + JSON.stringify(got))); if (!ok) fails++; };
const first = { marked: true, wholeBill: false, invoiceNo: 'CT-DL-26-27/4984', customer: 'ATUL TRADING CO', lines: [
  { sr: 1, partNo: 'A1', name: 'LAMP', qty: 1, written: 'R/T' }, { sr: 2, partNo: 'B2', name: 'GRILL', qty: 1, written: 'R/T' },
  { sr: 3, partNo: 'C3', name: 'MIRROR', qty: 2, written: 'R/T' }, { sr: 4, partNo: 'D4', name: 'BUMPER', qty: 1, written: 'R/T' }] };
let second, calls;
ai.geminiJson = async (sys, user) => { calls.push(user[0].text); if (calls.length === 1) return first; if (second instanceof Error) throw second; return second; };
(async () => {
  calls = []; second = { wholeBill: false, lines: [1, 2, 3, 4].map((n) => ({ n, returned: false, seen: n === 3 ? 'Box-3' : 'tick' })) };
  let r = await B.read(Buffer.from('x'), 'image/jpeg');
  check('ATUL: second look sees no return word -> not marked, nobody told', r && r.marked === false && r.lines.length === 0, r);
  check('second look asks about the 4 lines found', calls.length === 2 && /1\. A1/.test(calls[1]) && /4\. D4/.test(calls[1]), calls[1]);
  calls = []; second = { wholeBill: false, lines: [{ n: 1, returned: false }, { n: 2, returned: true, seen: 'Return' }] };
  r = await B.read(Buffer.from('x'), 'image/jpeg');
  check('one real return: only that line kept', r && r.marked && r.lines.length === 1 && r.lines[0].partNo === 'B2', r);
  calls = []; second = new Error('timeout');
  r = await B.read(Buffer.from('x'), 'image/jpeg');
  check('second look fails: not read (retried later), never told on the first read alone', r === null, r);
  calls = []; second = { wholeBill: false, lines: 'junk' };
  r = await B.read(Buffer.from('x'), 'image/jpeg');
  check('garbled second answer: nothing kept', r && r.marked === false, r);
  console.log(fails ? `${fails} FAILED` : 'all passed');
  process.exit(fails ? 1 : 0);
})();
