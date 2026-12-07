import { useEffect, useMemo, useState } from 'react';
import { Download, Loader2, RefreshCw, Search, Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Select } from '@/components/ui/input';
import { Table, THead, TBody, TR, TH, TD, Skeleton } from '@/components/ui/table';

// PART TREND, LIVE (founder, 7 Dec: "make a tab in dashboard which show live trend report and it has filter"). Every
// part asked for or ordered, month by month (core/monthTrend via /api/part-trend), filtered and sorted here; the PDF of
// what is shown downloads from the server.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const label = (ym) => MONTHS[Number(String(ym).slice(5)) - 1] + ' ' + String(ym).slice(2, 4);
const n = (v) => Math.round(Number(v) || 0).toLocaleString('en-IN');
const nameOf = (s) => String(s || '').split('|').map((x) => x.trim()).filter((x) => x && !/^#/.test(x)).join(' | ');
const TRENDS = ['all', 'Up', 'Steady', 'Down', 'New'];
const SORTS = [
  ['customers', 'Most customers'],
  ['demand', 'Most demand this month'],
  ['minStock', 'Highest min stock'],
  ['notInStock', 'Most often out of stock'],
  ['orders', 'Most orders'],
];
const PAGE = 100;

export default function PartTrend({ dashKey }) {
  const [from, setFrom] = useState('');
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState('');
  const [trend, setTrend] = useState('all');
  const [stockOut, setStockOut] = useState('all');
  const [minCust, setMinCust] = useState('1');
  const [source, setSource] = useState('all');
  const [sort, setSort] = useState('customers');
  const [shown, setShown] = useState(PAGE);
  const [pdfBusy, setPdfBusy] = useState(false);
  const headers = dashKey ? { 'x-dashboard-key': dashKey } : {};

  const load = (refresh = false) => {
    setBusy(true);
    setErr('');
    const qs = new URLSearchParams();
    if (from) qs.set('from', from);
    if (refresh) qs.set('refresh', '1');
    fetch('/api/part-trend?' + qs, { credentials: 'same-origin', headers })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
        setD(j);
        if (!from) setFrom(j.from);
      })
      .catch((e) => setErr(e.message))
      .finally(() => setBusy(false));
  };
  useEffect(() => load(false), [from]);
  useEffect(() => setShown(PAGE), [q, trend, stockOut, minCust, source, sort, from]);

  const months = (d && d.months) || [];
  const cur = months[months.length - 1];
  const rows = useMemo(() => {
    if (!d) return [];
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const sum = (o) => months.reduce((s, m) => s + (Number(o[m]) || 0), 0);
    const out = d.rows.filter((r) => {
      if (words.length) {
        const hay = (r.part + ' ' + r.name).toLowerCase();
        if (!words.every((w) => hay.includes(w))) return false;
      }
      if (trend !== 'all' && r.trend !== trend) return false;
      if (stockOut === 'yes' && !(r.notInStock > 0)) return false;
      if (stockOut === 'no' && r.notInStock > 0) return false;
      if (r.customers < Number(minCust || 0)) return false;
      if (source === 'asked' && !sum(r.asked)) return false;
      if (source === 'ordered' && !sum(r.ordered)) return false;
      if (source === 'askedNotOrdered' && !(sum(r.asked) && !sum(r.ordered))) return false;
      return true;
    });
    const demand = (r) => Math.max(Number(r.asked[cur]) || 0, Number(r.ordered[cur]) || 0);
    const key = { customers: (r) => r.customers, demand, minStock: (r) => r.minStock, notInStock: (r) => r.notInStock, orders: (r) => r.orders }[sort];
    return out.sort((a, b) => key(b) - key(a) || b.customers - a.customers || demand(b) - demand(a));
  }, [d, q, trend, stockOut, minCust, source, sort, cur]);

  const pdf = async () => {
    setPdfBusy(true);
    try {
      const r = await fetch('/api/part-trend/pdf', { method: 'POST', credentials: 'same-origin', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ from, parts: rows.slice(0, 2000).map((x) => x.part) }) });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || 'HTTP ' + r.status); }
      const cd = r.headers.get('Content-Disposition') || '';
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (cd.match(/filename="([^"]+)"/) || [])[1] || 'Cartrends part trend.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) {
      alert(e.message);
    }
    setPdfBusy(false);
  };

  if (!d && !err) return <div className="space-y-3"><Skeleton className="h-28 w-full" /><Skeleton className="h-96 w-full" /><p className="text-xs text-muted-foreground">Reading this period's enquiries and Dealer Portal orders — this can take a minute.</p></div>;
  const updated = d && d.at ? new Date(d.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '';
  const outCount = rows.filter((r) => r.notInStock > 0).length;

  return (
    <div className="space-y-4">
      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 font-semibold">
              Part trend — enquiries, orders, min stock
              {d && d.partMonth ? <Badge variant="wait">{label(cur)} so far</Badge> : null}
            </div>
            {d ? (
              <div className="mt-0.5 text-xs text-muted-foreground">
                {label(months[0])} to {label(cur)} · {n(d.rows.length)} parts · {n(d.enquiries)} enquiries · {n(d.orders)} orders punched · updated {updated}
                {d.ordersError ? <span className="text-bad"> · Dealer Portal orders could not be read: {d.ordersError}</span> : null}
              </div>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={from} onChange={(e) => setFrom(e.target.value)} title="The period: from this month to today">
              {((d && d.choices) || []).map((m, i) => <option key={m} value={m}>{i === 0 ? `This month (${label(m)})` : `${label(m)} to today`}</option>)}
            </Select>
            <Button variant="outline" size="sm" onClick={() => load(true)} disabled={busy}>{busy ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Refresh</Button>
            <Button size="sm" onClick={pdf} disabled={pdfBusy || !rows.length}>{pdfBusy ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />} PDF ({n(Math.min(rows.length, 2000))})</Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input className="pl-8" placeholder="Search part number, name, car… (e.g. swift filter)" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Select value={trend} onChange={(e) => setTrend(e.target.value)}>
            {TRENDS.map((t) => <option key={t} value={t}>{t === 'all' ? 'Trend: all' : 'Trend: ' + t}</option>)}
          </Select>
          <Select value={stockOut} onChange={(e) => setStockOut(e.target.value)}>
            <option value="all">Stock: all</option>
            <option value="yes">Was out of stock</option>
            <option value="no">Never out of stock</option>
          </Select>
          <Select value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="all">Asked or ordered</option>
            <option value="asked">Asked for</option>
            <option value="ordered">Ordered</option>
            <option value="askedNotOrdered">Asked, never ordered</option>
          </Select>
          <Select value={minCust} onChange={(e) => setMinCust(e.target.value)}>
            {['1', '2', '3', '5', '10'].map((c) => <option key={c} value={c}>{c === '1' ? 'Customers: any' : `Customers: ${c}+`}</option>)}
          </Select>
          <Select value={sort} onChange={(e) => setSort(e.target.value)}>
            {SORTS.map(([k, t]) => <option key={k} value={k}>Sort: {t}</option>)}
          </Select>
        </div>
        <div className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          <span>
            Enq = pieces asked for (bot). Ord = pieces punched on the Dealer Portal (bot + portal; cancelled orders and branch transfers left out). Customers = who asked for it or ordered it in the period. Min stock = average monthly demand (the larger of Enq and Ord), rounded up
            {d && d.partMonth ? `; ${label(cur)} is not over, so for trend and min stock it counts as a whole month at the pace so far` : ''} — a starting figure for purchase; big bulk orders push it up.
          </span>
        </div>
      </Card>

      {err ? <Card className="p-4 text-sm text-bad">{err}</Card> : null}

      <Card className="overflow-x-auto p-0">
        <div className="flex items-center justify-between px-4 py-2 text-xs text-muted-foreground">
          <span>{n(rows.length)} part(s) shown · {n(outCount)} were out of stock when asked</span>
          {busy ? <span className="flex items-center gap-1"><Loader2 className="size-3 animate-spin" /> updating…</span> : null}
        </div>
        <Table>
          <THead>
            <TR>
              <TH className="w-10 text-right">#</TH>
              <TH>Part</TH>
              <TH>Name</TH>
              {months.map((m) => [<TH key={'e' + m} className="text-right">Enq {label(m)}</TH>, <TH key={'o' + m} className="text-right">Ord {label(m)}</TH>])}
              <TH className="text-right">Customers</TH>
              <TH className="text-right">Not in stock</TH>
              <TH className="text-right">Orders</TH>
              <TH>Trend</TH>
              <TH className="text-right">Min stock</TH>
            </TR>
          </THead>
          <TBody>
            {rows.slice(0, shown).map((r, i) => (
              <TR key={r.part}>
                <TD className="text-right text-muted-foreground">{i + 1}</TD>
                <TD className="whitespace-nowrap font-mono text-xs">{r.part}</TD>
                <TD className="min-w-64 text-xs">{nameOf(r.name) || <span className="text-muted-foreground">—</span>}</TD>
                {months.map((m) => [
                  <TD key={'e' + m} className="text-right tabular-nums">{r.asked[m] ? n(r.asked[m]) : <span className="text-muted-foreground">0</span>}</TD>,
                  <TD key={'o' + m} className="text-right tabular-nums">{r.ordered[m] ? n(r.ordered[m]) : <span className="text-muted-foreground">0</span>}</TD>,
                ])}
                <TD className="text-right tabular-nums font-medium">{r.customers}</TD>
                <TD className="text-right tabular-nums">{r.notInStock ? <span className="text-bad">{r.notInStock}</span> : <span className="text-muted-foreground">0</span>}</TD>
                <TD className="text-right tabular-nums">{r.orders}</TD>
                <TD><Badge variant={r.trend === 'Up' ? 'ok' : r.trend === 'Down' ? 'bad' : r.trend === 'New' ? 'wait' : 'info'}>{r.trend}</Badge></TD>
                <TD className="text-right tabular-nums font-semibold">{n(r.minStock)}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
        {!rows.length && d ? <div className="p-8 text-center text-sm text-muted-foreground">No part matches these filters.</div> : null}
        {rows.length > shown ? (
          <div className="p-3 text-center">
            <Button variant="outline" size="sm" onClick={() => setShown(shown + PAGE)}>Show {n(Math.min(PAGE, rows.length - shown))} more · {n(rows.length - shown)} left</Button>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
