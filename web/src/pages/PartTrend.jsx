import { useEffect, useMemo, useState } from 'react';
import { Download, Loader2, RefreshCw, Search, Info, X, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/table';
import { cn } from '@/lib/utils';

// PART TREND, LIVE (founder, 7 Dec: "make a tab in dashboard which show live trend report and it has filter"). Every
// part asked for or ordered, month by month (core/monthTrend via /api/part-trend), filtered and sorted here; the PDF of
// what is shown downloads from the server.
// 8 Dec ("fix it ui/ux"): the figures that decide a purchase (customers, out of stock, trend, min stock) sit next to the
// part, not twelve columns away; one column a month (asked / ordered); the table scrolls under a fixed header; totals
// at the top filter the list; a part with nothing yet in a month not over is "None yet", not "Down".
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const label = (ym) => MONTHS[Number(String(ym).slice(5)) - 1] + ' ' + String(ym).slice(2, 4);
const n = (v) => Math.round(Number(v) || 0).toLocaleString('en-IN');
const nameOf = (s) => String(s || '').split('|').map((x) => x.trim()).filter((x) => x && !/^#/.test(x)).join(' · ');
const TRENDS = ['Up', 'New', 'Steady', 'Down', 'None yet'];
const TREND_TIP = {
  Up: 'This month is at least 25% above the months before',
  New: 'Not asked or ordered in the months before',
  Steady: 'Within 25% of the months before',
  Down: 'This month is at least 25% below the months before',
  'None yet': 'Asked or ordered before, nothing yet this month (the month is not over)',
};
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
  const [help, setHelp] = useState(false);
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
        if (!r.ok) throw new Error(j.error || 'The trend could not be read just now');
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
  const demandNow = (r) => Math.max(Number(r.asked[cur]) || 0, Number(r.ordered[cur]) || 0);
  // A month not over with nothing in it yet is not "Down" — it is too early to say.
  const trendOf = (r) => (d && d.partMonth && r.trend === 'Down' && !demandNow(r) ? 'None yet' : r.trend);

  const base = useMemo(() => {
    if (!d) return [];
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const sum = (o) => months.reduce((s, m) => s + (Number(o[m]) || 0), 0);
    return d.rows.filter((r) => {
      if (words.length) {
        const hay = (r.part + ' ' + r.name).toLowerCase();
        if (!words.every((w) => hay.includes(w))) return false;
      }
      if (stockOut === 'yes' && !(r.notInStock > 0)) return false;
      if (stockOut === 'no' && r.notInStock > 0) return false;
      if (r.customers < Number(minCust || 0)) return false;
      if (source === 'asked' && !sum(r.asked)) return false;
      if (source === 'ordered' && !sum(r.ordered)) return false;
      if (source === 'askedNotOrdered' && !(sum(r.asked) && !sum(r.ordered))) return false;
      return true;
    });
  }, [d, q, stockOut, minCust, source]);
  const trendCount = useMemo(() => {
    const c = Object.fromEntries(TRENDS.map((t) => [t, 0]));
    for (const r of base) c[trendOf(r)] = (c[trendOf(r)] || 0) + 1;
    return c;
  }, [base]);
  const rows = useMemo(() => {
    const out = trend === 'all' ? [...base] : base.filter((r) => trendOf(r) === trend);
    const key = { customers: (r) => r.customers, demand: demandNow, minStock: (r) => r.minStock, notInStock: (r) => r.notInStock, orders: (r) => r.orders }[sort];
    return out.sort((a, b) => key(b) - key(a) || b.customers - a.customers || demandNow(b) - demandNow(a));
  }, [base, trend, sort, cur]);

  const filtered = q || trend !== 'all' || stockOut !== 'all' || minCust !== '1' || source !== 'all';
  const clear = () => {
    setQ('');
    setTrend('all');
    setStockOut('all');
    setMinCust('1');
    setSource('all');
  };

  const pdf = async () => {
    setPdfBusy(true);
    try {
      const r = await fetch('/api/part-trend/pdf', { method: 'POST', credentials: 'same-origin', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ from, parts: rows.slice(0, 2000).map((x) => x.part) }) });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error || 'The PDF could not be made just now');
      }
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
      setErr(e.message);
    }
    setPdfBusy(false);
  };

  if (!d && !err)
    return (
      <div className="space-y-3">
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-96 w-full" />
        <p className="text-xs text-muted-foreground">Reading this period's enquiries and Dealer Portal orders…</p>
      </div>
    );
  const updated = d && d.at ? new Date(d.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '';
  const outCount = base.filter((r) => r.notInStock > 0).length;

  return (
    <div className="space-y-4">
      <Card className="space-y-4 p-4">
        {/* Title, period, actions */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 font-semibold">
              Part trend
              {d && d.partMonth ? <Badge variant="wait">{label(cur)} so far</Badge> : null}
            </div>
            {d ? (
              <div className="mt-0.5 text-xs text-muted-foreground">
                {label(months[0])} – {label(cur)} · updated {updated}
                {d.ordersError ? <span className="text-bad"> · Dealer Portal orders could not be read just now — enquiries only</span> : null}
              </div>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={from} onChange={(e) => setFrom(e.target.value)} title="The period: from this month to today">
              {((d && d.choices) || []).map((m, i) => (
                <option key={m} value={m}>
                  {i === 0 ? `This month (${label(m)})` : `${label(m)} – today (${i + 1} months)`}
                </option>
              ))}
            </Select>
            <Button variant="outline" size="sm" onClick={() => load(true)} disabled={busy} title="Read again">
              {busy ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Refresh
            </Button>
            <Button size="sm" onClick={pdf} disabled={pdfBusy || !rows.length} title={rows.length > 2000 ? 'The first 2,000 parts shown, in this order' : 'The parts shown, in this order'}>
              {pdfBusy ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />} Download PDF
            </Button>
          </div>
        </div>

        {/* Totals, then the trend as filter chips */}
        {d ? (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Tile label="Parts" value={n(d.rows.length)} />
              <Tile label="Enquiries" value={n(d.enquiries)} />
              <Tile label="Orders" value={n(d.orders)} />
              <Tile label="Out of stock when asked" value={n(outCount)} tone={outCount ? 'bad' : null} active={stockOut === 'yes'} onClick={() => setStockOut(stockOut === 'yes' ? 'all' : 'yes')} title="Show only these parts" />
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="mr-1 text-muted-foreground">Trend</span>
              <Chip active={trend === 'all'} onClick={() => setTrend('all')}>All {n(base.length)}</Chip>
              {TRENDS.filter((t) => t !== 'None yet' || d.partMonth).map((t) => (
                <Chip key={t} active={trend === t} onClick={() => setTrend(trend === t ? 'all' : t)} title={TREND_TIP[t]} dot={t === 'Up' ? 'bg-ok' : t === 'Down' ? 'bg-bad' : t === 'New' ? 'bg-wait' : 'bg-faint'}>
                  {t} {n(trendCount[t])}
                </Chip>
              ))}
            </div>
          </div>
        ) : null}

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input className="pl-8" placeholder="Search part number or name (e.g. swift filter)" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Select value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="all">Asked or ordered</option>
            <option value="asked">Asked for</option>
            <option value="ordered">Ordered</option>
            <option value="askedNotOrdered">Asked, never ordered</option>
          </Select>
          <Select value={minCust} onChange={(e) => setMinCust(e.target.value)}>
            {['1', '2', '3', '5', '10'].map((c) => (
              <option key={c} value={c}>
                {c === '1' ? 'Any customers' : `${c}+ customers`}
              </option>
            ))}
          </Select>
          <Select value={sort} onChange={(e) => setSort(e.target.value)}>
            {SORTS.map(([k, t]) => (
              <option key={k} value={k}>
                Sort: {t}
              </option>
            ))}
          </Select>
          {filtered ? (
            <Button variant="ghost" size="sm" onClick={clear}>
              <X className="size-4" /> Clear filters
            </Button>
          ) : null}
        </div>

        <button type="button" onClick={() => setHelp(!help)} className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
          <Info className="size-3.5" /> How to read this <ChevronDown className={cn('size-3.5 transition-transform', help && 'rotate-180')} />
        </button>
        {help ? (
          <ul className="ml-5 list-disc space-y-0.5 text-xs text-muted-foreground">
            <li>
              Each month shows <b>asked / ordered</b> pieces. Asked = enquiries to the bot (chats and part lists). Ordered = punched on the Dealer Portal (bot and portal; cancelled orders and branch transfers left out).
            </li>
            <li>Customers = different customers who asked for it or ordered it in the period. An agent's ask counts for the customer it was for.</li>
            <li>Out of stock = times it was asked for and we did not have it (or not enough).</li>
            <li>
              Min stock = average monthly demand (the larger of asked and ordered), rounded up — a starting figure for purchase; one big bulk order pushes it up.
              {d && d.partMonth ? ` ${label(cur)} is not over, so it counts as a whole month at the pace so far.` : ''}
            </li>
          </ul>
        ) : null}
      </Card>

      {err ? <Card className="p-4 text-sm text-bad">{err}</Card> : null}

      <Card className="overflow-hidden p-0">
        <div className="flex items-center justify-between border-b px-4 py-2 text-xs text-muted-foreground">
          <span>
            {n(rows.length)} part{rows.length === 1 ? '' : 's'} shown{rows.length > shown ? ` · first ${n(shown)}` : ''}
          </span>
          {busy ? (
            <span className="flex items-center gap-1">
              <Loader2 className="size-3 animate-spin" /> updating…
            </span>
          ) : null}
        </div>
        <div className="scroll-thin max-h-[70vh] overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-20 bg-card shadow-[0_1px_0_var(--border)]">
              <tr className="text-xs text-muted-foreground">
                <th className="sticky left-0 z-30 bg-card px-3 py-2 text-left font-medium">Part</th>
                <th className="px-2 py-2 text-right font-medium" title="Different customers in the period">Customers</th>
                <th className="whitespace-nowrap px-2 py-2 text-right font-medium" title="Times asked when we did not have it">Out of stock</th>
                <th className="px-2 py-2 text-left font-medium">Trend</th>
                <th className="whitespace-nowrap px-2 py-2 text-right font-medium" title="Suggested minimum stock">Min stock</th>
                {months.map((m) => (
                  <th key={m} className={cn('whitespace-nowrap px-2 py-2 text-right font-medium', m === cur && 'text-foreground')} title="Asked / ordered pieces">
                    {label(m)}
                    <div className="text-[10px] font-normal text-muted-foreground">asked / ord</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, shown).map((r) => {
                const t = trendOf(r);
                return (
                  <tr key={r.part} className="group border-b last:border-0 hover:bg-muted/40">
                    <td className="sticky left-0 z-10 max-w-[8.5rem] bg-card px-3 py-2 group-hover:bg-muted sm:max-w-[18rem]">
                      <div className="truncate font-mono text-xs font-medium" title={r.part}>{r.part}</div>
                      <div className="truncate text-xs text-muted-foreground" title={nameOf(r.name)}>
                        {nameOf(r.name) || '—'}
                      </div>
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums font-medium">{r.customers}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{r.notInStock ? <span className="text-bad">{r.notInStock}</span> : <span className="text-muted-foreground">–</span>}</td>
                    <td className="whitespace-nowrap px-2 py-2" title={TREND_TIP[t]}>
                      <Badge variant={t === 'Up' ? 'ok' : t === 'Down' ? 'bad' : t === 'New' ? 'wait' : 'info'}>{t}</Badge>
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums font-semibold">{n(r.minStock)}</td>
                    {months.map((m) => {
                      const a = Number(r.asked[m]) || 0;
                      const o = Number(r.ordered[m]) || 0;
                      return (
                        <td key={m} className={cn('whitespace-nowrap px-2 py-2 text-right tabular-nums text-xs', m === cur && 'bg-muted/30')}>
                          {a || o ? (
                            <>
                              <span className={a ? '' : 'text-muted-foreground'}>{a ? n(a) : '–'}</span>
                              <span className="text-muted-foreground"> / </span>
                              <span className={o ? 'font-medium' : 'text-muted-foreground'}>{o ? n(o) : '–'}</span>
                            </>
                          ) : (
                            <span className="text-muted-foreground">·</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!rows.length && d ? (
            <div className="p-8 text-center text-sm text-muted-foreground">
              No part matches these filters.{' '}
              {filtered ? (
                <button type="button" className="underline" onClick={clear}>
                  Clear filters
                </button>
              ) : null}
            </div>
          ) : null}
          {rows.length > shown ? (
            <div className="p-3 text-center">
              <Button variant="outline" size="sm" onClick={() => setShown(shown + PAGE)}>
                Show {n(Math.min(PAGE, rows.length - shown))} more · {n(rows.length - shown)} left
              </Button>
            </div>
          ) : null}
        </div>
      </Card>
    </div>
  );
}

function Tile({ label, value, tone = null, active = false, onClick = null, title }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick || undefined}
      title={title}
      className={cn(
        'rounded-md border px-3 py-2 text-left',
        onClick && 'cursor-pointer transition-colors hover:bg-muted',
        active && 'border-foreground bg-muted',
      )}
    >
      <div className={cn('text-lg font-semibold tabular-nums', tone === 'bad' && 'text-bad', tone === 'ok' && 'text-ok')}>{value}</div>
      <div className="text-[11px] leading-tight text-muted-foreground">{label}</div>
    </Tag>
  );
}

function Chip({ active, onClick, title, dot, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={cn('flex items-center gap-1.5 rounded-full border px-2.5 py-1 tabular-nums transition-colors hover:bg-muted', active ? 'border-foreground bg-muted text-foreground' : 'text-muted-foreground')}
    >
      {dot ? <span className={cn('size-1.5 rounded-full', dot)} /> : null}
      {children}
    </button>
  );
}
