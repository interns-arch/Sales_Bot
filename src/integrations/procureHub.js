'use strict';
// PROCUREHUB — THE PURCHASE BOT (+91 92170 30414), for advance orders.
//
// Founder, 8 Oct: "for advance order send list of item in eta to +91 92170
// 30414 this bot number and ask for when or in how many day this item
// available". That number is ProcureHub's WhatsApp. ProcureHub takes the sales
// bot's list on its advance-order API — not as a WhatsApp text, which its chat
// assistant would answer, and our bot would answer back — asks the vendors for
// each brand on WhatsApp from 30414, and keeps every vendor's answer (TAT in
// days, the date) on the order:
//
//   POST /api/advance-orders               {external_ref, customer, requested_by, lines[]} -> order
//   GET  /api/advance-orders/{id}          -> {status: asking|quoted|no_vendor|confirmed|cancelled,
//                                              lines[{id, part_number, qty, status, available_qty, eta_date, tat_days}]}
//   POST /api/advance-orders/{id}/confirm  {line_ids?} -> the vendors who have it are ordered from
//   POST /api/advance-orders/{id}/cancel
//
// One shared key in X-Api-Key: PROCUREHUB_API_KEY here, ADVANCE_ORDER_API_KEY
// in ProcureHub. The answer is polled (core/etaAsk); nothing calls in.
const store = require('../store');

let mock = null; // tests: async (method, path, body) => response

const settings = () => ({
  url: String(process.env.PROCUREHUB_API_URL || process.env.PROCUREHUB_BASE_URL || '').trim().replace(/\/$/, ''),
  key: String(process.env.PROCUREHUB_API_KEY || '').trim(),
  timeoutMs: parseInt(process.env.PROCUREHUB_TIMEOUT_MS || '15000', 10),
});

function enabled() {
  const s = settings();
  return Boolean(mock || (s.url && s.key));
}

async function api(method, path, body) {
  if (mock) return mock(method, path, body);
  const s = settings();
  if (!s.url || !s.key) throw new Error('ProcureHub is not configured (PROCUREHUB_API_URL / PROCUREHUB_API_KEY)');
  const res = await fetch(s.url + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Api-Key': s.key },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(s.timeoutMs),
  });
  const txt = await res.text();
  let data = null;
  try {
    data = txt ? JSON.parse(txt) : null;
  } catch (_) {
    data = null;
  }
  if (!res.ok) {
    const e = new Error('ProcureHub HTTP ' + res.status + ': ' + String((data && data.detail) || txt).slice(0, 160));
    e.status = res.status;
    throw e;
  }
  return data;
}

// The same external_ref twice returns the first order: a retry never asks the
// vendors a second time.
async function createAdvanceOrder(req) {
  const data = await api('POST', '/api/advance-orders', req);
  store.log('procurehub', `advance order ${data && data.id} created for ${(req.customer && req.customer.name) || '?'} (${req.external_ref || '-'}), ${req.lines.length} line(s)`);
  return data;
}
const getAdvanceOrder = (id) => api('GET', '/api/advance-orders/' + encodeURIComponent(id));
const confirmAdvanceOrder = (id, lineIds) => api('POST', '/api/advance-orders/' + encodeURIComponent(id) + '/confirm', lineIds && lineIds.length ? { line_ids: lineIds } : {});
const cancelAdvanceOrder = (id) => api('POST', '/api/advance-orders/' + encodeURIComponent(id) + '/cancel', {});

module.exports = {
  enabled,
  createAdvanceOrder,
  getAdvanceOrder,
  confirmAdvanceOrder,
  cancelAdvanceOrder,
  _setMock: (fn) => {
    mock = fn || null;
  },
};
