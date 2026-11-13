// THE DASHBOARD'S FIRST SCREEN: what the business did in the chosen period, how the bot is doing,
// and where every other measure stands. Every number here is read from /api/dashboard and
// /api/metrics — nothing is made up, and a change is shown only when the previous period has data.
import { useEffect, useMemo, useRef, useState } from 'react';
import { animate, motion, useMotionValue, useTransform } from 'framer-motion';
import { RefreshCw, AlertTriangle } from 'lucide-react';
import { cn, rs, ymd, store, when } from '@/lib/utils';

const DAY = 86400000;
const PERIODS = [
  [7, '7 days'],
  [30, '30 days'],
  [90, '90 days'],
];
const inr = (n) => Math.round(Number(n) || 0).toLocaleString('en-IN');
const short = (n) => {
  const v = Math.round(Number(n) || 0);
  if (v >= 10000000) return (v / 10000000).toFixed(v >= 100000000 ? 0 : 1) + ' Cr';
  if (v >= 100000) return (v / 100000).toFixed(v >= 1000000 ? 0 : 1) + ' L';
  return v.toLocaleString('en-IN');
};
const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

// ---------------------------------------------------------------- numbers
function Counter({ value, format = inr }) {
  const mv = useMotionValue(value);
  const shown = useTransform(mv, (v) => format(v));
  useEffect(() => {
    const c = animate(mv, value, { duration: 0.35, ease: 'easeOut' });
    return () => c.stop();
  }, [value, mv]);
  return <motion.span>{shown}</motion.span>;
}

// "12.8% more than the previous 30 days" — only when there is a previous period to compare with.
function Change({ now, before, days, unit }) {
  if (!before) return <span className="text-muted-foreground">{now ? `None in the ${days} days before` : 'Nothing yet in this period'}</span>;
  const pct = ((now - before) / before) * 100;
  const flat = Math.abs(pct) < 0.5;
  return (
    <span className="text-muted-foreground">
      <span className={cn('num font-medium', flat ? 'text-charcoal' : pct > 0 ? 'text-ok' : 'text-bad')}>
        {flat ? 'Same' : `${pct > 0 ? '+' : '−'}${Math.abs(pct).toFixed(Math.abs(pct) < 10 ? 1 : 0)}%`}
      </span>{' '}
      vs the previous {days} days{unit ? ` (${unit(before)})` : ''}
    </span>
  );
}

// HOVER (founder, 12 Nov: "make on hover on card"): the block turns to the white canvas and a thin red rule draws
// across its top — quick, quiet, nothing moves.
const HOVER = 'group/kpi relative transition-colors duration-200 hover:bg-background before:absolute before:inset-x-0 before:top-0 before:h-[2px] before:origin-left before:scale-x-0 before:bg-primary before:transition-transform before:duration-200 hover:before:scale-x-100';

// ---------------------------------------------------------------- the trend
// The chart fills the box it is given: as wide as it is, and on a wide screen as tall as the page leaves.
function useBox(fixedH) {
  const ref = useRef(null);
  const [box, setBox] = useState({ w: 900, h: fixedH || 260 });
  useEffect(() => {
    if (!ref.current) return undefined;
    const ro = new ResizeObserver(([e]) => setBox({ w: Math.max(280, Math.round(e.contentRect.width)), h: Math.max(160, Math.round(e.contentRect.height)) }));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, box];
}

function Trend({ series, days }) {
  const [ref, box] = useBox();
  const [hover, setHover] = useState(null);
  const W = box.w;
  const H = box.h;
  const pad = { l: 36, r: 12, t: 10, b: 26 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const max = Math.max(4, ...series.map((d) => Math.max(d.orders, d.customers)));
  const step = Math.ceil(max / 4);
  const top = step * 4;
  const x = (i) => pad.l + (series.length < 2 ? iw / 2 : (i / (series.length - 1)) * iw);
  const y = (v) => pad.t + ih - (v / top) * ih;
  const path = (k) => series.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(d[k]).toFixed(1)}`).join('');
  const area = `${path('orders')}L${x(series.length - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z`;
  const every = Math.ceil(series.length / Math.max(2, Math.floor(iw / 72)));
  const label = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  const onMove = (e) => {
    const b = e.currentTarget.getBoundingClientRect();
    const rel = ((e.clientX - b.left) / b.width) * W;
    const i = Math.round(((rel - pad.l) / iw) * (series.length - 1));
    setHover(Math.max(0, Math.min(series.length - 1, i)));
  };
  const h = hover != null ? series[hover] : null;

  return (
    <div ref={ref} className="relative h-[220px] w-full lg:h-full">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} className="absolute inset-0 block select-none" onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img" aria-label={`Orders placed and customers created per day, last ${days} days`}>
        {[0, 1, 2, 3, 4].map((g) => (
          <g key={g}>
            <line x1={pad.l} x2={W - pad.r} y1={y(g * step)} y2={y(g * step)} stroke="var(--grid)" strokeWidth="1" shapeRendering="crispEdges" />
            <text x={pad.l - 8} y={y(g * step)} dy="0.32em" textAnchor="end" className="num fill-[var(--faint)] text-[11px]">{g * step}</text>
          </g>
        ))}
        {series.map((d, i) => (i % every === 0 || (i === series.length - 1 && i % every >= every / 2) ? (
          <text key={d.d} x={x(i)} y={H - 7} textAnchor={i === 0 ? 'start' : i === series.length - 1 ? 'end' : 'middle'} className="fill-[var(--faint)] text-[11px]">{label(d.d)}</text>
        ) : null))}
        <motion.g key={days} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.22, ease: 'easeOut' }}>
          <path d={area} fill="var(--chart-1)" fillOpacity="0.07" />
          <path d={path('customers')} fill="none" stroke="var(--chart-2)" strokeWidth="1.5" strokeDasharray="3 3" strokeLinejoin="round" />
          <path d={path('orders')} fill="none" stroke="var(--chart-1)" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" />
        </motion.g>
        {h ? (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={y(0)} stroke="var(--foreground)" strokeOpacity="0.18" />
            <circle cx={x(hover)} cy={y(h.customers)} r="3" fill="var(--background)" stroke="var(--chart-2)" strokeWidth="1.5" />
            <circle cx={x(hover)} cy={y(h.orders)} r="3.5" fill="var(--background)" stroke="var(--chart-1)" strokeWidth="2" />
          </g>
        ) : null}
      </svg>
      {h ? (
        <div
          className="pointer-events-none absolute top-1 z-10 w-48 rounded-md border bg-popover px-3 py-2.5 text-xs shadow-[0_4px_16px_rgb(0_0_0/0.06)]"
          style={{ left: Math.min(Math.max((x(hover) / W) * 100, 0), 100) + '%', transform: `translateX(${x(hover) > W * 0.6 ? 'calc(-100% - 12px)' : '12px'})` }}
        >
          <div className="mb-1.5 font-medium">{new Date(h.d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</div>
          <div className="flex justify-between gap-3"><span className="text-muted-foreground">Orders placed</span><span className="num font-semibold">{h.orders}</span></div>
          <div className="flex justify-between gap-3"><span className="text-muted-foreground">Order value</span><span className="num">{rs(Math.round(h.value))}</span></div>
          <div className="flex justify-between gap-3"><span className="text-muted-foreground">Customers created</span><span className="num">{h.customers}</span></div>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- outcomes
const OUTCOMES = [
  ['placed', 'Placed'],
  ['waiting for approval', 'Wait approval'],
  ['waiting for payment', 'Wait payment'],
  ['waiting for portal', 'Wait portal'],
  ['rejected', 'Rejected'],
  ['refused by portal', 'Portal refused'],
  ['cancelled on portal', 'Portal cancelled'],
];
const outTone = (k) => (k === 'placed' ? 'var(--primary)' : /refused|cancelled|rejected/.test(k) ? 'var(--charcoal)' : 'var(--chart-2)');
// One stacked bar and its legend — every outcome in a few lines, so it fits beside the chart.
function Outcomes({ rows }) {
  const total = rows.length;
  const counts = OUTCOMES.map(([k, l]) => [k, l, rows.filter((o) => o.status === k).length]).filter(([, , n]) => n);
  if (!total) return <div className="py-3 text-sm text-muted-foreground">No orders in this period.</div>;
  return (
    <div>
      <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
        {counts.map(([k, l, n], i) => (
          <motion.div key={k} title={`${l}: ${n}`} style={{ background: outTone(k), opacity: k === 'placed' ? 1 : /refused|cancelled|rejected/.test(k) ? 0.55 : 0.45 }} className={cn(i && 'border-l border-background')} initial={{ width: 0 }} animate={{ width: (n / total) * 100 + '%' }} transition={{ type: 'spring', stiffness: 260, damping: 32 }} />
        ))}
      </div>
      <ul className="mt-3 grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
        {counts.map(([k, l, n]) => (
          <li key={k} className="flex items-baseline justify-between gap-2 text-[12.5px]">
            <span className={cn('flex min-w-0 items-center gap-1.5 truncate', k === 'placed' ? 'text-foreground' : 'text-muted-foreground', /refused|cancelled/.test(k) && 'text-bad')}>
              <span className="h-2 w-2 shrink-0 rounded-[2px]" style={{ background: outTone(k), opacity: k === 'placed' ? 1 : 0.6 }} />{l}
            </span>
            <span className="num shrink-0"><b className="font-semibold">{n}</b><span className="ml-1.5 text-faint">{Math.round((n / total) * 100)}%</span></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- bot health
const secs = (ms) => (ms == null ? '—' : ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' s');
function Health({ h }) {
  if (!h) return <div className="px-4 py-3 text-sm text-muted-foreground">Reading the bot's measurements…</div>;
  const o = (h.agentTurns && h.agentTurns.outcomes) || {};
  const guarded = Object.entries(o).filter(([k]) => k.startsWith('guard:')).reduce((sum, [, n]) => sum + n, 0);
  const problems = (o.timeout || 0) + (o.failed || 0);
  const rows = [
    ['Reply time', h.replies.n ? `${secs(h.replies.p50)}` : '—', h.replies.n ? `typical · slow ${secs(h.replies.p90)} · ${h.replies.n} replies` : 'no replies', h.replies.p90 > 30000],
    ['AI turns', String(h.agentTurns.n), `${o.replied || 0} answered · ${o.paused || 0} to a person · ${guarded} rewritten`, false],
    ['AI problems', String(problems), `${o.timeout || 0} too slow · ${o.failed || 0} failed`, problems > 0],
    ['Dealer portal', h.portal.n ? secs(h.portal.p90) : '—', `${h.portal.errors} errors in ${h.portal.n} calls`, h.portal.errors > 0],
    ['Messages failed on', String(h.crashes), h.crashes ? 'customers told, admins alerted' : 'none', h.crashes > 0],
  ];
  return (
    <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 lg:divide-x">
      {rows.map(([k, v, sub, warn]) => (
        <div key={k} className={cn('min-w-0 px-4 py-2.5', HOVER)}>
          <dt className="text-[11.5px] font-medium text-muted-foreground">{k}</dt>
          <dd className="mt-1 flex items-baseline gap-2">
            <span className={cn('num text-lg font-semibold leading-none tracking-tight', warn && 'text-bad')}>{v}</span>
          </dd>
          <dd className="mt-1 truncate text-[11.5px] leading-4 text-muted-foreground" title={sub}>{sub}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---------------------------------------------------------------- the page
const PANEL = 'rounded-lg border bg-card transition-colors duration-200 hover:border-input';

function Kpi({ label, value, format, info, foot, emphasis, onClick }) {
  return (
    <button type="button" onClick={onClick} className={cn('min-w-0 overflow-hidden rounded-lg border bg-card px-4 py-3.5 text-left cursor-pointer sm:px-5 sm:py-4', HOVER, 'hover:border-input focus-visible:border-primary')}>
      <div className="eyebrow">{label}</div>
      <div className={cn('num mt-2 text-[26px] font-semibold leading-none tracking-[-0.02em] sm:text-[30px] xl:text-[34px]', emphasis && 'text-primary')}>
        <Counter value={value} format={format} />
      </div>
      <div className="mt-2 truncate text-[12.5px] text-charcoal" title={typeof info === 'string' ? info : undefined}>{info}</div>
      <div className="mt-0.5 truncate text-xs">{foot}</div>
    </button>
  );
}

function Waiting({ label, value, foot, tone, onClick }) {
  return (
    <button type="button" onClick={onClick} title={foot} className="group min-w-0 border-t px-4 py-2 text-left transition-colors duration-150 hover:bg-accent cursor-pointer [&:nth-child(even)]:border-l">
      <span className="block truncate text-[12px] font-medium text-muted-foreground group-hover:text-foreground">{label}</span>
      <span className={cn('num mt-0.5 block text-xl font-semibold leading-tight', tone === 'bad' && value ? 'text-bad' : '')}>{value}</span>
      <span className="block truncate text-[11px] text-faint">{foot}</span>
    </button>
  );
}

// THE AUTOFLOW PULSE (redesign, 13 Nov): the business on one screen — four headline numbers, the trend, what is
// waiting, where orders ended, and the bot's last day. No records and no scrolling on a laptop; every number
// opens the records it is counted from.
export default function Overview({ data, health, onPick, at, busy, onRefresh, down }) {
  const [days, setDays] = useState(() => store.get('overviewDays', 30));
  useEffect(() => store.set('overviewDays', days), [days]);

  const view = useMemo(() => {
    const today = dayStart(new Date());
    const from = new Date(+today - (days - 1) * DAY);
    const prevFrom = new Date(+from - days * DAY);
    const t = (v) => (v ? new Date(v).getTime() : NaN);
    const within = (ms, a, b) => ms >= +a && ms < +b;
    const end = new Date(+today + DAY);
    const placed = (data.orders || []).filter((o) => o.status === 'placed');
    const created = (data.customers || []).filter((c) => c.status === 'created');
    const cashOk = (data.cash || []).filter((c) => c.status !== 'rejected');
    const sum = (list, k) => list.reduce((a, o) => a + (Number(o[k]) || 0), 0);
    const pick = (list, key, a, b) => list.filter((x) => within(t(x[key]), a, b));
    const cDate = (c) => c.decidedAt || c.requestedAt;
    const cur = { orders: pick(placed, 'at', from, end), cash: pick(cashOk, 'at', from, end), customers: created.filter((c) => within(t(cDate(c)), from, end)) };
    const prev = { orders: pick(placed, 'at', prevFrom, from), cash: pick(cashOk, 'at', prevFrom, from), customers: created.filter((c) => within(t(cDate(c)), prevFrom, from)) };
    const series = Array.from({ length: days }, (_, i) => {
      const d = new Date(+from + i * DAY);
      const k = ymd(d);
      const o = cur.orders.filter((x) => ymd(new Date(x.at)) === k);
      return { d: k, orders: o.length, value: sum(o, 'amount'), customers: cur.customers.filter((c) => ymd(new Date(cDate(c))) === k).length };
    });
    const allInPeriod = (data.orders || []).filter((o) => within(t(o.at), from, end));
    return {
      series,
      allInPeriod,
      buyers: new Set(cur.orders.map((o) => o.customer || o.phone || o.account).filter(Boolean)).size,
      cashNotes: cur.cash.length,
      value: { now: sum(cur.orders, 'amount'), before: sum(prev.orders, 'amount') },
      orders: { now: cur.orders.length, before: prev.orders.length },
      customers: { now: cur.customers.length, before: prev.customers.length },
      cash: { now: sum(cur.cash, 'amount'), before: sum(prev.cash, 'amount') },
      avg: cur.orders.length ? sum(cur.orders, 'amount') / cur.orders.length : 0,
    };
  }, [data, days]);

  // What is waiting on someone right now, whatever the period.
  const now = useMemo(() => {
    const st = (list, re) => (list || []).filter((x) => re.test(String(x.status || ''))).length;
    return {
      ordersWaiting: st(data.orders, /^waiting/),
      customersWaiting: st(data.customers, /^waiting for approval$/),
      enquiries: (data.enquiries || []).filter((y) => !y.response && y.status !== 'closed — converted').length,
      creditNotes: st(data.creditNotes, /waiting/),
      discounts: st(data.discounts, /waiting/),
    };
  }, [data]);

  const money = (v) => '₹' + inr(v);
  const moneyShort = (v) => '₹' + short(v);

  return (
    <div className="mx-auto flex max-w-[1440px] flex-col gap-4 px-4 pb-8 pt-5 sm:px-8 lg:h-[calc(100dvh-3.5rem-1px)] lg:overflow-hidden lg:pb-5">
      {/* HEADER — the page, the period, the refresh. */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.02em]">Business pulse</h1>
          <p className="truncate text-[13px] text-muted-foreground">What the WhatsApp bot did for Cartrends in the last {days} days, against the {days} before.</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="num hidden text-xs text-muted-foreground sm:inline">Updated {when(at)}</span>
          <div className="inline-flex rounded-md border bg-background p-0.5" role="radiogroup" aria-label="Period">
            {PERIODS.map(([d, l]) => (
              <button
                key={d}
                role="radio"
                aria-checked={days === d}
                onClick={() => setDays(d)}
                className={cn('num relative rounded-[4px] px-3 py-1 text-xs font-medium transition-colors duration-150 cursor-pointer', days === d ? 'text-background' : 'text-muted-foreground hover:text-foreground')}
              >
                {days === d && <motion.span layoutId="period-pill" className="absolute inset-0 rounded-[4px] bg-foreground" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
                <span className="relative">{l}</span>
              </button>
            ))}
          </div>
          <button type="button" onClick={onRefresh} title="Refresh now" className="grid h-8 w-8 place-items-center rounded-md border bg-background text-muted-foreground transition-colors hover:text-foreground cursor-pointer">
            <RefreshCw className={cn('h-3.5 w-3.5', busy && 'animate-spin')} />
          </button>
        </div>
      </div>

      {down && down.length ? (
        <div className="flex items-center gap-2 truncate border-l-2 border-wait bg-wait-bg px-3 py-1.5 text-[12.5px] text-charcoal">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-wait" />
          <span className="truncate">Portal: {down.map(([k, v]) => `${k}: ${v}`).join(' · ')} — showing the bot's own record for these.</span>
        </div>
      ) : null}

      {/* FOUR HEADLINE NUMBERS */}
      <section className="grid shrink-0 grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4" aria-label="Headline numbers">
        <Kpi label="Order value" emphasis value={view.value.now} format={money} info={view.avg ? `Average order ${moneyShort(view.avg)}` : 'No orders placed yet'} foot={<Change now={view.value.now} before={view.value.before} days={days} unit={moneyShort} />} onClick={() => onPick('orders')} />
        <Kpi label="Orders placed" value={view.orders.now} info={`${view.buyers} customers · ${view.allInPeriod.length} started`} foot={<Change now={view.orders.now} before={view.orders.before} days={days} />} onClick={() => onPick('orders')} />
        <Kpi label="Customers created" value={view.customers.now} info={`${now.customersWaiting} waiting for approval now`} foot={<Change now={view.customers.now} before={view.customers.before} days={days} />} onClick={() => onPick('customers')} />
        <Kpi label="Cash collected" value={view.cash.now} format={money} info={`${view.cashNotes} collections by the agents`} foot={<Change now={view.cash.now} before={view.cash.before} days={days} unit={moneyShort} />} onClick={() => onPick('cash')} />
      </section>

      {/* THE TREND, AND BESIDE IT WHAT IS WAITING AND WHERE ORDERS ENDED */}
      <section className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-4">
        <div className={cn(PANEL, 'flex min-h-0 min-w-0 flex-col px-4 pb-2 pt-3.5 sm:px-5')}>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h2 className="text-[14px] font-semibold tracking-tight">Orders placed, day by day</h2>
            <div className="flex items-center gap-4 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5"><span className="h-[2px] w-4 bg-chart-1" />Orders placed</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-0 w-4 border-t-[1.5px] border-dashed border-chart-2" />Customers created</span>
            </div>
          </div>
          <div className="mt-2 min-h-0 flex-1"><Trend series={view.series} days={days} /></div>
        </div>
        <div className="flex min-h-0 min-w-0 flex-col gap-3 lg:gap-4">
          <div className={cn(PANEL, 'overflow-hidden')}>
            <div className="flex items-baseline justify-between px-4 pb-1.5 pt-3">
              <h2 className="text-[14px] font-semibold tracking-tight">Waiting now</h2>
              <span className="text-[11.5px] text-faint">open any to act</span>
            </div>
            <div className="grid grid-cols-2">
              <Waiting label="Orders" value={now.ordersWaiting} foot="approval, payment, portal" onClick={() => onPick('orders')} />
              <Waiting label="Enquiries, no reply" value={now.enquiries} foot="agent has not answered" tone="bad" onClick={() => onPick('enquiries')} />
              <Waiting label="New customers" value={now.customersWaiting} foot="for approval" onClick={() => onPick('customers')} />
              <Waiting label="Discounts · credit notes" value={now.discounts + now.creditNotes} foot={`${now.discounts} discounts · ${now.creditNotes} CN`} onClick={() => onPick(now.discounts || !now.creditNotes ? 'discounts' : 'creditNotes')} />
            </div>
          </div>
          <div className={cn(PANEL, 'min-h-0 flex-1 overflow-hidden px-4 py-3')}>
            <div className="mb-2.5 flex items-baseline justify-between gap-2">
              <h2 className="text-[14px] font-semibold tracking-tight">Where orders ended</h2>
              <span className="num text-[11.5px] text-faint">{view.allInPeriod.length} started</span>
            </div>
            <Outcomes rows={view.allInPeriod} />
          </div>
        </div>
      </section>

      {/* THE BOT — how it served people in the last day. */}
      <section className={cn(PANEL, 'shrink-0 overflow-hidden')} aria-label="The bot, last 24 hours">
        <div className="flex items-baseline justify-between gap-3 border-b px-4 py-2">
          <h2 className="text-[13px] font-semibold tracking-tight">The bot, last 24 hours</h2>
          <span className="hidden text-[11.5px] text-faint sm:inline">From the bot's own measurements</span>
        </div>
        <Health h={health} />
      </section>
    </div>
  );
}
