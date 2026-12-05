// A staff photo list: each line searched by its part number alone, a line in words by what it means (5 Dec, live:
// Ronak, Shree Radhey Motors "46201M67L01 - 2pc." not found; Gautam Moters "Wagnor 69R staring Asb" not found).
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'pls-'));
const ai = require('../src/core/ai');
const salesOrder = require('../src/core/salesOrder');
const listJob = require('../src/core/listJob');
const media = require('../src/pipeline/media');
let fails = 0;
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' -> ' + JSON.stringify(got))); if (!ok) fails++; };
salesOrder.isSalesPerson = () => true;
salesOrder.activeCustomer = () => ({ buyerId: 'B1', name: 'Gautam Moters' });
let got = null;
listJob.start = (bot, job) => { got = job; return {}; };
const raw = [
  { item: '46201 M 67L01 - 2pc.', qty: 2 },
  { item: '48500M70T00 - 1pc St. ASSY.', qty: 1 },
  { item: 'Wagnor 69R staring Asb', qty: 1, means: '  WagonR 69R   steering assembly ' },
  { item: 'Wagnor K siriz chimta', qty: 1 },
  { item: '17930M83K00', qty: 5 },
];
const lines = ai._internals.sanitizeOrderLines(raw, null);
check('means kept and tidied by the line cleaner', lines[2].means === 'WagonR 69R steering assembly', lines[2]);
(async () => {
  const said = [];
  const ok = await media._staffList({ key: 'customer' }, { chatId: '91999@cloud', from: '91999', isGroup: false }, lines, async (x) => said.push(x), (en, hi) => hi, 'the photo');
  const texts = got && got.list.map((x) => x.text);
  check('taken by the list run', ok === true && got, ok);
  check('part number with "- 2pc." searched as the number alone', texts && texts[0] === '46201M67L01' && got.list[0].qty === 2, texts);
  check('"- 1pc St. ASSY." dropped from the number', texts && texts[1] === '48500M70T00', texts);
  check('a line in words searched by what it means', texts && texts[2] === 'WagonR 69R steering assembly', texts);
  check('no meaning given: searched as written', texts && texts[3] === 'Wagnor K siriz chimta', texts);
  check('plain part number unchanged', texts && texts[4] === '17930M83K00' && got.list[4].qty === 5, texts);
  check('prompt asks for "means"', /"means"/.test(require('fs').readFileSync(require.resolve('../src/core/ai'), 'utf8')));
  console.log(fails ? `${fails} FAILED` : 'all passed');
  process.exit(fails ? 1 : 0);
})();
