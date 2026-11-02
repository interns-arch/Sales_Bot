// EXCEL DOWNLOAD (founder, 29 Sep) — exactly the rows shown, with every field.
// Dates are Excel dates and money is a number, so the sheet sorts and sums.
// The writer is the server's own xlsx build, loaded on the first download.
import { ymd } from '@/lib/utils';

const HEAD = {
  id: 'Request / order', requestedAt: 'Requested', decidedAt: 'Decided', at: 'Date', status: 'Status', customer: 'Customer',
  customerId: 'Customer portal id', phone: 'WhatsApp', gst: 'GSTIN', businessType: 'Business type', contactPerson: 'Contact person',
  contactPhone: 'Contact phone', email: 'Email', address: 'Address', dob: 'Owner DOB', bank: 'Bank', location: 'Location',
  homeBranch: 'Home branch', tezCreatedBy: 'Tez ERP by', tezCreatedAt: 'Tez ERP at', openedBy: 'Opened by', approvedBy: 'Approved by', rejectedBy: 'Rejected by', portalLogin: 'Portal login',
  odooPartner: 'Odoo partner', note: 'Note', placedBy: 'Placed by', portalOrder: 'Portal order', lines: 'Parts', amount: 'Amount (Rs)',
  paymentHold: 'Payment hold', asked: 'Asked', result: 'Result', createdBy: 'Created by', due: 'Due (Rs)', detail: 'Detail',
  checkedBy: 'Checked by', received: 'Received',
  via: 'Sent via', request: 'Approval request', sellValue: 'Selling incl. GST (Rs)', costValue: 'Our cost (Rs)', lossTotal: 'Loss (Rs)',
};
// Shown on screen as a table; the sheet has the same parts in "Parts".
const SKIP = new Set(['partRows']);
const DATES = new Set(['requestedAt', 'decidedAt', 'at']);
const MONEY = new Set(['amount', 'due', 'received']);
const EMPTY = {
  customers: ['id', 'requestedAt', 'decidedAt', 'status', 'customer', 'phone', 'gst', 'openedBy', 'approvedBy', 'rejectedBy', 'homeBranch', 'tezCreatedBy', 'tezCreatedAt'],
  orders: ['id', 'at', 'status', 'customer', 'placedBy', 'approvedBy', 'rejectedBy', 'portalOrder', 'lines', 'amount'],
  discounts: ['id', 'requestedAt', 'decidedAt', 'status', 'customer', 'asked', 'result', 'createdBy', 'approvedBy', 'rejectedBy'],
  payments: ['id', 'at', 'customer', 'due', 'detail', 'status', 'checkedBy', 'received'],
  cash: ['id', 'at', 'agent', 'agentPhone', 'customer', 'accountId', 'amount', 'status', 'decidedBy', 'note'],
  creditNotes: ['id', 'requestedAt', 'issuedAt', 'status', 'customer', 'via', 'request', 'reason', 'amount', 'bill', 'requestedBy', 'sentTo', 'decidedBy', 'why', 'issuedBy', 'cnNumber', 'steps'],
  mrp: ['id', 'requestedAt', 'decidedAt', 'status', 'part', 'reportedBy', 'said', 'oldMrp', 'newMrp', 'change', 'remark', 'closedBy', 'mrpReadAt'],
  advance: ['id', 'at', 'decidedAt', 'status', 'customer', 'offeredBy', 'offer', 'result'],
  experts: ['id', 'requestedAt', 'decidedAt', 'status', 'customer', 'question', 'reason', 'askedTo', 'answeredBy', 'answer', 'minutes'],
  enquiries: ['id', 'requestedAt', 'status', 'customer', 'phone', 'account', 'about', 'words', 'agent', 'sentTo', 'sentToPhone', 'passedBy', 'deliveredAt', 'readAt', 'acceptedBy', 'acceptedAt', 'askedAt', 'response', 'responseBy', 'decidedAt', 'note', 'customerWrote', 'customerWroteAt', 'after'],
  reports: ['at', 'report', 'day', 'to', 'phone', 'status', 'detail', 'note'],
  cheques: ['id', 'at', 'status', 'customer', 'phone', 'agent', 'dueAtSend', 'amount', 'cheque', 'enteredBy', 'enteredAt', 'dueAfter', 'orders', 'punchedBy', 'punchedAt', 'result', 'steps'],
  loss: ['id', 'at', 'decidedAt', 'status', 'customer', 'customerId', 'placedBy', 'via', 'request', 'approvedBy', 'rejectedBy', 'portalOrder', 'lines', 'sellValue', 'costValue', 'lossTotal'],
};
const flat = (r) => {
  const o = {};
  for (const [k, v] of Object.entries(r)) {
    if (SKIP.has(k)) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k2, v2] of Object.entries(v)) o[k + '.' + k2] = v2;
    else o[k] = v;
  }
  return o;
};
function cell(k, v) {
  if (v === null || v === undefined || v === '') return '';
  if (DATES.has(k)) {
    const d = new Date(v);
    return isNaN(d) ? String(v) : d;
  }
  if (MONEY.has(k) || /(^|\.)(amount|total|value|due)$/i.test(k)) {
    const n = Number(String(v).replace(/[₹,\s]|Rs\.?/gi, ''));
    if (Number.isFinite(n)) return n;
  }
  if (Array.isArray(v)) return v.map((x) => (x && typeof x === 'object' ? Object.values(x).join(' ') : x)).join('; ');
  if (typeof v === 'object') return JSON.stringify(v);
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  return String(v);
}
let loading = null;
function lib() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (!loading) {
    loading = new Promise((ok, fail) => {
      const s = document.createElement('script');
      s.src = '/dashboard/xlsx.js';
      s.onload = () => (window.XLSX ? ok(window.XLSX) : fail(new Error('the Excel writer did not load')));
      s.onerror = () => {
        loading = null;
        fail(new Error('the Excel writer could not be loaded'));
      };
      document.head.appendChild(s);
    });
  }
  return loading;
}
function sheetOf(XLSX, which, rowsIn) {
  const rows = rowsIn.map(flat);
  const keys = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!keys.includes(k)) keys.push(k);
  if (!keys.length) keys.push(...(EMPTY[which] || ['id']));
  const head = keys.map((k) => HEAD[k] || (k.startsWith('portal.') ? 'Portal: ' + k.slice(7) : k));
  const body = rows.map((r) => keys.map((k) => cell(k, r[k])));
  const ws = XLSX.utils.aoa_to_sheet([head, ...body], { cellDates: true, dateNF: 'dd-mmm-yyyy hh:mm' });
  ws['!cols'] = keys.map((k, c) => {
    let w = String(head[c]).length;
    for (const row of body) {
      const v = row[c];
      w = Math.max(w, v instanceof Date ? 17 : String(v).length);
    }
    return { wch: Math.min(60, Math.max(8, w + 2)) };
  });
  if (ws['!ref']) ws['!autofilter'] = { ref: ws['!ref'] };
  return ws;
}
const sheetName = (label) => String(label).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31);
const slug = (s) => String(s).replace(/[^a-z0-9]+/gi, '-').slice(0, 20);

// span: e.g. "2026-10-01-to-2026-10-07" or null for all time.
export async function downloadOne({ which, label, rows, filter, span, search }) {
  const XLSX = await lib();
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheetOf(XLSX, which, rows), sheetName(label));
  const name = ['cartrends', which, filter && filter !== 'all' ? filter.replace(/\s+/g, '-') : null, span, search ? 'search-' + slug(search) : null, ymd(new Date())].filter(Boolean).join('_') + '.xlsx';
  XLSX.writeFile(wb, name, { compression: true });
}
// sheets: [{ which, label, rows }]
export async function downloadAll({ sheets, search }) {
  const XLSX = await lib();
  const wb = XLSX.utils.book_new();
  for (const s of sheets) XLSX.utils.book_append_sheet(wb, sheetOf(XLSX, s.which, s.rows), sheetName(s.label));
  XLSX.writeFile(wb, ['cartrends', 'dashboard', search ? 'search-' + slug(search) : null, ymd(new Date())].filter(Boolean).join('_') + '.xlsx', { compression: true });
}
