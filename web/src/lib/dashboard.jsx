// The dashboard's rules, ported as they were from public/dashboard.html: the
// same date ranges per tab, the same counts on the cards, the same columns.
import { useState, useEffect } from 'react';
import { Badge } from '@/components/ui/badge';
import { when, rs, ymd } from '@/lib/utils';

// EACH TAB ITS OWN RANGE, and its own date to count by (founder, 28 Sep).
export const DATE_BY = {
  customers: [['decidedAt', 'Created / decided'], ['requestedAt', 'Requested']],
  discounts: [['decidedAt', 'Approved / decided'], ['requestedAt', 'Requested']],
  orders: [['at', 'Placed']],
  payments: [['at', 'Date']],
  cash: [['at', 'Received']],
  creditNotes: [['requestedAt', 'Requested'], ['decidedAt', 'Approved / decided'], ['issuedAt', 'Issued']],
  mrp: [['requestedAt', 'Reported'], ['decidedAt', 'Closed']],
  advance: [['at', 'Offered'], ['decidedAt', 'Booked / declined']],
  experts: [['requestedAt', 'Asked'], ['decidedAt', 'Answered']],
  reports: [['at', 'Sent']],
  cheques: [['at', 'Sent by agent'], ['enteredAt', 'PDC entered'], ['punchedAt', 'Order punched']],
  enquiries: [['requestedAt', 'Sent'], ['decidedAt', 'Answered']],
  loss: [['at', 'Sent for approval'], ['decidedAt', 'Approved']],
};
export const blankRange = (which) => ({ range: 'all', from: '', to: '', by: DATE_BY[which][0][0] });
export const PRESETS = [
  ['all', 'All time'],
  ['today', 'Today'],
  ['yesterday', 'Yesterday'],
  ['7d', 'Last 7 days'],
  ['30d', 'Last 30 days'],
  ['month', 'This month'],
  ['lastmonth', 'Last month'],
  ['custom', 'Custom'],
];

export function bounds(r) {
  const now = new Date();
  const start = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = 86400000;
  const today = start(now);
  switch (r.range) {
    case 'today': return [today, new Date(+today + day)];
    case 'yesterday': return [new Date(+today - day), today];
    case '7d': return [new Date(+today - 6 * day), new Date(+today + day)];
    case '30d': return [new Date(+today - 29 * day), new Date(+today + day)];
    case 'month': return [new Date(now.getFullYear(), now.getMonth(), 1), new Date(+today + day)];
    case 'lastmonth': return [new Date(now.getFullYear(), now.getMonth() - 1, 1), new Date(now.getFullYear(), now.getMonth(), 1)];
    case 'custom': {
      const f = r.from ? new Date(r.from + 'T00:00:00') : null;
      const t = r.to ? new Date(+new Date(r.to + 'T00:00:00') + day) : null;
      return [f, t];
    }
    default: return [null, null];
  }
}
// A request not decided yet has no decided date: by that choice it is in no day's count.
export function inRange(r, x) {
  if (r.range === 'all') return true;
  const [f, t] = bounds(r);
  const v = x[r.by];
  if (!v) return false;
  const ms = new Date(v).getTime();
  return (!f || ms >= +f) && (!t || ms < +t);
}
export const rowsOf = (data, ranges, which) => ((data && data[which]) || []).filter((x) => inRange(ranges[which], x));

export function byDay(r, list) {
  const days = new Map();
  for (const x of list) {
    const v = x[r.by];
    if (!v) continue;
    const k = ymd(new Date(v));
    if (!days.has(k)) days.set(k, {});
    const d = days.get(k);
    d[x.status] = (d[x.status] || 0) + 1;
  }
  return [...days.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}
export function rangeLabel(r) {
  if (r.range === 'all') return 'All time';
  const [f, t] = bounds(r);
  const show = (d) => d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  const last = t ? new Date(+t - 1) : null;
  if (f && last && ymd(f) === ymd(last)) return show(f);
  return (f ? show(f) : 'Start') + ' – ' + (last ? show(last) : 'today');
}

// The cards, counted from the rows in range — the same rules as the server.
export function summaryOf(data, ranges) {
  const R = (w) => rowsOf(data, ranges, w);
  const n = (list, st) => list.filter((x) => x.status === st).length;
  const c = R('customers'), o = R('orders'), d = R('discounts'), p = R('payments');
  const cashRows = R('cash');
  const cn = R('creditNotes'), m = R('mrp'), a = R('advance'), x = R('experts'), r = R('reports'), q = R('cheques');
  return {
    customers: { created: n(c, 'created'), waiting: n(c, 'waiting for approval'), rejected: n(c, 'rejected'), notDelivered: c.filter((y) => y.approvalNotDelivered).length },
    orders: {
      placed: n(o, 'placed'), waiting: n(o, 'waiting for approval') + n(o, 'waiting for payment') + n(o, 'waiting for portal'), rejected: n(o, 'rejected'),
      refused: n(o, 'refused by portal'), cancelled: n(o, 'cancelled on portal'),
      value: Math.round(o.filter((y) => y.status === 'placed').reduce((s, y) => s + (Number(y.amount) || 0), 0)),
    },
    discounts: { approved: n(d, 'approved'), waiting: n(d, 'waiting for approval') + n(d, 'waiting for Super Admin'), rejected: n(d, 'rejected') },
    payments: { settled: n(p, 'settled'), open: p.length - n(p, 'settled') },
    cash: { total: cashRows.filter((y) => y.status !== 'rejected').reduce((t, y) => t + (Number(y.amount) || 0), 0), waiting: n(cashRows, 'waiting for accounts'), notes: cashRows.length },
    creditNotes: { issued: n(cn, 'issued'), waiting: n(cn, 'waiting for approval') + n(cn, 'approved, waiting for accounts') + n(cn, 'waiting for accounts'), rejected: n(cn, 'rejected') },
    mrp: { fixed: n(m, 'fixed'), correct: n(m, 'already correct'), open: n(m, 'open') },
    advance: { booked: n(a, 'booked'), waiting: n(a, 'waiting for customer') + n(a, 'waiting for purchase') + n(a, 'waiting for agent') + n(a, 'waiting for loss approval'), declined: n(a, 'declined'), noVendor: n(a, 'no vendor'), refused: n(a, 'refused by portal') },
    experts: { answered: n(x, 'answered'), waiting: n(x, 'waiting') + n(x, 'waiting (customer told)'), unanswered: n(x, 'never answered') },
    cheques: { punched: n(q, 'order punched'), entered: q.filter((y) => /^entered/.test(y.status) || y.status === 'order kept').length, withAccounts: n(q, 'with accounts') },
    reports: { sent: n(r, 'sent') + n(r, 'delivered late'), missed: n(r, 'not delivered') + n(r, 'failed'), waiting: n(r, 'waiting for them to write') },
    enquiries: (() => {
      const e = R('enquiries');
      return { total: e.length, noAgent: e.filter((y) => !y.agentMapped).length, responded: e.filter((y) => y.response).length, noResponse: e.filter((y) => !y.response && y.status !== 'closed — converted').length, converted: n(e, 'closed — converted') };
    })(),
    loss: (() => {
      const l = R('loss');
      const sum = (list, k) => Math.round(list.reduce((s, y) => s + (Number(y[k]) || 0), 0));
      const approved = l.filter((y) => y.status === 'approved — order placed');
      return { total: l.length, loss: sum(l, 'lossTotal'), approvedLoss: sum(approved, 'lossTotal'), approved: approved.length, waiting: n(l, 'waiting for approval'), rejected: n(l, 'rejected') };
    })(),
  };
}

// ---- cells ----
export const statusVariant = (s) =>
  /cancel|not delivered|failed|never answered|declined/.test(s) ? 'bad'
    : /waiting/.test(s) ? 'wait'
    : /created|placed|approved|settled|issued|fixed|already correct|booked|answered|^sent$|^done$|punched|PDC entered|delivered late/.test(s) ? 'ok'
    : /reject|refused|not received|expired|inactive|not on portal/.test(s) ? 'bad'
    : /checking|open/.test(s) ? 'wait'
    : 'info';
export const Status = ({ s }) => <Badge variant={statusVariant(String(s || ''))}>{s}</Badge>;
// A note under a cell: two lines at most, so a long portal message does not widen the table (the whole note is in the
// opened row).
const Sub = ({ children }) => <div className="mt-1 line-clamp-2 max-w-[240px] break-words text-xs text-muted-foreground">{children}</div>;
export const Dash = () => <span className="text-muted-foreground">—</span>;
// "12 Nov" over "12:04 pm": two tidy lines in a narrow column.
const Done = ({ iso }) => {
  if (!iso) return <Dash />;
  const [d, t] = String(when(iso)).split(', ');
  return (
    <span className="num block whitespace-nowrap leading-5">
      {d}
      {t ? <span className="block text-xs text-muted-foreground">{t}</span> : null}
    </span>
  );
};
const Money = ({ v }) => <span className="whitespace-nowrap tabular-nums">{rs(v)}</span>;
const B = ({ children }) => <span className="font-medium">{children || '—'}</span>;
export function Portal({ s, sub }) {
  if (!s) return <Dash />;
  const v = /^(on portal|invoiced|dispatched|delivered|approved|allocated|closed)$/i.test(s) ? 'ok' : /not found|refused|rejected|inactive|cancel/i.test(s) ? 'bad' : /pending|waiting|not on portal yet/i.test(s) ? 'wait' : 'info';
  return (
    <>
      <Badge variant={v}>{s}</Badge>
      {sub ? <Sub>{sub}</Sub> : null}
    </>
  );
}
const Tez = ({ c }) => {
  if (!c.tezStatus) return <Dash />;
  if (c.tezCreatedBy)
    return (
      <>
        <Badge variant="ok">on Tez ERP</Badge>
        <Sub>by {c.tezCreatedBy} · {when(c.tezCreatedAt)}</Sub>
      </>
    );
  if (c.tezRejectedBy)
    return (
      <>
        <Badge variant="bad">not made</Badge>
        <Sub>by {c.tezRejectedBy} · {when(c.tezRejectedAt)}{c.tezNote ? ' · ' + c.tezNote : ''}</Sub>
      </>
    );
  return (
    <>
      <Badge variant="wait">not yet</Badge>
      <Sub>waiting for Tez Expert</Sub>
    </>
  );
};
const T = ({ v }) => (v ? <span>{v}</span> : <Dash />);
const Steps = ({ steps }) => (
  <div className="mt-4">
    <div className="mb-2 text-sm font-medium">Every step</div>
    <div className="overflow-hidden rounded-lg border bg-background">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 text-left font-medium">When</th>
            <th className="px-3 py-2 text-left font-medium">Step</th>
            <th className="px-3 py-2 text-left font-medium">Who</th>
            <th className="px-3 py-2 text-left font-medium">Note</th>
          </tr>
        </thead>
        <tbody>
          {(steps || []).length ? (
            steps.map((x, i) => (
              <tr key={i} className="border-t">
                <td className="px-3 py-2 whitespace-nowrap">{when(x.at)}</td>
                <td className="px-3 py-2"><Status s={x.step} /></td>
                <td className="px-3 py-2">{x.who || '—'}</td>
                <td className="px-3 py-2">{x.note || ''}</td>
              </tr>
            ))
          ) : (
            <tr><td colSpan={4} className="px-3 py-3 text-muted-foreground">No steps recorded.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  </div>
);

// [label, value] pairs shown when a row is opened; blanks are left out.
// A FILE FROM THE DASHBOARD (founder, 13 Oct: the shop photo, the order PDF):
// fetched with the dashboard key, then saved — a plain link cannot carry it.
async function downloadFile(url, fallbackName) {
  let key = '';
  try { key = localStorage.getItem('dashKey') || ''; } catch { /* no storage */ }
  const r = await fetch(url, { credentials: 'same-origin', headers: key ? { 'x-dashboard-key': key } : {} });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    alert(j.error || 'Could not download (HTTP ' + r.status + ').');
    return;
  }
  const cd = r.headers.get('Content-Disposition') || '';
  const name = (cd.match(/filename="([^"]+)"/) || [])[1] || fallbackName;
  const blob = await r.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// A PAYMENT'S PHOTOS (founder, 14 Nov), fetched with the dashboard key like any file here; a tap downloads one.
const PAY_KIND = { upi: 'UPI', cheque: 'Cheque', bank: 'Bank transfer', cash: 'Cash' };
function PaymentPhoto({ name }) {
  const [src, setSrc] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let url = null;
    let live = true;
    let key = '';
    try { key = localStorage.getItem('dashKey') || ''; } catch { /* no storage */ }
    fetch('/api/dashboard/payment-photo/' + encodeURIComponent(name), { credentials: 'same-origin', headers: key ? { 'x-dashboard-key': key } : {} })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => { if (!live) return; url = URL.createObjectURL(b); setSrc(url); })
      .catch(() => live && setFailed(true));
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [name]);
  if (failed) return <span className="text-xs text-muted-foreground">photo not available</span>;
  if (/\.pdf$/i.test(name)) return <button type="button" className="text-xs underline" onClick={() => downloadFile('/api/dashboard/payment-photo/' + encodeURIComponent(name) + '?download=1', name)}>⬇ {name}</button>;
  return src ? (
    <button type="button" title="Download" onClick={() => downloadFile('/api/dashboard/payment-photo/' + encodeURIComponent(name) + '?download=1', name)} className="block">
      <img src={src} alt={name} className="h-40 w-auto rounded-md border border-border object-contain" />
    </button>
  ) : <span className="text-xs text-muted-foreground">loading photo…</span>;
}
function PaymentPhotos({ names }) {
  if (!names || !names.length) return null;
  return <div className="mt-3 flex flex-wrap gap-3">{names.map((n) => <PaymentPhoto key={n} name={n} />)}</div>;
}

// AN APPROVAL SENT AGAIN (founder, 30 Oct): one the approver ignored, or one that
// failed on the portal. Goes to the approvers of that kind; says who got it.
async function resendApproval(id) {
  if (!window.confirm('Send ' + id + ' to the approver again?')) return;
  let key = '';
  try { key = localStorage.getItem('dashKey') || ''; } catch { /* no storage */ }
  try {
    const r = await fetch('/api/approvals/resend-one', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(key ? { 'x-dashboard-key': key } : {}) }, body: JSON.stringify({ id }) });
    const j = await r.json().catch(() => ({}));
    const miss = (j.notReached || []).map((x) => x.name + ' — ' + x.why).join(' | ');
    alert((j.sent && j.sent.length ? 'Sent again to ' + j.sent.join(', ') + '.' : 'Not sent. ' + (j.why || 'HTTP ' + r.status)) + (miss && j.sent && j.sent.length ? ' Not reached: ' + miss : ''));
  } catch (e) {
    alert('Could not send: ' + (e && e.message ? e.message : e));
  }
}

function Actions({ children }) {
  return <div className="mt-3 flex flex-wrap gap-2">{children}</div>;
}
function ActionButton({ onClick, href, children }) {
  const cls = 'inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-muted cursor-pointer';
  return href
    ? <a className={cls} href={href} target="_blank" rel="noreferrer">{children}</a>
    : <button type="button" className={cls} onClick={(e) => { e.stopPropagation(); onClick(); }}>{children}</button>;
}

// SUPER ADMIN (founder, 30 Oct): signed in with the super-admin key, the dashboard
// can change a customer request's details before it is approved. Set by the page
// from /api/dashboard ("superAdmin").
let SUPER = false;
export const setSuperAdmin = (b) => { SUPER = Boolean(b); };
export const isSuperAdmin = () => SUPER;

// Open the full report (pages/Report.jsx) for an agent ({ agent: phone }) or a customer ({ customer, phone, account }).
export function openReport(q) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q || {})) if (v) p.set(k, String(v));
  history.pushState(null, '', '/dashboard/records/report?' + p.toString());
  dispatchEvent(new PopStateEvent('popstate'));
}

function EditCustomer({ id }) {
  const [form, setForm] = useState(null);
  const [vals, setVals] = useState({});
  const [busy, setBusy] = useState(false);
  const headers = () => {
    let key = '';
    try { key = localStorage.getItem('dashKey') || ''; } catch { /* no storage */ }
    return { 'Content-Type': 'application/json', ...(key ? { 'x-dashboard-key': key } : {}) };
  };
  async function open() {
    setBusy(true);
    try {
      const r = await fetch('/api/approvals/customer/' + encodeURIComponent(id), { credentials: 'same-origin', headers: headers() });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.fields) return alert(j.why || 'Could not open (HTTP ' + r.status + ').');
      setVals(Object.fromEntries(j.fields.map((f) => [f.key, f.value])));
      setForm(j);
    } finally { setBusy(false); }
  }
  async function save() {
    const changes = {};
    for (const f of form.fields) if ((vals[f.key] ?? '') !== f.value) changes[f.key] = vals[f.key] ?? '';
    if (!Object.keys(changes).length) return alert('Nothing changed.');
    if (!window.confirm('Save these changes and send ' + id + ' to the approver again?')) return;
    setBusy(true);
    try {
      const r = await fetch('/api/approvals/edit-customer', { method: 'POST', credentials: 'same-origin', headers: headers(), body: JSON.stringify({ id, changes }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return alert(j.why || 'Not saved (HTTP ' + r.status + ').');
      const sent = j.resent && j.resent.sent && j.resent.sent.length ? 'Sent again to ' + j.resent.sent.join(', ') + '.' : 'Saved, but not sent: ' + ((j.resent && j.resent.why) || 'no approver reached') + ' Use "Send approval again" later.';
      alert('Saved (' + j.changed.map((c) => c.label).join(', ') + '). ' + sent);
      setForm(null);
    } finally { setBusy(false); }
  }
  if (!form) return <Actions><ActionButton onClick={open}>{busy ? '…' : '✏️ Edit details (Super Admin)'}</ActionButton></Actions>;
  return (
    <div className="mt-3 rounded-md border p-3" onClick={(e) => e.stopPropagation()}>
      <div className="mb-2 text-xs font-medium">Edit {id} — the approver gets it again with the changes listed at the end</div>
      <div className="grid gap-2 sm:grid-cols-2">
        {form.fields.map((f) => (
          <label key={f.key} className="text-xs">
            <span className="text-muted-foreground">{f.label}</span>
            <input className="mt-0.5 w-full rounded-md border bg-background px-2 py-1 text-sm" value={vals[f.key] ?? ''} onChange={(e) => setVals((v) => ({ ...v, [f.key]: e.target.value }))} />
          </label>
        ))}
      </div>
      <div className="mt-3 flex gap-2">
        <ActionButton onClick={save}>{busy ? 'Saving…' : '💾 Save + send approval again'}</ActionButton>
        <ActionButton onClick={() => setForm(null)}>Cancel</ActionButton>
      </div>
    </div>
  );
}

// "28.6129, 77.2295" -> a Google Maps link to that pin.
const mapsUrl = (loc) => {
  const m = String(loc || '').match(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
  return m ? `https://www.google.com/maps?q=${m[1]},${m[2]}` : null;
};

export function Details({ pairs, children }) {
  const shown = pairs.filter(([, v]) => v !== null && v !== undefined && v !== '');
  return (
    <div>
      {shown.length ? (
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2 xl:grid-cols-3">
          {shown.map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{k}</dt>
              <dd className="break-words">{String(v)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <div className="text-sm text-muted-foreground">No more details.</div>
      )}
      {children}
    </div>
  );
}

export const TABS = {
  customers: {
    label: 'Customers', statuses: ['created', 'waiting for approval', 'rejected', 'no GST OK — form not finished'],
    cols: ['Requested', 'Customer', 'WhatsApp', 'Status (bot)', 'On the portal', 'Tez ERP', 'Opened by', 'Approved / rejected by', 'Home branch'],
    row: (c) => [
      <Done iso={c.requestedAt} />,
      <><B>{c.customer}</B><Sub>{c.id}</Sub></>,
      <span className="whitespace-nowrap">{c.phone}</span>,
      <>
        <Status s={c.status} />
        {SUPER && c.status === 'waiting for approval' && /^WA-/.test(c.id) ? <Sub>✏️ 🔁 open to edit / send again</Sub> : null}
        {c.approvalNotDelivered ? (
          <div className="mt-1">
            <Badge variant="bad">not delivered to {c.approvalNotDelivered}</Badge>
            <Sub>waiting for them to message the bot</Sub>
          </div>
        ) : null}
      </>,
      <Portal s={c.portalStatus} sub={c.portal && c.portal.account ? 'account ' + c.portal.account : ''} />,
      <Tez c={c} />,
      <T v={c.openedBy} />,
      <T v={c.approvedBy || c.rejectedBy} />,
      <T v={c.homeBranch} />,
    ],
    detail: (c) => (
      <Details
        pairs={[
          ['Portal', c.portalStatus], ['Portal account id', c.portal && c.portal.account], ['Portal name', c.portal && c.portal.name], ['Portal dealer', c.portal && c.portal.dealer], ['Accounts on this number', c.portal && c.portal.accounts],
          ['GSTIN', c.gst], ['Business type', c.businessType], ['Contact', c.contactPerson], ['Contact phone', c.contactPhone],
          ['Email', c.email], ['Email on the form (changed since in Odoo)', c.emailOnForm], ['Address', c.address], ['Home branch', c.homeBranch], ['Location', c.location],
          ['Owner DOB', c.dob], ['Bank', c.bank], ['Portal login', c.portalLogin], ['Odoo partner', c.odooPartner],
          ['Opened by', c.openedBy], ['Approved by', c.approvedBy], ['Rejected by', c.rejectedBy], ['Decided', when(c.decidedAt)],
          ['Tez ERP', c.tezStatus], ['Made on Tez ERP by', c.tezCreatedBy], ['Made on Tez ERP', c.tezCreatedAt ? when(c.tezCreatedAt) : null], ['Not made on Tez ERP by', c.tezRejectedBy], ['Tez ERP reason', c.tezNote], ['Note', c.note],
        ]}
      >
        {SUPER && c.status === 'waiting for approval' && /^WA-/.test(c.id) ? <EditCustomer id={c.id} /> : null}
        {c.customer ? (
          <Actions>
            <ActionButton onClick={() => openReport({ customer: c.customer, phone: String(c.phone || '').replace(/\D/g, '').slice(-10), account: c.portal && c.portal.account })}>📊 Full report</ActionButton>
            {SUPER && c.status === 'waiting for approval' && /^WA-/.test(c.id) ? <ActionButton onClick={() => resendApproval(c.id)}>🔁 Send approval again</ActionButton> : null}
            {c.hasPhoto ? <ActionButton onClick={() => downloadFile('/api/dashboard/shop-photo/' + encodeURIComponent(c.id), (c.customer || c.id) + ' - shop photo.jpg')}>⬇ Download shop photo</ActionButton> : null}
            {mapsUrl(c.location) ? <ActionButton href={mapsUrl(c.location)}>📍 Shop location on Google Maps</ActionButton> : null}
          </Actions>
        ) : null}
      </Details>
    ),
  },
  orders: {
    label: 'Orders', statuses: ['placed', 'waiting for approval', 'waiting for payment', 'waiting for portal', 'rejected', 'refused by portal', 'cancelled on portal'],
    cols: ['When', 'Order', 'Customer', 'Placed by', 'Status (bot)', 'On the portal', 'Approved / rejected by', 'Portal order', 'Amount'],
    row: (o) => [
      <Done iso={o.at} />,
      <span className="whitespace-nowrap font-mono text-xs">{o.id}</span>,
      <B>{o.customer}</B>,
      <T v={o.placedBy} />,
      <>
        <Status s={o.status} />
        {(o.status === 'refused by portal' || o.status === 'cancelled on portal') && o.note ? <Sub>{o.note}</Sub> : null}
      </>,
      <Portal s={o.portalStage} sub={o.portal ? [o.portal.invoiceNo ? 'inv ' + o.portal.invoiceNo : '', o.portal.discount ? 'disc ' + o.portal.discount : ''].filter(Boolean).join(' · ') : ''} />,
      <T v={o.approvedBy || o.rejectedBy} />,
      <T v={o.portalOrder} />,
      <Money v={o.amount} />,
    ],
    detail: (o) => (
      <Details
        pairs={[
          ['Parts', o.lines], ['Customer portal id', o.customerId], ['Payment hold', o.paymentHold], ['Note', o.note],
          ['Portal status', o.portal && o.portal.status], ['DO status', o.portal && o.portal.doStatus], ['Invoice', o.portal && [o.portal.invoice, o.portal.invoiceNo].filter(Boolean).join(' · ')],
          ['Dispatch', o.portal && [o.portal.dispatch, o.portal.dispatchedAt ? when(o.portal.dispatchedAt) : ''].filter(Boolean).join(' · ')], ['Odoo SO', o.portal && o.portal.odooSo],
          ['Portal total', o.portal && o.portal.total != null ? rs(o.portal.total) : null], ['Discount on the portal', o.portal && o.portal.discount],
        ]}
      >
        {o.portalOrder ? (
          <Actions>
            {String(o.portalOrder).split('/').map((n) => n.trim()).filter(Boolean).map((n) => (
              <ActionButton key={n} onClick={() => downloadFile('/api/dashboard/order-pdf/' + encodeURIComponent(n), 'Order ' + n + '.pdf')}>⬇ Order PDF — {n}</ActionButton>
            ))}
            {o.customer ? <ActionButton onClick={() => openReport({ customer: o.customer, account: o.customerId })}>📊 Customer report</ActionButton> : null}
          </Actions>
        ) : o.customer ? (
          <Actions><ActionButton onClick={() => openReport({ customer: o.customer, account: o.customerId })}>📊 Customer report</ActionButton></Actions>
        ) : null}
      </Details>
    ),
  },
  discounts: {
    label: 'Discounts', statuses: ['approved', 'waiting for Super Admin', 'waiting for approval', 'expired', 'rejected', 'inactive on portal', 'not on portal'],
    cols: ['Requested', 'Request', 'Customer', 'Asked', 'Created by', 'Status (portal)', 'Portal rule'],
    row: (d) => [
      <Done iso={d.requestedAt} />,
      <span className="whitespace-nowrap font-mono text-xs">{d.id} {d.source === 'portal' ? <Badge variant="info" className="ml-1 font-sans">portal</Badge> : null}</span>,
      <B>{d.customer}</B>,
      <T v={d.asked} />,
      <T v={d.createdBy} />,
      <><Status s={d.status} />{SUPER && d.status === 'waiting for approval' && /^(DSC|DSB|CLD)-/.test(d.id) ? <Sub>🔁 open to send again</Sub> : null}</>,
      d.portal && d.portal.rule ? <span>#{d.portal.rule} · {d.portal.on || ''} {d.portal.value || ''}</span> : <Dash />,
    ],
    detail: (d) => (
      <Details
        pairs={[
          ['Result', d.result], ['Decided', when(d.decidedAt)],
          ['Portal rule', d.portal && d.portal.rule], ['Portal name', d.portal && d.portal.name], ['Portal approval', d.portal && d.portal.approval],
          ['Valid from', d.portal && d.portal.validFrom ? when(d.portal.validFrom) : null], ['Valid to', d.portal && d.portal.validTo ? when(d.portal.validTo) : null], ['Dealer id', d.portal && d.portal.dealer],
        ]}
      >
        {SUPER && d.status === 'waiting for approval' && /^(DSC|DSB|CLD)-/.test(d.id) ? (
          <Actions>
            <ActionButton onClick={() => resendApproval(d.id)}>🔁 Send approval again</ActionButton>
          </Actions>
        ) : null}
      </Details>
    ),
  },
  payments: {
    label: 'Payments', statuses: ['settled', 'checking', 'waiting for payment', 'not received'],
    cols: ['When', 'Request', 'Customer', 'Sent by', 'From', 'Paid', 'UPI ref / cheque no.', 'Due', 'Status', 'Checked by'],
    row: (p) => [
      <Done iso={p.at} />,
      <span className="whitespace-nowrap font-mono text-xs">{p.id}</span>,
      <B>{p.customer}</B>,
      p.sentBy ? <><B>{p.sentBy}</B><Sub>{[p.sentByRole, p.sentByPhone && p.sentBy !== '+' + p.sentByPhone ? '+' + p.sentByPhone : null].filter(Boolean).join(' · ')}</Sub></> : <Dash />,
      p.from ? <><T v={p.from} />{p.fromType ? <Sub>{p.fromType === 'group' ? 'group' : 'direct message'}</Sub> : null}</> : <Dash />,
      p.paidAmount != null || p.photoAmount != null ? <><Money v={p.paidAmount != null ? p.paidAmount : p.photoAmount} />{p.payKind ? <Sub>{PAY_KIND[p.payKind] || p.payKind}{p.bank ? ' · ' + p.bank : ''}</Sub> : null}</> : <Dash />,
      p.txnNo ? <span className="whitespace-nowrap font-mono text-xs">{p.txnNo}</span> : <Dash />,
      <Money v={p.due} />,
      <Status s={p.status} />,
      <T v={p.checkedBy} />,
    ],
    detail: (p) => (
      <Details pairs={[['Paid by', PAY_KIND[p.payKind] || p.payKind], ['Amount on the photo', p.paidAmount != null ? '₹' + Number(p.paidAmount).toLocaleString('en-IN') : null], ['UPI ref / cheque no.', p.txnNo], ['Bank', p.bank], ['Date on the photo', p.photoDate], ['They wrote', p.wrote], ['Sent by', p.sentBy ? p.sentBy + (p.sentByPhone && p.sentBy !== '+' + p.sentByPhone ? ' (+' + p.sentByPhone + ')' : '') + (p.sentByRole ? ' — ' + p.sentByRole : '') : null], ['From', p.from], ['Detail', p.detail], ['Received', p.received], ['Due after', p.dueAfter != null ? '₹' + Number(p.dueAfter).toLocaleString('en-IN') : null], ['Checked', when(p.decidedAt)]]}>
        <PaymentPhotos names={p.photos} />
      </Details>
    ),
  },
  cash: {
    label: 'Cash collected', statuses: ['waiting for accounts', 'approved', 'rejected'],
    cols: ['Received', 'Agent', 'Customer', 'Cash', 'Status', 'Checked by'],
    row: (c) => [
      <Done iso={c.at} />,
      <><B>{c.agent}</B>{c.agentPhone ? <Sub>+{c.agentPhone}</Sub> : null}</>,
      <><B>{c.customer}</B>{c.accountId ? <Sub>account {c.accountId}</Sub> : <Sub>not confirmed — ask the agent</Sub>}</>,
      <Money v={c.amount} />,
      <Status s={c.status} />,
      <T v={c.decidedBy} />,
    ],
    detail: (c) => <Details pairs={[['Request', c.id], ['Agent wrote', c.note], ['Noted', when(c.notedAt)], ['Checked', when(c.decidedAt)]]} />,
  },
  creditNotes: {
    label: 'Credit notes', statuses: ['waiting for accounts', 'waiting for approval', 'approved, waiting for accounts', 'issued', 'rejected'],
    cols: ['Requested', 'Request', 'Customer', 'Requested by', 'Via', 'Sent to', 'Status', 'Done by', 'Done', 'CN number'],
    row: (c) => [
      <Done iso={c.requestedAt} />,
      <span className="whitespace-nowrap font-mono text-xs">{c.id}</span>,
      <B>{c.customer}</B>,
      <T v={c.requestedBy} />,
      <T v={c.via} />,
      (c.sentTo || []).length ? (
        <div className="space-y-1">{c.sentTo.map((x, i) => <div key={i} className="whitespace-nowrap">{x.name} <Status s={x.status} /></div>)}</div>
      ) : <Dash />,
      <Status s={c.status} />,
      <T v={c.issuedBy} />,
      <Done iso={c.issuedAt} />,
      <T v={c.cnNumber} />,
    ],
    detail: (c) => (
      <Details pairs={[[c.voice ? 'Voice note says' : "Request (agent's words)", c.request], ['Reason', c.reason], ['Amount / parts', c.amount], ['Bill / order', c.bill], ['Why rejected', c.why]]}>
        <Steps steps={c.steps} />
      </Details>
    ),
  },
  mrp: {
    label: 'MRP reports', statuses: ['open', 'fixed', 'already correct'],
    cols: ['Reported', 'Report', 'Part', 'Reported by', 'Status', 'MRP when reported', 'New MRP', 'Remark', 'Closed by', 'Closed'],
    row: (m) => [
      <Done iso={m.requestedAt} />,
      <span className="whitespace-nowrap font-mono text-xs">{m.id}</span>,
      <B>{m.part}</B>,
      <T v={m.reportedBy} />,
      <Status s={m.status} />,
      m.oldMrp ? <Money v={m.oldMrp} /> : <span className="text-muted-foreground">not read</span>,
      m.newMrp ? <Money v={m.newMrp} /> : m.status === 'fixed' ? <span className="text-muted-foreground">not given</span> : <Dash />,
      m.remark ? <Badge variant={m.change === 'increased' ? 'wait' : m.change === 'decreased' ? 'info' : m.change === 'same' ? (m.status === 'fixed' ? 'bad' : 'ok') : 'info'}>{m.remark}</Badge> : <Dash />,
      <T v={m.closedBy} />,
      <Done iso={m.decidedAt} />,
    ],
    detail: (m) => <Details pairs={[['They said', m.said], ['Closed', when(m.decidedAt)], ['New MRP read from the portal', when(m.mrpReadAt)], ['Remark', m.remark]]} />,
  },
  advance: {
    label: 'Advance orders', statuses: ['waiting for customer', 'waiting for purchase', 'waiting for agent', 'waiting for loss approval', 'booked', 'declined', 'no vendor', 'refused by portal', 'loss rejected', 'cancelled at purchase'],
    cols: ['Offered', 'Order', 'Customer', 'Punched by', 'Parts / ETA', 'Status', 'Result', 'Booked / declined'],
    row: (a) => [<Done iso={a.at} />, <span className="whitespace-nowrap font-mono text-xs">{a.id}</span>, <B>{a.customer}</B>, <T v={a.offeredBy} />, <T v={a.offer} />, <Status s={a.status} />, <T v={a.result} />, <Done iso={a.decidedAt} />],
    detail: (a) => (
      <Details pairs={[['Decided', when(a.decidedAt)], ['Portal order', a.portalOrder]]}>
        {a.portalOrder ? (
          <Actions>
            {String(a.portalOrder).split('/').map((n) => n.trim()).filter(Boolean).map((n) => (
              <ActionButton key={n} onClick={() => downloadFile('/api/dashboard/order-pdf/' + encodeURIComponent(n), 'Advance order ' + n + '.pdf')}>⬇ SO PDF — {n}</ActionButton>
            ))}
          </Actions>
        ) : null}
      </Details>
    ),
  },
  experts: {
    label: 'Expert questions', statuses: ['waiting', 'waiting (customer told)', 'answered', 'never answered', 'closed'],
    cols: ['Asked', 'Question', 'Customer', 'About', 'Asked to', 'Status', 'Answered by', 'Answer', 'Answered', 'Took'],
    row: (x) => [
      <Done iso={x.requestedAt} />,
      <span className="whitespace-nowrap font-mono text-xs">{x.id}</span>,
      <B>{x.customer}</B>,
      <span className="line-clamp-3 max-w-[280px]">{x.question}</span>,
      <T v={x.askedTo} />,
      <Status s={x.status} />,
      <T v={x.answeredBy} />,
      <span className="line-clamp-3 max-w-[280px]">{x.answer || '—'}</span>,
      <Done iso={x.decidedAt} />,
      x.minutes != null ? <span className="whitespace-nowrap">{x.minutes} min</span> : <Dash />,
    ],
    detail: (x) => <Details pairs={[['Question', x.question], ['Answer', x.answer], ['Why a person', x.reason], ['Detail', x.detail], ['Answered', when(x.decidedAt)]]} />,
  },
  cheques: {
    label: 'Cheques', statuses: ['with accounts', 'entered', 'entered, still due', 'entered, waiting for confirm', 'order punched', 'order kept'],
    cols: ['Sent', 'Cheque', 'Customer', 'Agent', 'Status', 'Amount', 'Entered by', 'PDC entered', 'Due after', 'Order', 'Punched by'],
    row: (c) => [
      <Done iso={c.at} />,
      <span className="whitespace-nowrap font-mono text-xs">{c.id}</span>,
      <B>{c.customer}</B>,
      <T v={c.agent} />,
      <Status s={c.status} />,
      c.amount ? <Money v={c.amount} /> : <Dash />,
      <T v={c.enteredBy} />,
      <Done iso={c.enteredAt} />,
      c.dueAfter != null ? <Money v={c.dueAfter} /> : <Dash />,
      <T v={c.orders} />,
      c.punchedBy ? <>{c.punchedBy}<Sub>{when(c.punchedAt)}</Sub></> : <Dash />,
    ],
    detail: (c) => (
      <Details pairs={[['Customer phone', c.phone], ['Due when sent', c.dueAtSend != null ? rs(c.dueAtSend) : null], ['Cheque', c.cheque], ['Result', c.result]]}>
        <Steps steps={c.steps} />
      </Details>
    ),
  },
  reports: {
    label: 'Reports', statuses: ['sent', 'not delivered', 'failed', 'waiting for them to write', 'delivered late'],
    cols: ['Sent', 'Report', 'For day', 'To', 'Status', 'Summary'],
    row: (r) => [
      <Done iso={r.at} />,
      <B>{r.report}</B>,
      <T v={r.day} />,
      <>{r.to}<Sub>+{r.phone}</Sub></>,
      <><Status s={r.status} />{r.note ? <Sub>{r.note}</Sub> : null}</>,
      <span className="line-clamp-3 max-w-[360px]">{r.detail || ''}</span>,
    ],
    detail: (r) => <Details pairs={[['Summary', r.detail], ['Delivered late', when(r.deliveredLateAt)], ['Note', r.note]]} />,
  },
  // CUSTOMER ENQUIRIES (founder, 16 Oct): the customer's agent, who the
  // message went to, WhatsApp's ticks, the agent's answer, the customer after.
  enquiries: {
    label: 'Enquiries', statuses: ['sent', 'accepted', 'talked — will order', 'talked — rate only', 'talked — wants account', 'not reached', 'not interested', 'closed — converted'],
    cols: ['When', 'Customer', 'Enquiry', 'Agent', 'Sent to', 'WhatsApp', 'Response', 'Customer after'],
    row: (x) => [
      <><Done iso={x.requestedAt} /><Sub><span className="font-mono">{x.id}</span></Sub></>,
      <><B>{x.customer}</B><Sub>+{x.phone}</Sub><Sub>{x.account ? 'account ' + x.account : 'no account'}</Sub></>,
      <><B>{x.about}</B>{x.words ? <Sub>"{x.words}"</Sub> : null}</>,
      x.agentMapped ? <T v={x.agent} /> : <Badge variant="wait">none mapped</Badge>,
      <><T v={x.sentTo} /><Sub>{x.passedBy ? 'passed on by ' + x.passedBy : x.agentMapped ? 'own agent' : 'fallback'}</Sub></>,
      x.readAt ? <Badge variant="ok">read {when(x.readAt)}</Badge> : x.deliveredAt ? <Badge variant="info">delivered {when(x.deliveredAt)}</Badge> : <Dash />,
      x.response ? (
        <><Status s={x.response} /><Sub>{x.responseBy} {when(x.decidedAt)}</Sub>{x.note ? <Sub>"{x.note}"</Sub> : null}</>
      ) : x.acceptedBy ? (
        <><Badge variant="info">accepted by {x.acceptedBy}</Badge>{x.askedAt ? <Sub>asked {when(x.askedAt)}</Sub> : null}</>
      ) : (
        <><Badge variant="bad">none yet</Badge>{x.askedAt ? <Sub>asked {when(x.askedAt)}</Sub> : null}</>
      ),
      x.after ? <>{x.after}{x.customerWroteAt ? <Sub>{when(x.customerWroteAt)}</Sub> : null}</> : <span className="text-muted-foreground">no message</span>,
    ],
    detail: (x) => (
      <Details
        pairs={[
          ['Customer phone', x.phone], ['Account', x.account], ['Agent (portal)', x.agent || 'none mapped'], ['Sent to', x.sentTo], ['Sent to phone', x.sentToPhone],
          ['Delivered', when(x.deliveredAt)], ['Read', when(x.readAt)], ['Accepted', x.acceptedBy ? x.acceptedBy + ' · ' + when(x.acceptedAt) : null], ['Agent note', x.note], ['Customer last wrote', x.customerWrote], ['Message sent', x.message],
        ]}
      >
        <Steps steps={x.steps} />
      </Details>
    ),
  },
  // LOSS BILLING (founder, 24 Oct): which customer's order went for a loss
  // billing request, placed by whom, and every part with its price, our cost
  // and the loss on it. Cost is shown here only — never in the sales chat.
  loss: {
    label: 'Loss billing', statuses: ['waiting for approval', 'approved — order placed', 'placed — portal saw no loss', 'rejected', 'cancelled on portal', 'not placed'],
    cols: ['Sent', 'Order', 'Customer', 'Placed by', 'Request', 'Status', 'Parts at a loss', 'Selling (incl. GST)', 'Our cost', 'Loss', 'Portal order'],
    row: (x) => [
      <Done iso={x.at} />,
      <span className="whitespace-nowrap font-mono text-xs">{x.id}</span>,
      <><B>{x.customer}</B>{x.customerId ? <Sub>account {x.customerId}</Sub> : null}</>,
      <T v={x.placedBy} />,
      <><T v={x.request} /><Sub>{x.via}</Sub></>,
      <><Status s={x.status} />{x.approvedBy || x.rejectedBy ? <Sub>by {x.approvedBy || x.rejectedBy}</Sub> : null}</>,
      <div className="space-y-0.5">
        {(x.partRows || []).map((p) => (
          <div key={p.partNo} className="break-all"><span className="font-mono text-xs">{p.partNo}</span> <span className="whitespace-nowrap text-muted-foreground">× {p.qty}</span></div>
        ))}
      </div>,
      <Money v={x.sellValue} />,
      <Money v={x.costValue} />,
      <span className="whitespace-nowrap font-semibold tabular-nums text-bad">{rs(x.lossTotal)}</span>,
      <T v={x.portalOrder} />,
    ],
    detail: (x) => (
      <Details pairs={[['Customer portal id', x.customerId], ['Sent via', x.via], ['Approval request', x.request], ['Approved by', x.approvedBy], ['Rejected by', x.rejectedBy], ['Approved', when(x.decidedAt)], ['Portal order', x.portalOrder]]}>
        <div className="mt-4">
          <div className="mb-2 text-sm font-medium">Parts sold below cost</div>
          <div className="overflow-x-auto rounded-lg border bg-background">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  {['Part no.', 'Qty', 'Discount', 'Price / pc (incl. GST)', 'Price / pc (ex-GST)', 'Our cost / pc', 'Loss / pc', 'Loss'].map((h) => (
                    <th key={h} className="px-3 py-2 text-left font-medium whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(x.partRows || []).map((p) => (
                  <tr key={p.partNo} className="border-t">
                    <td className="px-3 py-2 font-mono text-xs">{p.partNo}</td>
                    <td className="px-3 py-2 tabular-nums">{p.qty}</td>
                    <td className="px-3 py-2 tabular-nums">{p.discount ? p.discount + '%' : '—'}</td>
                    <td className="px-3 py-2"><Money v={p.sell} /></td>
                    <td className="px-3 py-2"><Money v={p.sellEx} /></td>
                    <td className="px-3 py-2"><Money v={p.cost} /></td>
                    <td className="px-3 py-2"><Money v={p.lossUnit} /></td>
                    <td className="px-3 py-2 font-semibold">{p.underMarginOnly ? <span className="text-wait">under the minimum margin</span> : <span className="text-bad"><Money v={p.loss} /></span>}</td>
                  </tr>
                ))}
                <tr className="border-t bg-muted/30 font-semibold">
                  <td className="px-3 py-2" colSpan={7}>Total loss on this order</td>
                  <td className="px-3 py-2 text-bad"><Money v={x.lossTotal} /></td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </Details>
    ),
  },
};
