// ONE AGENT OR ONE CUSTOMER, EVERYTHING (founder, 17 Nov: "if i click on any sales agent /customer it give
// complete detail like a report of that agent how much customer he create, discount, order , order amount,
// customer of agent, payment, advance order..etc like everything in one tab also i want custom date and time to
// get report").
//
// Built from the dashboard's own records (/api/dashboard, the same rows every tab shows), so the numbers match the
// tabs. An agent's rows are the ones that name him (opened by, placed by, created by, sent by, agent, punched by …);
// a customer's are the ones with that customer's name, number or account. The agent's customers come from the
// portal's agent mapping (/api/agents/customers). Every record counts by when it started (requested / sent / placed)
// inside the chosen from–to date and time.
import { Fragment, useEffect, useMemo, useState } from 'react';
import { ChevronRight, Download, Search, Users, User, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/table';
import { cn, rs, fmtPhone } from '@/lib/utils';
import { TABS } from '@/lib/dashboard.jsx';
export { openReport } from '@/lib/dashboard.jsx';
import { downloadAll } from '@/lib/excel';
import ReportSending from '@/pages/ReportSending.jsx';

const low = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
const ten = (v) => String(v == null ? '' : v).replace(/\D/g, '').slice(-10);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const num = (v) => {
  const n = Number(String(v == null ? '' : v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

// Which fields name the agent, per record type.
const AGENT_FIELDS = {
  customers: ['openedBy'],
  orders: ['placedBy'],
  discounts: ['createdBy'],
  payments: ['sentBy', 'sentByPhone'],
  cash: ['agent', 'agentPhone'],
  creditNotes: ['requestedBy'],
  advance: ['offeredBy'],
  cheques: ['agent', 'punchedBy'],
  enquiries: ['agent', 'sentTo', 'acceptedBy', 'responseBy'],
  loss: ['placedBy'],
  mrp: ['reportedBy'],
};
// Number fields: matched only when the record kept no name — a name kept at the time beats a number two agents may
// since have swapped (founder, 18 Nov).
const PHONE_FIELDS = new Set(['sentByPhone', 'agentPhone', 'punchedBy']);
// The order the sections show in.
const SECTIONS = ['customers', 'orders', 'advance', 'discounts', 'payments', 'cash', 'cheques', 'creditNotes', 'loss', 'enquiries', 'experts', 'mrp'];
// When a record started.
const startOf = (x) => x.requestedAt || x.at || x.decidedAt || null;

// "2026-11-17T09:30" for a datetime-local input, in this browser's time.
const local = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const QUICK = [
  ['today', 'Today', () => [dayStart(new Date()), null]],
  ['yesterday', 'Yesterday', () => { const t = dayStart(new Date()); return [new Date(+t - 864e5), t]; }],
  ['7d', '7 days', () => [new Date(+dayStart(new Date()) - 6 * 864e5), null]],
  ['30d', '30 days', () => [new Date(+dayStart(new Date()) - 29 * 864e5), null]],
  ['month', 'This month', () => { const n = new Date(); return [new Date(n.getFullYear(), n.getMonth(), 1), null]; }],
  ['lastmonth', 'Last month', () => { const n = new Date(); return [new Date(n.getFullYear(), n.getMonth() - 1, 1), new Date(n.getFullYear(), n.getMonth(), 1)]; }],
  ['all', 'All time', () => [null, null]],
];

// The agent: his name as a whole word, or his number.
function agentMatcher(a) {
  const name = low(a.name);
  const re = name ? new RegExp('(^|[^a-z])' + esc(name) + '($|[^a-z])', 'i') : null;
  const p = ten(a.phone);
  return (v) => {
    if (v == null || v === '') return false;
    const s = String(v);
    if (re && re.test(s)) return true;
    return Boolean(p && ten(s) === p && s.replace(/\D/g, '').length >= 10);
  };
}
// The customer: the same name, or the same number or account.
function customerMatcher(c) {
  const name = low(c.name);
  const p = ten(c.phone);
  const acct = c.account ? String(c.account) : '';
  return (x) =>
    Boolean(
      (name && low(x.customer) === name) ||
        (p && [x.phone, x.customerPhone, x.from].some((v) => v && ten(v) === p && String(v).replace(/\D/g, '').length >= 10)) ||
        (acct && [x.accountId, x.customerId, x.account, x.portal && x.portal.account].some((v) => v != null && String(v) === acct)),
    );
}

// Every customer the dashboard knows, once each: name, number, account.
function customerIndex(data) {
  const seen = new Map();
  for (const k of SECTIONS) {
    for (const x of (data && data[k]) || []) {
      const name = String(x.customer || '').trim();
      if (!name) continue;
      const key = low(name);
      const e = seen.get(key) || { name, phone: null, account: null, n: 0 };
      e.n++;
      if (!e.phone && x.phone && ten(x.phone).length === 10 && k !== 'payments') e.phone = ten(x.phone);
      const acc = x.accountId || x.customerId || (x.portal && x.portal.account) || null;
      if (!e.account && acc) e.account = String(acc);
      seen.set(key, e);
    }
  }
  return [...seen.values()].sort((a, b) => b.n - a.n);
}

function Stat({ label, value, sub, tone }) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <div className="text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">{label}</div>
      <div className={cn('mt-1 text-xl font-semibold tabular-nums', tone)}>{value}</div>
      {sub ? <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div> : null}
    </div>
  );
}

function Section({ k, rows }) {
  const T = TABS[k];
  const [open, setOpen] = useState(() => new Set());
  const [shown, setShown] = useState(10);
  const [folded, setFolded] = useState(false);
  if (!T || !rows.length) return null;
  const byStatus = {};
  for (const x of rows) byStatus[x.status || '—'] = (byStatus[x.status || '—'] || 0) + 1;
  return (
    <Card className="overflow-hidden">
      <button onClick={() => setFolded((f) => !f)} className="flex w-full flex-wrap items-center gap-2 border-b px-4 py-3 text-left cursor-pointer hover:bg-muted/40">
        <ChevronRight className={cn('h-4 w-4 text-muted-foreground transition-transform', !folded && 'rotate-90')} />
        <span className="font-semibold">{T.label}</span>
        <Badge variant="secondary" className="tabular-nums">{rows.length}</Badge>
        <span className="flex flex-wrap gap-1">
          {Object.entries(byStatus).map(([s, n]) => <span key={s} className="text-xs text-muted-foreground">{s} {n} ·</span>)}
        </span>
      </button>
      {folded ? null : (
        <div className="overflow-x-auto scroll-thin">
          <table className="w-full min-w-[860px] text-[13px]">
            <thead className="bg-card">
              <tr className="border-b">
                <th className="w-8" />
                {T.cols.map((c) => <th key={c} className="h-9 px-2.5 text-left text-[11px] font-semibold uppercase leading-tight tracking-[0.06em] text-muted-foreground">{c}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, shown).map((x, i) => {
                const id = k + ':' + (x.id || x.at || i);
                const isOpen = open.has(id);
                const toggle = () => setOpen((o) => { const n = new Set(o); n.has(id) ? n.delete(id) : n.add(id); return n; });
                return (
                  <Fragment key={id}>
                    <tr onClick={toggle} className={cn('border-b border-border/70 cursor-pointer hover:bg-accent/70', isOpen && 'bg-accent/70')}>
                      <td className="pl-3 py-2 align-top"><ChevronRight className={cn('h-4 w-4 text-muted-foreground transition-transform', isOpen && 'rotate-90')} /></td>
                      {T.row(x).map((c, j) => <td key={j} className="px-2.5 py-2 align-top">{c}</td>)}
                    </tr>
                    {isOpen ? (
                      <tr className="border-b bg-page/70"><td colSpan={T.cols.length + 1} className="px-11 py-4">{T.detail ? T.detail(x) : null}</td></tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          {rows.length > shown ? (
            <div className="flex items-center justify-center gap-3 border-t p-2.5 text-sm text-muted-foreground">
              Showing {shown} of {rows.length}
              <Button variant="outline" size="sm" onClick={() => setShown((n) => n + 50)}>Show more</Button>
              <Button variant="ghost" size="sm" onClick={() => setShown(rows.length)}>Show all</Button>
            </div>
          ) : null}
        </div>
      )}
    </Card>
  );
}

export default function Report({ data, dashKey }) {
  const q0 = new URLSearchParams(location.search);
  const [kind, setKind] = useState(q0.get('customer') ? 'customer' : 'agent');
  const [agents, setAgents] = useState(null);
  const [agentPhone, setAgentPhone] = useState(q0.get('agent') || '');
  const [cust, setCust] = useState(q0.get('customer') ? { name: q0.get('customer'), phone: q0.get('phone') || null, account: q0.get('account') || null } : null);
  const [typed, setTyped] = useState('');
  const [quick, setQuick] = useState('30d');
  const [from, setFrom] = useState(() => local(QUICK.find((x) => x[0] === '30d')[2]()[0]));
  const [to, setTo] = useState('');
  const [mapped, setMapped] = useState(null);
  const [err, setErr] = useState('');
  const hdr = dashKey ? { 'x-dashboard-key': dashKey } : {};

  useEffect(() => {
    fetch('/api/agents', { credentials: 'same-origin', headers: hdr })
      .then((r) => r.json())
      .then((j) => setAgents((j.agents || []).slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))))
      .catch((e) => setErr(e.message));
  }, []);
  const agent = (agents || []).find((a) => ten(a.phone) === ten(agentPhone)) || null;
  useEffect(() => {
    setMapped(null);
    if (kind !== 'agent' || !agent) return;
    let gone = false;
    const get = () =>
      fetch('/api/agents/customers?phone=' + encodeURIComponent(agent.phone), { credentials: 'same-origin', headers: hdr })
        .then((r) => r.json())
        .then((j) => { if (!gone) setMapped(j); if (!gone && j.loading) setTimeout(get, 8000); })
        .catch(() => { if (!gone) setMapped({ customers: [] }); });
    get();
    return () => { gone = true; };
  }, [kind, agent && agent.phone]);
  // Kept in the address, so a report can be sent as a link or opened again.
  useEffect(() => {
    const p = new URLSearchParams();
    if (kind === 'agent' && agentPhone) p.set('agent', ten(agentPhone));
    if (kind === 'customer' && cust) { p.set('customer', cust.name); if (cust.phone) p.set('phone', cust.phone); if (cust.account) p.set('account', cust.account); }
    const s = p.toString();
    history.replaceState(null, '', location.pathname + (s ? '?' + s : ''));
  }, [kind, agentPhone, cust]);

  const pickQuick = (k) => {
    const [f, t] = QUICK.find((x) => x[0] === k)[2]();
    setQuick(k);
    setFrom(f ? local(f) : '');
    setTo(t ? local(t) : '');
  };
  const fMs = from ? new Date(from).getTime() : null;
  const tMs = to ? new Date(to).getTime() : null;
  const inTime = (x) => {
    const v = startOf(x);
    if (!fMs && !tMs) return true;
    if (!v) return false;
    const ms = new Date(v).getTime();
    return (!fMs || ms >= fMs) && (!tMs || ms < tMs);
  };

  const customers = useMemo(() => customerIndex(data), [data]);
  const suggestions = useMemo(() => {
    const t = low(typed);
    if (!t) return [];
    const td = typed.replace(/\D/g, '');
    return customers.filter((c) => low(c.name).includes(t) || (td.length >= 4 && c.phone && c.phone.includes(td)) || (c.account && c.account === typed.trim())).slice(0, 12);
  }, [typed, customers]);

  // The rows of every record type for this agent / customer, in the chosen time.
  const rows = useMemo(() => {
    const out = {};
    if (kind === 'agent' && agent) {
      const m = agentMatcher(agent);
      for (const k of SECTIONS) {
        const fields = AGENT_FIELDS[k];
        if (!fields) continue;
        const names = fields.filter((f) => !PHONE_FIELDS.has(f));
        const phones = fields.filter((f) => PHONE_FIELDS.has(f));
        out[k] = ((data && data[k]) || []).filter((x) => (names.some((f) => m(x[f])) || (!names.some((f) => x[f]) && phones.some((f) => m(x[f])))) && inTime(x));
      }
    } else if (kind === 'customer' && cust) {
      const m = customerMatcher(cust);
      for (const k of SECTIONS) out[k] = ((data && data[k]) || []).filter((x) => m(x) && inTime(x));
    }
    return out;
  }, [kind, agent, cust, data, fMs, tMs]);

  const has = kind === 'agent' ? Boolean(agent) : Boolean(cust);
  const R = (k) => rows[k] || [];
  const n = (k, ...st) => R(k).filter((x) => st.includes(x.status)).length;
  const sum = (list, f) => list.reduce((s, x) => s + num(f(x)), 0);
  const placed = R('orders').filter((o) => o.status === 'placed');
  const orderAmt = sum(placed, (o) => o.amount);
  const paid = sum(R('payments'), (p) => (p.paidAmount != null ? p.paidAmount : p.photoAmount));
  const cash = sum(R('cash'), (c) => c.amount);
  const cheq = sum(R('cheques'), (c) => c.amount);

  // The agent's customers, each with what they ordered in this time.
  const book = useMemo(() => {
    if (kind !== 'agent' || !mapped || !mapped.customers) return null;
    const all = (data && data.orders) || [];
    return mapped.customers
      .map((c) => {
        const m = customerMatcher({ name: c.name, phone: c.phone, account: c.id });
        const os = all.filter((o) => o.status === 'placed' && m(o) && inTime(o));
        return { ...c, orders: os.length, amount: sum(os, (o) => o.amount) };
      })
      .sort((a, b) => b.amount - a.amount || b.orders - a.orders || String(a.name || '').localeCompare(String(b.name || '')));
  }, [kind, mapped, data, fMs, tMs]);
  const [bookQ, setBookQ] = useState('');
  const [bookShown, setBookShown] = useState(25);
  const bookRows = (book || []).filter((c) => !bookQ || [c.name, c.phone, c.id, c.city].join(' ').toLowerCase().includes(bookQ.toLowerCase()));

  const openCustomer = (c) => { setKind('customer'); setCust({ name: c.name || String(c.id), phone: c.phone || null, account: c.id ? String(c.id) : c.account || null }); setTyped(''); };
  const title = kind === 'agent' ? (agent ? agent.name || fmtPhone(agent.phone) : '') : cust ? cust.name : '';
  const period = (from ? new Date(from).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'Start') + ' – ' + (to ? new Date(to).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'now');
  const excel = () =>
    downloadAll({
      sheets: SECTIONS.filter((k) => R(k).length && TABS[k]).map((k) => ({ which: k, label: TABS[k].label, rows: R(k) })),
      search: 'report ' + title,
    }).catch((e) => alert('Could not make the Excel file: ' + e.message));

  return (
    <div className="space-y-4">
      {/* Who gets the daily and weekly report PDFs, and when — Super Admin only (founder, 19 Nov). */}
      {data && data.superAdmin ? <ReportSending dashKey={dashKey} /> : null}
      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-md border bg-background p-0.5">
            {[['agent', 'Sales agent', Users], ['customer', 'Customer', User]].map(([v, l, Icon]) => (
              <button key={v} onClick={() => setKind(v)} className={cn('inline-flex items-center gap-1.5 rounded-[4px] px-3 py-1 text-xs font-medium cursor-pointer', kind === v ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground')}>
                <Icon className="h-3.5 w-3.5" />{l}
              </button>
            ))}
          </div>
          {kind === 'agent' ? (
            <Select value={ten(agentPhone)} onChange={(e) => setAgentPhone(e.target.value)} className="min-w-[220px]">
              <option value="">{agents ? 'Choose a sales agent…' : 'Loading agents…'}</option>
              {(agents || []).map((a) => <option key={a.phone} value={ten(a.phone)}>{a.name || fmtPhone(a.phone)}{a.customers != null ? ` · ${a.customers} customers` : ''}</option>)}
            </Select>
          ) : (
            <div className="relative min-w-[260px] flex-1">
              {cust ? (
                <div className="flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm">
                  <span className="font-medium">{cust.name}</span>
                  <span className="text-xs text-muted-foreground">{[cust.phone ? '+91 ' + cust.phone : '', cust.account ? 'account ' + cust.account : ''].filter(Boolean).join(' · ')}</span>
                  <button className="ml-auto cursor-pointer text-muted-foreground hover:text-foreground" onClick={() => setCust(null)} title="Choose another"><X className="h-4 w-4" /></button>
                </div>
              ) : (
                <>
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input className="pl-9" autoFocus placeholder="Customer name, number or account…" value={typed} onChange={(e) => setTyped(e.target.value)} />
                  {suggestions.length ? (
                    <div className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-md border bg-card shadow-lg">
                      {suggestions.map((c) => (
                        <button key={c.name} onClick={() => openCustomer(c)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted cursor-pointer">
                          <span className="font-medium">{c.name}</span>
                          <span className="ml-auto text-xs text-muted-foreground">{[c.phone ? '+91 ' + c.phone : '', c.account ? 'account ' + c.account : ''].filter(Boolean).join(' · ')}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </>
              )}
            </div>
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {QUICK.map(([k, l]) => (
            <button key={k} onClick={() => pickQuick(k)} className={cn('rounded-full border px-2.5 py-1 text-xs cursor-pointer', quick === k ? 'border-foreground bg-foreground text-background' : 'text-muted-foreground hover:text-foreground')}>{l}</button>
          ))}
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>From</span>
            <Input type="datetime-local" className="h-8 w-[200px]" value={from} onChange={(e) => { setFrom(e.target.value); setQuick('custom'); }} />
            <span>to</span>
            <Input type="datetime-local" className="h-8 w-[200px]" value={to} onChange={(e) => { setTo(e.target.value); setQuick('custom'); }} />
            {!to ? <span>(now)</span> : null}
          </div>
        </div>
      </Card>

      {err ? <div className="rounded-md bg-bad-bg px-4 py-2.5 text-sm text-bad">{err}</div> : null}

      {!has ? (
        <div className="p-12 text-center text-sm text-muted-foreground">Choose a {kind === 'agent' ? 'sales agent' : 'customer'} to see the report.</div>
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <div className="text-lg font-semibold">{title}</div>
              <div className="text-xs text-muted-foreground">
                {kind === 'agent' && agent ? fmtPhone(agent.phone) + ' · ' : ''}{period}
              </div>
            </div>
            <Button variant="outline" size="sm" onClick={excel}><Download />Excel</Button>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {kind === 'agent' ? <Stat label="Customers opened" value={n('customers', 'created')} sub={`${R('customers').length} asked · ${n('customers', 'waiting for approval')} waiting · ${n('customers', 'rejected')} rejected`} /> : null}
            {kind === 'agent' ? <Stat label="His customers" value={mapped && mapped.customers ? mapped.customers.length : '…'} sub="mapped on the portal" /> : null}
            {kind === 'agent' ? <Stat label="His customers ordered" value={book ? rs(book.reduce((s, c) => s + c.amount, 0)) || '₹0' : '…'} sub={book ? `${book.reduce((s, c) => s + c.orders, 0)} placed orders, by anyone` : ''} tone="text-ok" /> : null}
            <Stat label={kind === 'agent' ? 'Orders he placed' : 'Orders placed'} value={placed.length} sub={`${R('orders').length} in all · ${n('orders', 'rejected', 'refused by portal', 'cancelled on portal')} not placed`} />
            <Stat label="Order amount" value={rs(orderAmt) || '₹0'} sub="placed orders" tone="text-ok" />
            <Stat label="Advance orders" value={R('advance').length} sub={`${n('advance', 'booked')} booked · ${n('advance', 'declined')} declined`} />
            <Stat label="Discounts" value={R('discounts').length} sub={`${n('discounts', 'approved')} approved · ${n('discounts', 'rejected')} rejected · ${n('discounts', 'waiting for approval', 'waiting for Super Admin')} waiting`} />
            <Stat label="Payments" value={rs(paid) || '₹0'} sub={`${R('payments').length} sent · ${n('payments', 'settled')} settled`} />
            <Stat label="Cash collected" value={rs(cash) || '₹0'} sub={`${R('cash').length} · ${n('cash', 'approved')} approved`} />
            <Stat label="Cheques" value={rs(cheq) || '₹0'} sub={`${R('cheques').length} cheques`} />
            <Stat label="Credit notes" value={R('creditNotes').length} sub={`${n('creditNotes', 'issued')} issued`} />
            <Stat label="Loss billing" value={R('loss').length} sub={`${n('loss', 'approved — order placed')} approved`} />
            <Stat label="Enquiries" value={R('enquiries').length} sub={`${n('enquiries', 'closed — converted', 'talked — will order')} will order / converted`} />
          </div>

          {kind === 'agent' ? (
            <Card className="overflow-hidden">
              <div className="flex flex-wrap items-center gap-3 border-b px-4 py-3">
                <span className="font-semibold">His customers</span>
                <Badge variant="secondary" className="tabular-nums">{book ? book.length : '…'}</Badge>
                <span className="text-xs text-muted-foreground">from the portal's agent mapping · orders and amount in this time · click one for its report</span>
                <div className="relative ml-auto min-w-[200px]">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input className="h-8 pl-9" placeholder="Search his customers…" value={bookQ} onChange={(e) => setBookQ(e.target.value)} />
                </div>
              </div>
              {!book ? (
                <div className="space-y-2 p-4">
                  <Skeleton className="h-8 w-full" /><Skeleton className="h-8 w-full" />
                  {mapped && mapped.loading ? <div className="text-xs text-muted-foreground">Reading the portal's agent mapping…</div> : null}
                </div>
              ) : !bookRows.length ? (
                <div className="p-8 text-center text-sm text-muted-foreground">No customers mapped to {title} on the portal.</div>
              ) : (
                <div className="overflow-x-auto scroll-thin">
                  <table className="w-full min-w-[640px] text-[13px]">
                    <thead><tr className="border-b text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
                      <th className="h-9 px-3">Customer</th><th className="px-3">Mobile</th><th className="px-3">City</th><th className="px-3">Account</th><th className="px-3 text-right">Orders</th><th className="px-3 text-right">Amount</th>
                    </tr></thead>
                    <tbody>
                      {bookRows.slice(0, bookShown).map((c) => (
                        <tr key={c.id} onClick={() => openCustomer(c)} className="border-b border-border/70 cursor-pointer hover:bg-accent/70">
                          <td className="px-3 py-2 font-medium">{c.name || '—'}</td>
                          <td className="px-3 py-2 whitespace-nowrap">{c.phone ? '+91 ' + c.phone : '—'}</td>
                          <td className="px-3 py-2">{c.city || '—'}</td>
                          <td className="px-3 py-2 font-mono text-xs">{c.id}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{c.orders || '—'}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{c.amount ? rs(c.amount) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {bookRows.length > bookShown ? (
                    <div className="flex items-center justify-center gap-3 border-t p-2.5 text-sm text-muted-foreground">
                      Showing {bookShown} of {bookRows.length}
                      <Button variant="outline" size="sm" onClick={() => setBookShown((n) => n + 100)}>Show more</Button>
                      <Button variant="ghost" size="sm" onClick={() => setBookShown(bookRows.length)}>Show all</Button>
                    </div>
                  ) : null}
                </div>
              )}
            </Card>
          ) : null}

          {SECTIONS.map((k) => <Section key={k + (title || '') + fMs + tMs} k={k} rows={R(k)} />)}
          {!SECTIONS.some((k) => R(k).length) ? <div className="p-8 text-center text-sm text-muted-foreground">Nothing recorded for {title} in this time.</div> : null}
        </>
      )}
    </div>
  );
}
