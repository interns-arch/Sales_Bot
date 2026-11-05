'use strict';
// EVERY AGENT TOOL, CALLED DIRECTLY — offline (QA, 7 Oct).
//
//   node scripts/test-tools.js
//
// The mock dealer portal, no Gemini, no Cloud API, no database, no Odoo: what
// each tool does with its inputs, how long it takes, whether it fails cleanly
// when a service is missing, and how big an answer it hands the model. A tool
// that needs the live agent graph (ask_a_person pauses it) is reported as such.
for (const k of [
  'GEMINI_API_KEY', 'WA_CLOUD_TOKEN', 'WA_PHONE_NUMBER_ID', 'WEBHOOK_RELAY_URL', 'DEALER_PORTAL_BASE_URL', 'DEALER_PORTAL_TOKEN',
  'DEALER_PORTAL_USERNAME', 'DEALER_PORTAL_PASSWORD', 'VAHAN_API_KEY', 'GST_API_KEY', 'ODOO_URL', 'ODOO_API_KEY', 'SHOPIFY_STORE',
  'SHOPIFY_ADMIN_TOKEN', 'DATABASE_URL', 'CUSTOMER_BOT_NUMBER',
])
  process.env[k] = '';
process.env.CUSTOMER_TRANSPORT = 'linked';
process.env.ENABLE_EXTRA_BOTS = 'false';
process.env.ORDER_CONFIRM_ENABLED = 'true'; // mock portal only
process.env.OCR_FALLBACK = 'false';

const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('../src/config');
config.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoflow-tools-'));
config.sharedDir = path.join(config.dataDir, 'shared');
config.kb.databaseUrl = '';
const portal = require('../src/integrations/dealerPortal');
portal.setMockStock([
  { part_no: '16510M65L10', name: 'Oil Filter Swift', quantity: 40, price: 210, mrp: 280, vendor: 'Maruti' },
  { part_no: '13780M68P01', name: 'Air Filter', quantity: 0, price: 300, mrp: 390, vendor: 'Maruti' },
  { part_no: 'BP-1001', name: 'Brake Pad', quantity: 6, price: 450, mrp: 600, vendor: 'Northend' },
]);
const CustomerBot = require('../src/bots/customerBot');
const { TOOLS } = require('../src/agent');

const PHONE = '919811000777';
const bot = new CustomerBot();
const customer = { found: true, buyerId: 1, branchId: 23, name: 'Mock Customer', canAnalyze: true, canConfirm: true };
const cfg = { configurable: { thread_id: PHONE + '@cloud', chatId: PHONE + '@cloud', phone: PHONE, customer, bot, message: { from: PHONE, chatId: PHONE + '@cloud', body: '' } } };

// In the order a conversation would use them.
const CALLS = [
  ['lookup_customer', {}],
  ['my_account', { about: 'balance' }],
  ['my_account', { about: 'orders' }],
  ['my_discounts', {}],
  ['lookup_known_part', { phrase: 'swift oil filter' }],
  ['search_catalogue_index', { phrase: 'swift oil filter' }],
  ['search_portal_catalogue', { phrase: 'oil filter' }],
  ['find_part', { description: '16510M65L10' }],
  ['find_part', { description: 'brake pad' }],
  ['find_part', { description: 'brake pad', vehicle: 'Swift 2018 petrol' }],
  ['check_stock_and_price', { partNumbers: ['16510M65L10', '13780M68P01', 'NOSUCH123'], quantities: [5, 2, 1] }],
  ['part_status', { partNumber: '13780M68P01', qty: 2 }],
  ['shopify_image', { partNumbers: ['16510M65L10'] }],
  ['lookup_vehicle', { plate: 'DL7CW1692' }],
  ['show_cart', {}],
  ['add_to_order', { items: [{ partNumber: '16510M65L10', qty: 5 }, { partNumber: 'BP-1001', qty: 2 }] }],
  ['change_quantity', { partNumber: '16510M65L10', qty: 6 }],
  ['remove_from_order', { partNumber: 'BP-1001' }],
  ['show_cart', {}],
  ['resolve_order_list', { items: [{ part: '16510M65L10', qty: 4 }, { part: 'brake pad', qty: 2 }] }],
  ['confirm_order', {}],
  ['order_status', {}],
  ['invoice_status', { orderId: 'ORD-1' }],
  ['signed_bill', {}],
  ['check_shortages', {}],
  ['payment_done', { whatTheySaid: 'payment kar diya' }],
  ['send_payment_qr', {}],
  ['eta_offer', { action: 'show' }],
  ['add_to_order', { items: [{ partNumber: 'BP-1001', qty: 1 }] }],
  ['cancel_order', {}],
  ['answer_business_question', { question: 'aapka shop kab khulta hai' }],
  ['answer_general_chat', { message: 'kaise ho' }],
  ['find_similar_past_question', { question: 'swift ka clutch plate' }],
  ['account_form', { action: 'status' }],
  ['search_the_web', { description: 'swift 2018 brake pad' }],
  ['identify_part_from_photo', { hint: 'part photo' }],
  ['ask_a_person', { item: 'Swift wiper motor', qty: 1, reason: 'not_in_catalogue', whatYouTried: 'find_part nothing' }],
];

(async () => {
  const rows = [];
  for (const [name, input] of CALLS) {
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) {
      rows.push({ name, ok: false, ms: 0, note: 'NOT REGISTERED' });
      continue;
    }
    const t0 = Date.now();
    let out;
    let note = '';
    let ok = true;
    try {
      out = await Promise.race([tool.invoke(input, cfg), new Promise((_, no) => setTimeout(() => no(new Error('timeout 20s')), 20000))]);
    } catch (e) {
      const msg = String((e && e.message) || e);
      ok = /interrupt/i.test(String(e && (e.name || e.constructor && e.constructor.name))) || /interrupt/i.test(msg);
      note = ok ? 'pauses the agent graph for a person (needs the live graph)' : 'THREW: ' + msg.slice(0, 120);
    }
    const ms = Date.now() - t0;
    const text = typeof out === 'string' ? out : out == null ? '' : JSON.stringify(out);
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch (_) {
      /* plain text */
    }
    if (!note) note = (parsed ? Object.keys(parsed).slice(0, 6).join(',') : 'text') + ' — ' + text.replace(/\s+/g, ' ').slice(0, 110);
    if (parsed && parsed.error) note = 'error: ' + String(parsed.error).slice(0, 110);
    rows.push({ name, ok, ms, size: text.length, note });
  }
  console.log('\nTOOL                         OK   ms     chars  WHAT IT RETURNED');
  for (const r of rows) console.log(`${r.name.padEnd(28)} ${r.ok ? 'yes' : 'NO '} ${String(r.ms).padStart(6)} ${String(r.size || 0).padStart(6)}  ${r.note}`);
  const bad = rows.filter((r) => !r.ok);
  console.log(`\n${rows.length} calls, ${bad.length} threw. Tools never called here: ${TOOLS.map((t) => t.name).filter((n) => !CALLS.some(([c]) => c === n)).join(', ') || 'none'}`);
  process.exit(0);
})();
