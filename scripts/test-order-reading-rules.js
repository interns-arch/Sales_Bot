// The team's Order Reading Rules (founder, 5 Dec) reach the photo reader and both assistants; their spellings are in
// the word table the catalogue search uses (Ronak's Gautam Moters photo: 8 handwritten lines, none found).
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'orr-'));
const fs = require('fs');
const w = require('../src/core/partWords');
const { RULES } = require('../src/core/orderReading');
let fails = 0;
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' -> ' + JSON.stringify(got))); if (!ok) fails++; };
const cases = {
  'Wagnor 69R staring Asb': 'wagon r 69r steering assembly',
  'Wagnor K siriz chimta': 'wagon r k series suspension arm',
  'Wagnor K siriz monting': 'wagon r k series mounting',
  'cluch set 72R': 'clutch set 72r',
  'Brizza dispad': 'brezza pad',
  'Eritqa disped': 'ertiga pad',
  'Dzeir mirror': 'dzire mirror',
  // "Order Reading Guide — Parts & Lubricants" (founder, 5 Dec).
  'heater pipe 74L': 'heater hose 74l',
  '72R jumping rod bush': '72r stabilizer bush',
  'fire cylinder': 'fire stopper',
  'Ec star 1 peti': 'ecstar 1 peti',
  'diki latch': 'back door latch',
};
for (const [a, b] of Object.entries(cases)) check(`"${a}" -> "${b}"`, w.inCatalogueWords(a) === b, w.inCatalogueWords(a));
check('69R is read as model code M69R', w.modelCodeIn('Wagnor 69R staring Asb') === 'M69R', w.modelCodeIn('Wagnor 69R staring Asb'));
check('old words unchanged: dikki ka shocker', w.inCatalogueWords('dikki ka shocker') === 'back door ka absorber', w.inCatalogueWords('dikki ka shocker'));
for (const k of ['69R = M69R', 'chimta = suspension arm', 'NOT a part number', 'clutch plate + pressure plate', 'ARVM001595', 'NEVER change the model code', '48500M74L', '13780 air filter', '17871', 'Vendor change A0→A1', 'never for Hyundai', '5W40', 'NO fixed box size', '16510M65L10 box = 50', 'CTCOOLBLUE1L', 'Plain "clutch" = clutch plate only', 'NO part takes its part from the lines just before it', 'ARVM001595 LH ×20']) check('rules say: ' + k, RULES.includes(k));
const src = (p) => fs.readFileSync(require.resolve(p), 'utf8');
check('photo reader gets the rules', /orderReading'\)\.RULES/.test(src('../src/core/ai')));
check('staff assistant gets the rules', /orderReading'\)\.RULES/.test(src('../src/agent/staff')));
check("customers' agent gets the rules", /orderReading'\)\.RULES/.test(src('../src/agent/index')));
const ai = require('../src/core/ai');
check('ai.js still loads', typeof ai.parseOrderImage === 'function');
// 7 Dec, live: Ronak's handwritten list came back with every "item" empty and the name only in "means" — all six dropped.
(async () => {
  ai._setModel(async () => ({ doc: 'order', plate: '', lines: [
    { item: '', qty: 5, means: 'Thar fender cladding' },
    { item: '', qty: 20, means: 'WagonR side mirror' },
    { item: 'Scorpio N Cladding', qty: 4, means: 'Scorpio N cladding' },
    { item: '', qty: 2 },
  ] }));
  const got = await ai.parseOrderImage(Buffer.from('x').toString('base64'), 'image/jpeg');
  ai._setModel(null);
  const items = (got || []).map((l) => l.item + ' x' + l.qty);
  check('a line with only "means" is kept, its meaning as the item', items.includes('Thar fender cladding x5') && items.includes('WagonR side mirror x20'), items);
  check('a line with what was written keeps it', items.includes('Scorpio N Cladding x4'), items);
  check('a line with neither is still dropped', items.length === 3, items);
  console.log(fails ? `${fails} FAILED` : 'all passed');
  process.exit(fails ? 1 : 0);
})();
