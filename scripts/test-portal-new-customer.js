#!/usr/bin/env node
'use strict';
// THE PORTAL'S NEW CUSTOMER (founder, 17 Dec). Offline: the portal is the mock, WhatsApp and Whapi are stubbed.
//   node scripts/test-portal-new-customer.js
const os = require('os');
const path = require('path');
const fs = require('fs');
const http = require('http');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'newcust-'));
Object.assign(process.env, { DATA_DIR: tmp, SHARED_DIR: tmp, WA_CLOUD_TOKEN: '', DEALER_PORTAL_BASE_URL: '', DEALER_PORTAL_TOKEN: '', DEALER_PORTAL_USERNAME: '', DEALER_PORTAL_PASSWORD: '', GEMINI_API_KEY: '', DATABASE_URL: '', WHAPI_TOKEN: '', ODOO_URL: '', PORTAL_STATUS_API_KEY: 'test-key-123' });
let fails = 0;
const check = (name, ok, got) => {
  console.log((ok ? '  PASS ' : '  FAIL ') + name + (ok ? '' : '  ' + JSON.stringify(got === undefined ? '' : got).slice(0, 300)));
  if (!ok) fails++;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const config = require('../src/config');
  config.portalStatus = { ...(config.portalStatus || {}), apiKey: 'test-key-123' };
  const nc = require('../src/core/portalNewCustomer');
  const agentMap = require('../src/core/agentMap');

  console.log('\n[the body]');
  let c = nc.check({ buyer_id: 8812, name: ' Shree  Balaji Auto ', mobile: '+91 98123-45678', gst_no: '07abcde1234f1z5', city: 'Delhi', agent: 'ronak_sales' });
  check('a good body → the customer, cleaned', c.c && c.c.id === 8812 && c.c.name === 'Shree Balaji Auto' && c.c.phone === '9812345678' && c.c.gst === '07ABCDE1234F1Z5', c);
  check('other field names too (customer_id, customer_name, mobileno)', nc.check({ customer_id: 5, customer_name: 'X', mobileno: '9811111111' }).c.id === 5);
  check('no id → why', /buyer_id/.test(nc.check({ name: 'X', mobile: '9811111111' }).error));
  check('no name → why', /name/.test(nc.check({ buyer_id: 1, mobile: '9811111111' }).error));
  check('a bad mobile → why', /mobile/.test(nc.check({ buyer_id: 1, name: 'X', mobile: '12345' }).error) && /mobile/.test(nc.check({ buyer_id: 1, name: 'X', mobile: '1234567890' }).error));
  check('a bad GST is dropped, not refused', nc.check({ buyer_id: 1, name: 'X', mobile: '9811111111', gst_no: 'abc' }).c.gst === null);

  console.log('\n[what the bot does]');
  agentMap.fromRows([{ id: 100, name: 'Old Customer', mobile: '9800000000' }]);
  const sent = [];
  const deps = (over = {}) => ({
    resolve: async () => ({ found: true, buyerId: 8812, branchId: 23, name: 'Shree Balaji Auto' }),
    consider: async () => 'queued',
    agentFor: async () => ({ name: 'Ronak', phone: '919811100000' }),
    fallback: () => ({ name: 'Desk', phone: '919899900000' }),
    send: async (to, text) => sent.push({ to, text }),
    ...over,
  });
  let r = await nc.onNew({}, c.c, deps());
  check('done', r === 'done', r);
  check('the agent is told, with name, account, phone, GST and the group', sent.length === 1 && sent[0].to === '919811100000' && /Shree Balaji Auto/.test(sent[0].text) && /8812/.test(sent[0].text) && /98123 ?45678|9812345678/.test(sent[0].text) && /07ABCDE1234F1Z5/.test(sent[0].text) && /queued/.test(sent[0].text), sent);
  check('no credit terms in the agent message', !/credit|limit|collection/i.test(sent[0].text), sent[0].text);
  check('in the customer list now (name / GST search, dashboard)', agentMap.forAccount(8812) && agentMap.forAccount(8812).name === 'Shree Balaji Auto' && agentMap.forAccount(100));
  check('the name search finds them', require('../src/core/customerMatch').byKey({ gst: '07ABCDE1234F1Z5' }).some((x) => Number(x.id) === 8812));
  r = await nc.onNew({}, c.c, deps());
  check('the same account again → already, nothing sent twice', r === 'already' && sent.length === 1, { r, sent: sent.length });

  const c2 = nc.check({ buyer_id: 8813, name: 'Retail Buyer', mobile: '9822222222' }).c;
  await nc.onNew({}, c2, deps({ agentFor: async () => null, consider: async () => 'no agent' }));
  check('no agent mapped → the no-agent person is told, asked to map one', sent.length === 2 && sent[1].to === '919899900000' && /no sales agent/i.test(sent[1].text) && /mapped/.test(sent[1].text), sent[1]);

  const c3 = nc.check({ buyer_id: 8814, name: 'Agent From Portal', mobile: '9833333333', agent: 'amit_sales', agent_mobile: '9844444444' }).c;
  await nc.onNew({}, c3, deps({ agentFor: async () => null }));
  check('no mapping found yet but the portal sent the agent mobile → that agent is told', sent[2] && sent[2].to === '919844444444', sent[2]);

  process.env.PORTAL_NEW_CUSTOMER = 'off';
  const c4 = nc.check({ buyer_id: 8815, name: 'Kept Only', mobile: '9855555555' }).c;
  r = await nc.onNew({}, c4, deps());
  delete process.env.PORTAL_NEW_CUSTOMER;
  check('PORTAL_NEW_CUSTOMER=off → kept, nobody told', r === 'kept' && sent.length === 3, { r, n: sent.length });

  console.log('\n[the API]');
  const express = require('express');
  const app = express();
  const texts = [];
  const bot = { transport: { sendText: async (to, t) => (texts.push({ to, t }), 'id1'), sendTemplate: async () => 'tpl' } };
  require('../src/console/server')._mountNotify(app, { customer: bot });
  const srv = await new Promise((res) => {
    const s = app.listen(0, () => res(s));
  });
  const port = srv.address().port;
  const post = (body, key = 'test-key-123') =>
    new Promise((resolve) => {
      const data = typeof body === 'string' ? body : JSON.stringify(body);
      const req = http.request({ host: '127.0.0.1', port, path: '/api/portal/new-customer', method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { 'x-api-key': key } : {}) } }, (res) => {
        let t = '';
        res.on('data', (x) => (t += x));
        res.on('end', () => {
          let j;
          try {
            j = JSON.parse(t);
          } catch (_) {
            j = t;
          }
          resolve({ status: res.statusCode, body: j });
        });
      });
      req.end(data);
    });
  const good = { buyer_id: 9901, name: 'Api Motors', mobile: '9866666666', city: 'Jaipur' };
  r = await post(good, null);
  check('no key → 401', r.status === 401, r);
  r = await post(good, 'wrong');
  check('wrong key → 401', r.status === 401, r);
  r = await post({ buyer_id: 9901, name: 'Api Motors' });
  check('one customer with no mobile → 400 with why', r.status === 400 && /mobile/.test(r.body.error), r);
  r = await post(good);
  check('good call → 200, accepted', r.status === 200 && r.body.ok && r.body.results[0].accepted && r.body.results[0].buyer_id === 9901, r);
  await wait(300);
  check('...and it is in the customer list after the answer', agentMap.forAccount(9901) && agentMap.forAccount(9901).name === 'Api Motors');
  r = await post(good);
  check('sent again → accepted, already: true', r.status === 200 && r.body.results[0].already === true, r.body);
  r = await post({ customers: [{ buyer_id: 'x', name: 'Bad' }, { buyer_id: 9902, name: 'Good Two', mobile: '9877777777' }] });
  check('a list: the bad one says why, the good one is taken', r.status === 200 && !r.body.results[0].accepted && r.body.results[0].why && r.body.results[1].accepted, r.body);
  r = await post({ customers: Array.from({ length: 51 }, (_, i) => ({ buyer_id: i + 1, name: 'N', mobile: '9811111111' })) });
  check('more than 50 → 400', r.status === 400, r.body);
  delete config.portalStatus.apiKey;
  r = await post(good);
  check('API key not set on the server → 503 (off)', r.status === 503, r);
  srv.close();

  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
