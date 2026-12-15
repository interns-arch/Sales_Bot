#!/usr/bin/env node
'use strict';
// INVENTORY INTELLIGENCE M1 — part keys, aliases, switches. Pure functions and
// a fake query function. No database, portal, WhatsApp or model.
//
//   npm run test:inv-parts
for (const k of ['DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WHAPI_TOKEN']) process.env[k] = '';
global.fetch = async () => {
  throw new Error('nothing leaves this test');
};

const P = require('../src/core/inventoryIntelligence/parts');
const C = require('../src/core/inventoryIntelligence/config');

let failures = 0;
const check = (name, ok, got) => {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (got !== undefined ? '  got: ' + JSON.stringify(got) : ''));
  }
};

(async () => {
  console.log('part keys');
  check('spaces, dashes, case → one key', P.partKey(' ct-wb 0012 ') === 'CTWB0012', P.partKey(' ct-wb 0012 '));
  check('same key as core/inquiries', P.partKey('arvm001595/96') === 'ARVM00159596');
  check('too short → null', P.partKey('A1') === null);
  check('catalogue code without digits kept (FLB HONDA)', P.partKey('FLB HONDA') === 'FLBHONDA');
  check('empty / null → null', P.partKey('') === null && P.partKey(null) === null && P.partKey(undefined) === null);
  check('number input works', P.partKey(13780) === '13780');
  check('look-alikes stay apart', P.partKey('55810MS0500') !== P.partKey('55810M55T00'));
  check('display keeps the dash', P.displayNo('  ct-wb   0012 ') === 'CT-WB 0012');

  console.log('aliases');
  const al = new Map([['OLD1', 'MID1'], ['MID1', 'NEW1']]);
  const r = P.resolve('old-1', al);
  check('chain followed to the newest', r.key === 'NEW1' && r.via.join() === 'OLD1,MID1', r);
  check('no alias → itself', P.resolve('NEW1', al).key === 'NEW1');
  check('plain object accepted', P.resolve('OLD1', { OLD1: 'NEW1' }).key === 'NEW1');
  const loop = P.resolve('AA11', new Map([['AA11', 'BB22'], ['BB22', 'AA11']]));
  check('loop stops and is flagged', loop.loop === true && loop.key === 'BB22', loop);
  check('alias to itself refused', P.checkAlias('x-100', 'X100', al).ok === false);
  check('alias that would loop refused', P.checkAlias('NEW1', 'OLD1', al).reason === 'would make a loop', P.checkAlias('NEW1', 'OLD1', al));
  const ok = P.checkAlias('SUP-9', 'OLD1', al);
  check('alias points at the newest part', ok.ok && ok.alias_key === 'SUP9' && ok.part_key === 'NEW1', ok);
  check('too short refused', P.checkAlias('ab', 'NEW1', al).ok === false);

  console.log('merging sightings');
  const a = P.mergePart(null, { partNo: 'ct-wb 0012', name: 'Wiper blade', brand: 'ct', at: '2026-11-01' });
  check('new row', a.part_key === 'CTWB0012' && a.brand === 'CT' && a.name === 'Wiper blade');
  const b = P.mergePart(a, { partNo: 'CTWB0012', at: '2026-12-01' });
  check('missing name does not wipe it', b.name === 'Wiper blade' && b.brand === 'CT', b);
  check('last seen moves later', b.last_seen_at.toISOString().startsWith('2026-12-01'));
  const c = P.mergePart(b, { partNo: 'CTWB0012', name: 'Old name', at: '2026-10-01' });
  check('older sighting: first seen earlier, name kept', c.first_seen_at.toISOString().startsWith('2026-10-01') && c.name === 'Wiper blade', c);
  let threw = false;
  try {
    P.mergePart(a, { partNo: 'OTHER99' });
  } catch {
    threw = true;
  }
  check('different part refused', threw);
  check('bad number leaves row unchanged', P.mergePart(a, { partNo: '' }) === a);

  console.log('repository (fake query)');
  const calls = [];
  const fake = async (sql, params) => {
    calls.push({ sql, params });
    if (/FROM inv_part_aliases/.test(sql)) return { rows: [{ alias_key: 'OLD1', part_key: 'NEW1' }] };
    return { rows: [], rowCount: 1 };
  };
  const repo = P.createRepo(fake);
  check('notePart returns key', (await repo.notePart({ partNo: 'ct-wb 0012', brand: 'ct' })) === 'CTWB0012');
  check('notePart params', calls[0].params[0] === 'CTWB0012' && calls[0].params[1] === 'CT-WB 0012' && calls[0].params[3] === 'CT', calls[0].params);
  check('notePart skips too-short numbers', (await repo.notePart({ partNo: 'b-1' })) === null && calls.length === 1);
  const added = await repo.addAlias({ aliasNo: 'SUP-9', partNo: 'OLD1', source: 'manual', by: 'test' });
  const ins = calls.find((x) => /INSERT INTO inv_part_aliases/.test(x.sql));
  check('alias saved against newest part', added.ok && ins && ins.params[0] === 'SUP9' && ins.params[1] === 'NEW1', ins && ins.params);
  const bad = await repo.addAlias({ aliasNo: 'NEW1', partNo: 'OLD1', source: 'manual' });
  check('looping alias not written', bad.ok === false && calls.filter((x) => /INSERT INTO inv_part_aliases/.test(x.sql)).length === 1);
  let noSource = false;
  try {
    await repo.addAlias({ aliasNo: 'Z100', partNo: 'NEW1' });
  } catch {
    noSource = true;
  }
  check('alias needs a source', noSource);

  console.log('switches');
  const saved = { ...process.env };
  for (const k of ['INVENTORY_INTELLIGENCE_ENABLED', 'INVENTORY_DEMAND_CAPTURE_ENABLED', 'INVENTORY_DASHBOARD_ENABLED']) delete process.env[k];
  check('all off by default', !C.enabled() && !C.demandCapture() && !C.dashboard());
  process.env.INVENTORY_DEMAND_CAPTURE_ENABLED = 'on';
  check('sub-switch needs the master', !C.demandCapture());
  process.env.INVENTORY_INTELLIGENCE_ENABLED = 'on';
  check('master + sub → on', C.demandCapture() && !C.dashboard());
  process.env.INVENTORY_INTELLIGENCE_ENABLED = 'onn';
  check('typo stays off', !C.enabled());
  process.env = saved;

  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
