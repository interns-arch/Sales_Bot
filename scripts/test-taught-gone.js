'use strict';
// A taught code the portal no longer knows never leads; the wiper range moves to CTWIPER (founder, 14 Nov).
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-taught-gone-' + process.pid);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL']) process.env[k] = '';
const store = require('../src/store');
const knowledge = require('../src/core/knowledge');
const portal = require('../src/integrations/dealerPortal');

let pass = 0,
  fail = 0;
const check = (n, ok, extra) => {
  if (ok) {
    pass++;
    console.log('  ok   ' + n);
  } else {
    fail++;
    console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500));
  }
};

(async () => {
  // The range as it was taught on 23 Sep, and an alias typed with the old code.
  const st = store.load();
  st.knowledge = {
    aliases: { 'ctwbsi26p 16 inch': { partNo: 'CTWBSI26P-16 Inch', source: 'founder' }, 'wiper bottel': { partNo: '38450M72R00', source: 'historical_chat' } },
    notes: [],
    families: [
      { id: 'FAM-1', subject: 'Wiper Blade for Cartrends', words: ['wiper', 'blade', 'cartrend'], variants: [{ key: '22', label: '22 inch', partNo: 'CTWBSI26P-22INCH', match: [] }, { key: '16', label: '16 inch', partNo: 'CTWBSI26P-16 Inch', match: [] }] },
      { id: 'FAM-2', subject: 'fan assy', words: ['fan', 'assy'], variants: [{ key: 'wagonr', partNo: '17100M69R00', match: ['wagonr'] }] },
    ],
  };
  store.save();
  const n = knowledge.migrateRetiredCodes();
  const b = store.load().knowledge;
  check('the wiper range and the old-code alias move to CTWIPER', n === 3 && b.families[0].variants[0].partNo === 'CTWIPER22INCH' && b.families[0].variants[1].partNo === 'CTWIPER16INCH' && b.aliases['ctwbsi26p 16 inch'].partNo === 'CTWIPER16INCH', { n, f: b.families[0].variants, a: b.aliases });
  check('other teachings are left as they are', b.aliases['wiper bottel'].partNo === '38450M72R00' && b.families[1].variants[0].partNo === '17100M69R00');
  check('it runs once', knowledge.migrateRetiredCodes() === 0);

  // The guard: the portal answers, and has no part by the taught number.
  const hunt = require('../src/core/partHunt');
  const src = fs.readFileSync(path.join(__dirname, '../src/core/partHunt.js'), 'utf8');
  check('the guard sits before the taught answer is returned', /if \(!mine && \(await taughtGone\(taught\)\)\)/.test(src));
  const real = { enabled: portal.enabled, mock: Object.getOwnPropertyDescriptor(portal, 'isMock'), search: portal.searchByName };
  portal.enabled = () => true;
  Object.defineProperty(portal, 'isMock', { get: () => false, configurable: true });
  const gone = hunt._taughtGone || null;
  if (gone) {
    portal.searchByName = async () => ({ total: 0, top: [] });
    check('a code the portal does not have is gone', (await gone('CTWBSI26P-22INCH')) === true);
    portal.searchByName = async () => ({ total: 1, top: [{ partNo: 'CTWIPER22INCH' }] });
    check('a code the portal has is not', (await gone('CTWIPER22INCH')) === false);
    portal.searchByName = async () => ({ total: 0, top: [], error: 'timeout' });
    check('a portal that does not answer keeps the lesson', (await gone('CTWBSI26P-22INCH')) === false);
    portal.searchByName = async () => {
      throw new Error('down');
    };
    check('a portal that throws keeps the lesson', (await gone('CTWBSI26P-22INCH')) === false);
  } else check('taughtGone is exported for tests', false);
  portal.enabled = real.enabled;
  if (real.mock) Object.defineProperty(portal, 'isMock', real.mock);
  portal.searchByName = real.search;

  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
