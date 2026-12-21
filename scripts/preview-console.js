// Preview the console and dashboard UI on this PC — no bot, no live systems.
// The portal, Odoo and Gemini are blanked, the data folder is a temp one, and
// the only "bot" is a simulator. Run: node scripts/preview-console.js
const os = require('os');
const path = require('path');
for (const k of Object.keys(process.env)) if (/^(DEALER_PORTAL_|ODOO_|GEMINI|GOOGLE_API|WA_|WHAPI|CLOUD_|DATABASE_URL|KB_DB|PG)/.test(k)) process.env[k] = '';
process.env.DATA_DIR = process.env.PREVIEW_DATA || path.join(os.tmpdir(), 'autoflow-preview');
process.env.SHARED_DIR = process.env.DATA_DIR;
process.env.DASHBOARD_KEY = process.env.DASHBOARD_KEY_PREVIEW || 'preview';
process.env.SUPER_ADMIN_KEY = process.env.SUPER_ADMIN_KEY_PREVIEW || 'preview-super';
process.env.PORT = process.env.PREVIEW_PORT || '3099';
process.env.DASHBOARD_PORT = '';
require('dotenv').config = () => ({});
// A saved dashboard.json in the preview folder is shown instead of the empty one.
const saved = path.join(process.env.DATA_DIR, 'dash.json');
if (require('fs').existsSync(saved)) {
  const dd = require('../src/core/dashboardData');
  const read = () => ({ ...JSON.parse(require('fs').readFileSync(saved, 'utf8')), superAdmin: undefined, at: new Date().toISOString() });
  dd.buildLive = async () => read();
  // The server reads through liveCached, which calls its own builder: answered from the saved file too.
  dd.liveCached = async () => {
    const o = read();
    delete o.superAdmin;
    return { text: JSON.stringify(o), at: Date.now() };
  };
}
// The part trend tab: a saved trend.json in the preview folder (real figures pulled from the server) is shown.
const savedTrend = path.join(process.env.DATA_DIR, 'trend.json');
if (require('fs').existsSync(savedTrend)) {
  const mt = require('../src/core/monthTrend');
  mt.build = async () => {
    const j = JSON.parse(require('fs').readFileSync(savedTrend, 'utf8'));
    return { months: j.months, ym: j.months[j.months.length - 1], span: true, partMonth: j.partMonth, upTo: Date.parse(j.at), parts: j.rows, enquiries: j.enquiries, orders: j.orders, ordersError: j.ordersError };
  };
}
// Made-up "Sample group" rows for the Customer groups tab (Whapi is blanked above), for layout only.
if (process.env.PREVIEW_GROUPS !== '0') {
  const gm = require('../src/core/groupMembers');
  const now = Date.now();
  const day = 86400000;
  const istDay = (ms) => new Date(ms + 330 * 60000).toISOString().slice(0, 10);
  const rows = Array.from({ length: 40 }, (_, i) => ({
    id: '1203630000000' + String(i).padStart(5, '0'),
    name: `Sample group ${i + 1} X Cartrends`,
    members: 3 + (i % 7),
    botRank: i % 9 === 0 ? 'member' : 'admin',
    customer: i % 4 === 3 ? null : `Sample customer ${i + 1}`,
    createdAt: now - (i % 5 === 0 ? (i % 3) * 3600000 : (i + 1) * 2 * day),
    lastAt: i % 3 === 0 ? null : now - (i * 5) * 3600000,
    lastFromBot: false,
  }));
  gm.list = async () => rows;
  gm.activity = () => {
    const groups = {};
    rows.forEach((r, i) => {
      if (i % 3 !== 0) return;
      const days = {};
      for (let d = 0; d < 14; d += 1 + (i % 4)) days[istDay(now - d * day)] = 1 + ((i + d) % 6);
      groups[r.id] = { at: now - (i % 6) * 3600000, by: 'Sample sender', days };
    });
    return { since: now - 16 * day, groups };
  };
  gm.members = async (id) => ({ id, name: (rows.find((r) => r.id === id) || {}).name, botAdmin: (rows.find((r) => r.id === id) || {}).botRank === 'admin', customer: null, members: [{ phone: '919000000001', name: 'Sample person', rank: 'admin', self: false }, { phone: '919000000002', name: 'Sample person 2', rank: 'member', self: false }] });
}
const { SimTransport } = require('../src/wa/transport');
const t = new SimTransport('customer', 'Customer Bot');
// Made-up "Sample customer" accounts for the Priority customers search (the portal is blanked above), for layout only.
if (process.env.PREVIEW_GROUPS !== '0') {
  const ac = require('../src/core/agentCustomers');
  const rows = Array.from({ length: 60 }, (_, i) => ({ id: 5000 + i, name: `Sample customer ${i + 1}`, phone: '98' + String(10000000 + i * 7919).slice(-8), city: ['Delhi', 'Jaipur', 'Noida', 'Gurgaon'][i % 4], agent: null }));
  ac.table = (o = {}) => {
    const q = String(o.q || '').toLowerCase();
    const m = rows.filter((r) => !q || (r.name + ' ' + r.id + ' ' + r.phone + ' ' + r.city).toLowerCase().includes(q));
    return { rows: m.slice(0, 20), matched: m.length };
  };
}
require('../src/console/server').start({ customer: { transport: t } });
console.log('preview on http://localhost:' + process.env.PORT + '  (key: ' + process.env.DASHBOARD_KEY + ')');
