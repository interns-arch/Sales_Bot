'use strict';
// INVENTORY INTELLIGENCE M23 — staff WhatsApp tools (read only).
//
// Admins (ADMIN_NUMBERS), in a one-to-one chat with any bot line, behind
// INVENTORY_INTELLIGENCE_ENABLED + INVENTORY_WHATSAPP_ENABLED:
//   STOCK PLAN            the latest plan as the M22 PDF
//   STOCK GUIDE           the one-page staff guide PDF
//   REORDER <part no>     one part's advice and numbers, a few lines
//   STOCK HELP            these commands
//
// Nothing is ordered or decided here (decisions stay on the Replenishment
// page). Anyone else, a group, or the switch off: not taken — the message goes
// on to the bot as before. Supplier names go to admins only, never customers.
// Customer paths never require this module; index.js attaches it next to core/admin.

const cfg = require('./config');
const planRead = require('./planRead');
const { partKey } = require('./parts');

const HELP = ['*Stock plan* (advice only)', 'STOCK PLAN - the plan as a PDF', 'STOCK GUIDE - how to read it', 'REORDER <part no> - one part'].join('\n');
const ACTION = { order: 'Order', hold: 'Hold', watch: 'Watch', reduce: 'Reduce', insufficient_data: 'Not enough data', none: 'Nothing to do' };
const DECIDED = { accepted: 'accepted', rejected: 'rejected', modified: 'quantity changed' };

const n = (v) => (v == null || v === '' ? '-' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }));
const dmy = (iso) => {
  const [y, m, d] = String(iso || '').slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : '-';
};
const day = (t) => {
  try {
    return new Date(t).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
  } catch (_) {
    return '';
  }
};

// Which command, if any. Exact shapes only, so an admin's ordinary message is never taken.
function read(text) {
  const s = String(text || '').trim().replace(/\s+/g, ' ');
  if (/^stock plan$/i.test(s)) return { cmd: 'plan' };
  if (/^stock (guide|plan guide)$/i.test(s)) return { cmd: 'guide' };
  if (/^stock (help|plan help)$/i.test(s)) return { cmd: 'help' };
  const m = s.match(/^reorder\s+(\S.*)$/i);
  if (m) return { cmd: 'part', raw: m[1].trim() };
  return null;
}

// One part's advice, short. Supplier named: admins only.
function partText(r, run) {
  const x = r.numbers || {};
  const lines = [`*${r.part_no}*${r.name ? ' ' + r.name : ''}`];
  let advice = ACTION[r.action] || r.action;
  if (r.action === 'order') advice += ` ${n(r.rec_qty)}${r.urgent ? ' - URGENT' : ''}`;
  lines.push(`Advice: ${advice}`);
  lines.push(`On hand ${n(x.on_hand)}, coming ${n(x.incoming)}, reorder at ${n(x.rop)}, target ${n(x.target)}`);
  if (x.stockout_day || x.order_by) lines.push(`Runs out ${dmy(x.stockout_day)}, order by ${dmy(x.order_by)}`);
  const sup = r.inputs && r.inputs.supplier;
  if (sup) lines.push(`Supplier: ${sup}${r.inputs.supplier_on_time != null ? ` (${Math.round(r.inputs.supplier_on_time * 100)}% on time)` : ''}`);
  if (r.reasons && r.reasons.length) lines.push(`Why: ${r.reasons.slice(0, 2).join('; ')}`);
  if (r.warnings && r.warnings.length) lines.push(`Check: ${r.warnings.slice(0, 2).join('; ')}`);
  if (r.decision) lines.push(`Decided: ${DECIDED[r.decision.decision] || r.decision.decision}${r.decision.qty != null && r.decision.decision !== 'rejected' ? ' ' + n(r.decision.qty) : ''}`);
  lines.push(`Plan of ${day(run.started_at)}. Advice only; decide on the Replenishment page.`);
  return lines.join('\n');
}

// m: { from, chatId, body, isGroup }. deps: { query, isAdmin, sendText(chatId, text), sendDoc(chatId, buf, name, caption), log }
// Returns true when the message was taken.
async function handle(m, deps) {
  if (!cfg.whatsapp() || !m || m.isGroup || !deps.isAdmin(m.from)) return false;
  const c = read(m.body);
  if (!c) return false;
  const say = async (t) => {
    await deps.sendText(m.chatId, t);
    return true;
  };
  if (c.cmd === 'help') return say(HELP);
  const reports = require('./reports');
  if (c.cmd === 'guide') {
    await deps.sendDoc(m.chatId, await reports.guidePdf(), 'Stock plan - staff guide.pdf', 'How to read the stock plan.');
    return true;
  }
  const q = deps.query();
  if (!q) return say('The stock plan is not available right now. Please try again later.');
  try {
    if (c.cmd === 'plan') {
      const { run, rows } = await planRead.latestPlan(q);
      if (!run) return say('No stock plan has been made yet.');
      const urgent = rows.filter((r) => r.action === 'order' && r.urgent).length;
      const orders = rows.filter((r) => r.action === 'order').length;
      await deps.sendDoc(m.chatId, await reports.planPdf(rows, run, { evaluation: await require('./evaluate').reportOrNull({ query: q }) }), `Stock plan ${planRead.runDay(run)}.pdf`, `Stock plan of ${day(run.started_at)}: ${urgent} urgent, ${orders} to order. Advice only.`);
      return true;
    }
    // REORDER <part>: the part number, or an alias of it.
    const key = partKey(c.raw);
    if (!key) return say('Please send a part number, e.g. REORDER 26300-02752.');
    const run = await planRead.latestRun(q);
    if (!run) return say('No stock plan has been made yet.');
    let r = await q(`${planRead.SELECT} WHERE r.run_id = $1 AND r.part_key = $2`, [run.id, key]);
    if (!(r && r.rows && r.rows[0])) {
      const a = await q('SELECT part_key FROM inv_part_aliases WHERE alias_key = $1', [key]);
      const to = a && a.rows && a.rows[0] && a.rows[0].part_key;
      if (to) r = await q(`${planRead.SELECT} WHERE r.run_id = $1 AND r.part_key = $2`, [run.id, to]);
    }
    const row = r && r.rows && r.rows[0];
    if (!row) return say(`${c.raw} is not in the latest stock plan.`);
    return say(partText(planRead.rowOut(row), run));
  } catch (e) {
    const msg = String((e && e.message) || e);
    deps.log('tools ' + c.cmd + ': ' + msg.slice(0, 160));
    return say(/does not exist/i.test(msg) ? 'The stock plan is not set up yet.' : 'Could not read the stock plan right now. Please try again later.');
  }
}

function attach(bots) {
  const config = require('../../config');
  const store = require('../../store');
  const transports = new Set(Object.values(bots).map((b) => b && b.transport).filter(Boolean));
  for (const transport of transports) {
    transport.onMessage((m) =>
      handle(m, {
        query: planRead.liveQuery,
        isAdmin: (from) => config.adminNumbers.includes(from),
        sendText: (chatId, t) => transport.sendToChat(chatId, t),
        sendDoc: (chatId, buf, name, caption) => transport.sendDocument(chatId, buf, name, 'application/pdf', caption),
        log: (s) => store.log('inv', s),
      }).catch((e) => {
        store.log('inv', 'tools: ' + String((e && e.message) || e).slice(0, 160));
        return false;
      }),
    );
  }
}

module.exports = { read, partText, handle, attach, HELP };
