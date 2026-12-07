'use strict';
// A short part number with a look-alike read wrong (founder, 7 Dec; live, NOIDA BODY PARTS: "71712MS5T" from a photo
// list — the S is a 5 and the last two characters were not written — was "not found").
const path = require('path');
const os = require('os');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-lookalike-stem-' + process.pid);
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WA_CLOUD_TOKEN']) process.env[k] = '';
const parts = require('../src/core/parts');
const availability = require('../src/core/availability');
const knowledge = require('../src/core/knowledge');
let fail = 0;
const check = (n, ok, x) => { console.log((ok ? '  ok   ' : '  FAIL ') + n + (ok || x === undefined ? '' : ' ' + JSON.stringify(x))); if (!ok) fail++; };
const CAT = ['71712M55T00', '71712M55T10', '71721M55T00', '57611M56R00', '71711M55R00'];
const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
parts.enabled = () => true;
parts.find = async () => null;
parts.nearNumbers = async () => [];
parts.family = async (stem) => CAT.filter((p) => p.startsWith(norm(stem))).map((partNo) => ({ partNo, name: 'Bumper part' }));
availability.byName = async () => ({ top: [] });
knowledge.lookupAlias = () => null;
knowledge.notCarried = () => null;
const { _ourSources: ourSources } = require('../src/core/partHunt');
(async () => {
  const a = await ourSources('71712MS5T');
  check('"71712MS5T": the numbers starting 71712M55T are offered', a.confidence === 'medium' && a.candidates.map((c) => c.partNo).join() === '71712M55T00,71712M55T10', a);
  const b = await ourSources('71711MS5R');
  check('"71711MS5R": one number, offered to choose, never auto-picked', b.confidence === 'medium' && b.candidates.length === 1 && b.candidates[0].partNo === '71711M55R00', b);
  const c = await ourSources('71799MS5T');
  check('nothing starts so: not found, as before', c.confidence === 'none', c);
  const d = await ourSources('71712M55T');
  check('no look-alike letter after the M: this path is not used', d.confidence === 'none', d);
  console.log(fail ? fail + ' failed' : 'all passed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
