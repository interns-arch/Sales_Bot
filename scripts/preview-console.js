// Preview the console and dashboard UI on this PC — no bot, no live systems.
// The portal, Odoo and Gemini are blanked, the data folder is a temp one, and
// the only "bot" is a simulator. Run: node scripts/preview-console.js
const os = require('os');
const path = require('path');
for (const k of Object.keys(process.env)) if (/^(DEALER_PORTAL_|ODOO_|GEMINI|GOOGLE_API|WA_|CLOUD_|DATABASE_URL|KB_DB|PG)/.test(k)) process.env[k] = '';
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
const { SimTransport } = require('../src/wa/transport');
const t = new SimTransport('customer', 'Customer Bot');
require('../src/console/server').start({ customer: { transport: t } });
console.log('preview on http://localhost:' + process.env.PORT + '  (key: ' + process.env.DASHBOARD_KEY + ')');
