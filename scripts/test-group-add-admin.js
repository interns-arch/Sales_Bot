#!/usr/bin/env node
'use strict';
// ADMINS ADD PEOPLE TO ANY GROUP (founder, 15 Dec: "make admin also able to add number in any group"). Removing stays
// Super Admin. Offline: the group module is a stand-in; nothing reaches WhatsApp.
//   node scripts/test-group-add-admin.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-grpadd-'));
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
Object.assign(process.env, {
  DATA_DIR: scratch,
  SHARED_DIR: scratch,
  CONSOLE_PORT: String(39000 + (process.pid % 900)),
  DASHBOARD_PORT: '',
  DASHBOARD_KEY: 'dash-key-for-test',
  SUPER_ADMIN_KEY: 'super-key-for-test',
  WHAPI_TOKEN: '',
  DEALER_PORTAL_BASE_URL: '',
  GEMINI_API_KEY: '',
  DATABASE_URL: '',
  WA_CLOUD_TOKEN: '',
});
process.env.PORT = process.env.CONSOLE_PORT;

let fails = 0;
const check = (n, ok, d) => { console.log((ok ? '  PASS ' : '  FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(d).slice(0, 400))); if (!ok) fails++; };

(async () => {
  const gm = require('../src/core/groupMembers');
  const added = [];
  const removed = [];
  gm.add = async (id, phone, opts) => (added.push({ id, phone, by: opts && opts.by }), { ok: true });
  gm.remove = async (id, phone, opts) => (removed.push({ id, phone }), { ok: true });
  gm.members = async (id) => ({ id, members: [] });
  require('../src/console/server').start({ customer: { transport: { mode: 'CLOUD', status: () => ({}) } } });
  await new Promise((r) => setTimeout(r, 400));
  const base = `http://127.0.0.1:${process.env.CONSOLE_PORT}`;
  const add = async (key) => {
    const r = await fetch(`${base}/api/customer-groups/120363022034790269/members`, { method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { 'x-dashboard-key': key } : {}) }, body: JSON.stringify({ phone: '9811111111' }) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const del = async (key) => {
    const r = await fetch(`${base}/api/customer-groups/120363022034790269/members/919811111111`, { method: 'DELETE', headers: { 'x-dashboard-key': key } });
    return { status: r.status };
  };

  let r = await add('dash-key-for-test');
  check('an admin (not Super Admin) adds a number to a group', r.status === 200 && added.length === 1 && added[0].phone === '9811111111' && added[0].by === 'dashboard (admin)', { r, added });
  r = await add('super-key-for-test');
  check('the Super Admin adds, as before', r.status === 200 && added.length === 2 && added[1].by === 'dashboard', { r, added });
  r = await add(null);
  check('not signed in: refused, nothing added', r.status === 401 && added.length === 2, r);
  r = await del('dash-key-for-test');
  check('an admin removing someone: still refused (Super Admin only)', r.status === 403 && !removed.length, r);
  r = await del('super-key-for-test');
  check('the Super Admin removes, as before', r.status === 200 && removed.length === 1, r);

  console.log(fails ? fails + ' FAILED' : 'all passed');
  fs.rmSync(scratch, { recursive: true, force: true });
  process.exit(fails ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
