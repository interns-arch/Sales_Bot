import { Fragment, useEffect, useMemo, useState } from 'react';
import { Download, Loader2, RefreshCw, Search, Info, X, ChevronDown, ChevronRight, AlertTriangle, FileText, BookOpen } from 'lucide-react';
import { ACTIONS, LABEL, VARIANT, HEALTH, when, Working } from '@/pages/Replenishment.jsx';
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
// 8 Dec ("can we merge both?"): inside Parts & stock (PartsStock.jsx) the daily stock plan sits next to the trend —
// advice and on hand per part, a row opens the plan's working; parts only the plan has (stock, no demand) are listed
// when an advice is picked.
const keyOf = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
// In stock now (the plan's on hand) and how many short of the min stock to hold; null when the plan has no figure.
const onHand = (r) => (r.plan && r.plan.numbers && r.plan.numbers.on_hand != null ? Number(r.plan.numbers.on_hand) : null);
const shortBy = (r) => (r.planOnly || onHand(r) == null ? null : Math.max(0, Math.ceil(Number(r.minStock) || 0) - onHand(r)));
const RANK = { order: 1, hold: 2, watch: 3, reduce: 4, insufficient_data: 5, none: 6 };
const rankOf = (r) => (r.plan ? (r.plan.action === 'order' && r.plan.urgent ? 0 : RANK[r.plan.action] || 7) : 8);
const SORTS = [
  ['customers', 'Most customers'],
  ['advice', 'Needs buying first'],
  ['demand', 'Most demand this month'],
  ['minStock', 'Highest min stock'],
  ['short', 'Most short of min stock'],
  ['notInStock', 'Most often out of stock'],
  ['orders', 'Most orders'],
];
const PAGE = 100;

export default function PartTrend({ dashKey, plan = null, reloadPlan = null, api = null }) {
  const [advice, setAdvice] = useState('all');
  const [below, setBelow] = useState(false);
  const [open, setOpen] = useState(null);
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
  useEffect(() => setShown(PAGE), [q, trend, stockOut, minCust, source, sort, from, advice, below]);

  const months = (d && d.months) || [];
  const cur = months[months.length - 1];
  const demandNow = (r) => Math.max(Number(r.asked[cur]) || 0, Number(r.ordered[cur]) || 0);
  // A month not over with nothing in it yet is not "Down" — it is too early to say.
  const trendOf = (r) => (r.trend && d && d.partMonth && r.trend === 'Down' && !demandNow(r) ? 'None yet' : r.trend);

  const run = plan && plan.data && plan.data.run;
  const sup = Boolean(plan && plan.status && plan.status.superAdmin);
  // The trend's rows with the plan's row for the same part; then the parts only the plan has.
  const all = useMemo(() => {
    if (!d) return [];
    const byKey = new Map(((run && plan.data.rows) || []).map((p) => [p.part_key || keyOf(p.part_no), p]));
    const out = d.rows.map((r) => {
      const k = keyOf(r.part);
      const p = byKey.get(k) || null;
      if (p) byKey.delete(k);
      return { ...r, plan: p };
    });
    for (const p of byKey.values()) out.push({ part: p.part_no || p.part_key, name: [p.name, p.brand].filter(Boolean).join(' · '), asked: {}, ordered: {}, customers: 0, notInStock: 0, orders: 0, trend: null, minStock: 0, plan: p, planOnly: true });
    return out;
  }, [d, plan]);

  const searched = useMemo(() => {
    if (!d) return [];
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const sum = (o) => months.reduce((s, m) => s + (Number(o[m]) || 0), 0);
    return all.filter((r) => {
      if (words.length) {
        const hay = (r.part + ' ' + r.name).toLowerCase();
        if (!words.every((w) => hay.includes(w))) return false;
      }
      if (stockOut === 'yes' && !(r.notInStock > 0)) return false;
      if (stockOut === 'no' && r.notInStock > 0) return false;
      if (source === 'asked' && !sum(r.asked)) return false;
      if (source === 'ordered' && !sum(r.ordered)) return false;
      if (source === 'askedNotOrdered' && !(sum(r.asked) && !sum(r.ordered))) return false;
      return true;
    });
  }, [all, q, stockOut, source]);
  // Advice picked: every part with that advice (the plan's own parts too); none picked: the trend's parts, by customers.
  const adviceCount = useMemo(() => {
    const c = {};
    for (const r of searched) if (r.plan) c[r.plan.action] = (c[r.plan.action] || 0) + 1;
    return c;
  }, [searched]);
  const base = useMemo(() => (advice === 'all' ? searched.filter((r) => !r.planOnly && r.customers >= Number(minCust || 0)) : searched.filter((r) => r.plan && r.plan.action === advice)).filter((r) => !below || shortBy(r) > 0), [searched, advice, minCust, below]);
  const belowCount = useMemo(() => searched.filter((r) => !r.planOnly && r.customers >= Number(minCust || 0) && shortBy(r) > 0).length, [searched, minCust]);
  const trendCount = useMemo(() => {
    const c = Object.fromEntries(TRENDS.map((t) => [t, 0]));
    for (const r of base) if (r.trend) c[trendOf(r)] = (c[trendOf(r)] || 0) + 1;
    return c;
  }, [base]);
  const rows = useMemo(() => {
    const out = trend === 'all' ? [...base] : base.filter((r) => trendOf(r) === trend);
    if (sort === 'advice') return out.sort((a, b) => rankOf(a) - rankOf(b) || (Number(b.plan && b.plan.rec_qty) || 0) - (Number(a.plan && a.plan.rec_qty) || 0) || b.customers - a.customers);
    const key = { customers: (r) => r.customers, demand: demandNow, minStock: (r) => r.minStock, short: (r) => shortBy(r) || 0, notInStock: (r) => r.notInStock, orders: (r) => r.orders }[sort];
    return out.sort((a, b) => key(b) - key(a) || b.customers - a.customers || demandNow(b) - demandNow(a));
  }, [base, trend, sort, cur]);

  const filtered = q || trend !== 'all' || stockOut !== 'all' || minCust !== '1' || source !== 'all' || advice !== 'all' || below;
  const clear = () => {
    setQ('');
    setTrend('all');
    setStockOut('all');
    setMinCust('1');
    setSource('all');
    setAdvice('all');
    setBelow(false);
  };
  const [dl, setDl] = useState('');
  const planPdf = async (url, name, id) => {
    setDl(id);
    try {
      const r = await fetch(url, { credentials: 'same-origin', headers });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error || 'Could not download');
      }
      const cd = r.headers.get('Content-Disposition') || '';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await r.blob());
      a.download = (cd.match(/filename="([^"]+)"/) || [])[1] || name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) {
      setErr(e.message);
    }
    setDl('');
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
              {plan ? 'Parts & stock' : 'Part trend'}
              {d && d.partMonth ? <Badge variant="wait">{label(cur)} so far</Badge> : null}
            </div>
            {d ? (
              <div className="mt-0.5 text-xs text-muted-foreground">
                {label(months[0])} – {label(cur)} · updated {updated}
                {d.ordersError ? <span className="text-bad"> · Dealer Portal orders could not be read just now — enquiries only</span> : null}
              </div>
            ) : null}
            {plan ? (
              <div className="mt-0.5 text-xs text-muted-foreground">
                {run ? (
                  <>
                    Stock plan of {when(run.started_at)} · advice only, nothing here places an order{plan.status && plan.status.daily && plan.status.daily.status !== 'ok' ? <span className="text-bad"> · last daily run: {plan.status.daily.status}</span> : null}
                  </>
                ) : plan.off ? (
                  'Stock plan is switched off — trend only'
                ) : plan.error ? (
                  <span className="text-bad">{plan.error} — trend only</span>
                ) : (
                  'No stock plan yet — trend only'
                )}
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
              {pdfBusy ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />} Trend PDF
            </Button>
            {run ? (
              <>
                <Button variant="outline" size="sm" onClick={() => planPdf('/api/inventory/plan.pdf', 'Stock plan.pdf', 'plan')} disabled={dl === 'plan'} title="The daily stock plan">
                  {dl === 'plan' ? <Loader2 className="size-4 animate-spin" /> : <FileText className="size-4" />} Plan PDF
                </Button>
                <Button variant="ghost" size="sm" onClick={() => planPdf('/api/inventory/guide.pdf', 'Stock plan - staff guide.pdf', 'guide')} disabled={dl === 'guide'} title="Staff guide to the stock plan">
                  {dl === 'guide' ? <Loader2 className="size-4 animate-spin" /> : <BookOpen className="size-4" />} Plan guide
                </Button>
              </>
            ) : null}
          </div>
        </div>

        {/* Totals, then the trend as filter chips */}
        {d ? (
          <div className="space-y-2">
            <div className={cn('grid grid-cols-2 gap-2', run ? 'sm:grid-cols-3 lg:grid-cols-6' : 'sm:grid-cols-4')}>
              <Tile label="Parts" value={n(d.rows.length)} />
              <Tile label="Enquiries" value={n(d.enquiries)} />
              <Tile label="Orders" value={n(d.orders)} />
              <Tile label="Out of stock when asked" value={n(outCount)} tone={outCount ? 'bad' : null} active={stockOut === 'yes'} onClick={() => setStockOut(stockOut === 'yes' ? 'all' : 'yes')} title="Show only these parts" />
              {run ? <Tile label="Below min stock" value={n(belowCount)} tone={belowCount ? 'bad' : null} active={below} onClick={() => setBelow(!below)} title="In stock now is less than the min stock to hold" /> : null}
              {run ? <Tile label="Needs buying (plan)" value={n(adviceCount.order || 0)} tone={adviceCount.order ? 'bad' : null} active={advice === 'order'} onClick={() => setAdvice(advice === 'order' ? 'all' : 'order')} title="Parts the stock plan says to order" /> : null}
            </div>
            {run ? (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="mr-1 text-muted-foreground">Advice</span>
                <Chip active={advice === 'all'} onClick={() => setAdvice('all')}>All</Chip>
                {ACTIONS.filter(([k]) => adviceCount[k]).map(([k, t]) => (
                  <Chip key={k} active={advice === k} onClick={() => setAdvice(advice === k ? 'all' : k)} dot={k === 'order' ? 'bg-bad' : k === 'none' ? 'bg-ok' : k === 'hold' || k === 'watch' ? 'bg-wait' : 'bg-faint'}>
                    {t} {n(adviceCount[k])}
                  </Chip>
                ))}
              </div>
            ) : null}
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
              Min stock to hold = average monthly demand (the larger of asked and ordered), rounded up — a starting figure for purchase; one big bulk order pushes it up.
              {d && d.partMonth ? ` ${label(cur)} is not over, so it counts as a whole month at the pace so far.` : ''}
            </li>
            {run ? (
              <li>
                Advice = the daily stock plan (order / hold / watch / reduce), worked out from stock on hand, incoming, demand and lead time — advice only. Tap a part to see its working{sup ? ' and accept, change or reject it' : ''}. In stock = stock on hand in the daily plan; Short by = min stock to hold minus in stock (OK when there is enough). Picking an advice also lists parts with stock but no enquiry or order.
              </li>
            ) : null}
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
                <th className="whitespace-nowrap px-2 py-2 text-right font-medium" title="Minimum stock to hold: a month of demand (average of the months shown)">Min stock<div className="text-[10px] font-normal text-muted-foreground">to hold</div></th>
                {run ? (
                  <>
                    <th className="whitespace-nowrap px-2 py-2 text-right font-medium" title="Stock on hand now (stock file in the daily plan)">In stock</th>
                    <th className="whitespace-nowrap px-2 py-2 text-right font-medium" title="Min stock to hold minus in stock">Short by</th>
                    <th className="px-2 py-2 text-left font-medium" title="The daily stock plan's advice, and how many to order">Advice</th>
                  </>
                ) : null}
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
                const p = r.plan;
                const isOpen = Boolean(p) && open === r.part;
                return (
                  <Fragment key={r.part}>
                  <tr className={cn('group border-b last:border-0 hover:bg-muted/40', p && 'cursor-pointer', isOpen && 'bg-muted/40')} onClick={p ? () => setOpen(isOpen ? null : r.part) : undefined}>
                    <td className="sticky left-0 z-10 max-w-[8.5rem] bg-card px-3 py-2 group-hover:bg-muted sm:max-w-[18rem]">
                      <div className="flex items-center gap-1 truncate font-mono text-xs font-medium" title={r.part}>
                        {run ? (p ? isOpen ? <ChevronDown className="size-3 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-3 shrink-0 text-muted-foreground" /> : <span className="inline-block w-3 shrink-0" />) : null}
                        <span className="truncate">{r.part}</span>
                      </div>
                      <div className="truncate text-xs text-muted-foreground" title={nameOf(r.name)}>
                        {nameOf(r.name) || '—'}
                      </div>
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums font-medium">{r.customers}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{r.notInStock ? <span className="text-bad">{r.notInStock}</span> : <span className="text-muted-foreground">–</span>}</td>
                    <td className="whitespace-nowrap px-2 py-2" title={t ? TREND_TIP[t] : 'No enquiry or order in the period'}>
                      {t ? <Badge variant={t === 'Up' ? 'ok' : t === 'Down' ? 'bad' : t === 'New' ? 'wait' : 'info'}>{t}</Badge> : <span className="text-muted-foreground">–</span>}
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums font-semibold">{r.planOnly ? <span className="font-normal text-muted-foreground">–</span> : n(r.minStock)}</td>
                    {run ? (
                      <>
                        <td className="px-2 py-2 text-right tabular-nums text-xs">{p && p.numbers && p.numbers.on_hand != null ? n(p.numbers.on_hand) : <span className="text-muted-foreground">–</span>}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{shortBy(r) == null ? <span className="text-muted-foreground">–</span> : shortBy(r) > 0 ? <span className="font-semibold text-bad">{n(shortBy(r))}</span> : <span className="text-ok">OK</span>}</td>
                        <td className="whitespace-nowrap px-2 py-2" title={p ? HEALTH[p.numbers && p.numbers.health] || '' : 'Not in the stock plan'}>
                          {p ? (
                            <div className="flex items-center gap-1.5">
                              <Badge variant={VARIANT[p.action]}>{LABEL[p.action] || p.action}</Badge>
                              {p.action === 'order' && p.rec_qty != null ? <span className="tabular-nums text-xs font-semibold">{n(p.rec_qty)}</span> : null}
                              {p.urgent ? <AlertTriangle className="size-3 text-bad" /> : null}
                            </div>
                          ) : (
                            <span className="text-muted-foreground">–</span>
                          )}
                        </td>
                        
                      </>
                    ) : null}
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
                  {isOpen ? (
                    <tr className="border-b bg-muted/20">
                      <td colSpan={5 + 3 + months.length} className="px-3 py-3">
                        <div className="sticky left-3" style={{ maxWidth: 'min(56rem, calc(100vw - 6rem))' }}>
                          <PartWorking p={p} sup={sup} api={api} onDone={reloadPlan || (() => {})} />
                        </div>
                      </td>
                    </tr>
                  ) : null}
                  </Fragment>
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

// One part's full working, read when its row is opened (the table holds the plan's light rows).
function PartWorking({ p, sup, api, onDone }) {
  const [full, setFull] = useState(p.lite ? null : p);
  const [fail, setFail] = useState('');
  const read = () =>
    api('/api/inventory/part/' + encodeURIComponent(p.part_key))
      .then((j) => setFull(j.latest))
      .catch((e) => setFail(e.message || 'Could not read the working'));
  useEffect(() => {
    if (p.lite) read();
  }, [p.part_key]);
  if (fail) return <div className="text-xs text-bad">{fail}</div>;
  if (!full)
    return (
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="size-3 animate-spin" /> Reading the working…
      </div>
    );
  return <Working r={full} sup={sup} api={api} onDone={() => { onDone(); if (p.lite) read(); }} />;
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
