'use strict';
// core/fulfilmentView: the enquiry vs fulfilment report on the dashboard, today and earlier days. Offline.
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
for (const k of ['GEMINI_API_KEY', 'DATABASE_URL', 'DEALER_PORTAL_BASE_URL', 'WHAPI_TOKEN', 'WA_CLOUD_TOKEN']) process.env[k] = '';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fv-'));
process.env.SHARED_DIR = process.env.DATA_DIR;
process.env.DASHBOARD_KEY = 'test-key';
const store = require('../src/store');
const view = require('../src/core/fulfilmentView');
const bf = require('../src/core/brandFulfilment');
const pc = require('../src/core/priorityCustomers');
let pass = 0, fail = 0;
const check = (x, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + x); } else { fail++; console.log('  FAIL ' + x, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); } };
const now = new Date().toISOString();
const row = (id, at, partNo, customer, outcome, more = {}) => ({ id, at, partNo, partName: 'Brake Pad | Maruti', customer, outcome, qty: 1, ...more });
const namer = { customer: () => null, staff: (p) => (p === '919800000009' ? 'Ronak' : null) };
let looked = 0;
const brands = async () => (looked++, { map: new Map([['P1', 'MARUTI'], ['P2', 'MARUTI']]), known: new Set(['MARUTI']) });
(async () => {
  store.load().inquiries = [
    row('INQ-3', '2026-12-18T18:20:00Z', 'P1', '919800000001', 'available'), // 11:50 pm IST, 18 Dec
    row('INQ-4', '2026-12-18T18:40:00Z', 'P1', '919800000001', 'na'), // 12:10 am IST, 19 Dec
    row('INQ-5', now, 'P1', '919800000001', 'available'),
    row('INQ-6', now, 'P2', '919800000002', 'na'),
    row('INQ-7', now, 'P2', '919800000009', 'partial', { forCustomer: 'Raj  Motors' }),
  ];
  fs.writeFileSync(path.join(process.env.DATA_DIR, 'inquiries-archive.jsonl'), [row('INQ-1', '2026-11-02T06:00:00Z', 'P1', '919800000001', 'na'), row('INQ-3', '2026-12-18T18:20:00Z', 'P1', '919800000001', 'available')].map((r) => JSON.stringify(r)).join('\n') + '\n');
  view._set({ brands, namer });
  const t = await view.day();
  check('today, live: 3 enquiries, 1 in stock, 1 part, 1 out', t.live && t.total.enquiries === 3 && t.total.inStock === 1 && t.total.partStock === 1 && t.total.outOfStock === 1 && t.total.pct === 33, t.total);
  const same = await bf.build(new Date(), { rows: store.load().inquiries, brands, namer });
  check("the same figures as the 9 pm PDF's", JSON.stringify(same.brands) === JSON.stringify(t.brands));
  const d18 = await view.day('2026-12-18');
  check('the day is the Indian day; a row in both files counts once', !d18.live && d18.asked === 1 && d18.total.inStock === 1, d18);
  check('an older day comes from the archive', (await view.day('2026-11-02')).total.outOfStock === 1);
  const h = await view.history();
  check('every day kept, newest first', h[0].ymd === view.today() && h[0].live && h[h.length - 1].ymd === '2026-11-02' && h.find((x) => x.ymd === '2026-12-18').pct === 100, h);
  looked = 0;
  await view.history(); await view.day();
  check('brands are not looked up again each time', looked === 0, looked);
  check('a day with nothing is empty, not an error', (await view.day('2026-11-05')).total.enquiries === 0);

  check('priority only, empty list: nothing', (await view.day(null, { priority: true })).total.enquiries === 0);
  pc.add({ phone: '9800000002', name: 'Two' }, 'test');
  pc.add({ accountId: 77, name: 'RAJ MOTORS' }, 'test');
  const p = await view.day(null, { priority: true });
  check('priority only: by their number, and what an agent asked for them', p.total.enquiries === 2 && p.total.outOfStock === 1 && p.total.partStock === 1, p.total);
  check('valid days only', view.valid('2026-12-18') && !view.valid('2026-13-40') && !view.valid('2026-02-31') && !view.valid('x'));

  // The routes.
  const { SimTransport } = require('../src/wa/transport');
  const express = require('express');
  const real = express.application.listen;
  let srv = null;
  express.application.listen = function (...a) { srv = real.call(this, 0, '127.0.0.1'); return srv; };
  require('../src/console/server').start({ customer: { transport: new SimTransport('customer', 'Customer Bot') } });
  if (!srv.listening) await new Promise((r) => srv.once('listening', r));
  const get = (u, key = 'test-key') => new Promise((res, rej) => http.get({ port: srv.address().port, host: '127.0.0.1', path: u, headers: key ? { 'x-dashboard-key': key } : {} }, (r) => { const c = []; r.on('data', (x) => c.push(x)); r.on('end', () => res({ status: r.statusCode, body: Buffer.concat(c), type: r.headers['content-type'] })); }).on('error', rej));
  const a = await get('/api/fulfilment');
  check('route: today', a.status === 200 && JSON.parse(a.body).total.enquiries === 3, a.body.toString().slice(0, 200));
  check('route: days', JSON.parse((await get('/api/fulfilment/days?priority=1')).body).days[0].enquiries === 2);
  const f = await get('/api/fulfilment/pdf?day=2026-12-18');
  check('route: PDF', f.status === 200 && /pdf/.test(f.type) && f.body.slice(0, 4).toString() === '%PDF');
  check('route: a wrong day is refused', (await get('/api/fulfilment?day=nope')).status === 400);
  check('route: no key, no report', (await get('/api/fulfilment', '')).status === 401);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
