// THE DASHBOARD'S FIRST SCREEN: what the business did in the chosen period, how the bot is doing,
// and where every other measure stands. Every number here is read from /api/dashboard and
// /api/metrics — nothing is made up, and a change is shown only when the previous period has data.
import { useEffect, useMemo, useRef, useState } from 'react';
import { animate, motion, useMotionValue, useTransform } from 'framer-motion';
import { cn, rs, ymd, store } from '@/lib/utils';
import { rangeLabel } from '@/lib/dashboard.jsx';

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

function Primary({ label, value, format, foot, emphasis }) {
  return (
    <div className={cn('min-w-0 px-3 py-4 sm:py-5 lg:px-6', HOVER)}>
      <div className="eyebrow">{label}</div>
      <div className={cn('num mt-2.5 text-[26px] font-semibold leading-none tracking-[-0.02em] sm:mt-3 sm:text-[34px] xl:text-[40px]', emphasis && 'text-primary')}>
        <Counter value={value} format={format} />
      </div>
      <div className="mt-2.5 text-xs leading-5 sm:mt-3 sm:text-[13px]">{foot}</div>
    </div>
  );
}

function Secondary({ label, value, foot, tone, onClick }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag onClick={onClick} className={cn('group min-w-0 px-3 py-4 text-left sm:px-6', HOVER, onClick && 'cursor-pointer')}>
      <div className="text-xs font-medium text-muted-foreground transition-colors group-hover:text-foreground">{label}</div>
      <div className={cn('num mt-1.5 text-2xl font-semibold leading-none tracking-tight', tone === 'bad' && 'text-bad')}>{value}</div>
      <div className="mt-1.5 text-xs text-muted-foreground">{foot}</div>
    </Tag>
  );
}

// ---------------------------------------------------------------- the trend
function useWidth() {
  const ref = useRef(null);
  const [w, setW] = useState(900);
  useEffect(() => {
    if (!ref.current) return undefined;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

function Trend({ series, days }) {
  const [ref, W] = useWidth();
  const [hover, setHover] = useState(null);
  const H = 260;
  const pad = { l: 36, r: 12, t: 12, b: 28 };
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
    const box = e.currentTarget.getBoundingClientRect();
    const rel = ((e.clientX - box.left) / box.width) * W;
    const i = Math.round(((rel - pad.l) / iw) * (series.length - 1));
    setHover(Math.max(0, Math.min(series.length - 1, i)));
  };
  const h = hover != null ? series[hover] : null;

  return (
    <div ref={ref} className="relative w-full">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} className="block select-none" onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img" aria-label={`Orders placed and customers created per day, last ${days} days`}>
        {[0, 1, 2, 3, 4].map((g) => (
          <g key={g}>
            <line x1={pad.l} x2={W - pad.r} y1={y(g * step)} y2={y(g * step)} stroke="var(--grid)" strokeWidth="1" shapeRendering="crispEdges" />
            <text x={pad.l - 8} y={y(g * step)} dy="0.32em" textAnchor="end" className="num fill-[var(--faint)] text-[11px]">{g * step}</text>
          </g>
        ))}
        {series.map((d, i) => (i % every === 0 || i === series.length - 1 ? (
          <text key={d.d} x={x(i)} y={H - 8} textAnchor={i === 0 ? 'start' : i === series.length - 1 ? 'end' : 'middle'} className="fill-[var(--faint)] text-[11px]">{label(d.d)}</text>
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
          className="pointer-events-none absolute top-2 z-10 w-48 rounded-md border bg-popover px-3 py-2.5 text-xs shadow-[0_4px_16px_rgb(0_0_0/0.06)]"
          style={{ left: Math.min(Math.max(x(hover) / W * 100, 0), 100) + '%', transform: `translateX(${x(hover) > W * 0.6 ? 'calc(-100% - 12px)' : '12px'})` }}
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
  ['waiting for approval', 'Waiting for approval'],
  ['waiting for payment', 'Waiting for payment'],
  ['waiting for portal', 'Waiting for the portal'],
  ['rejected', 'Rejected'],
  ['refused by portal', 'Refused by the portal'],
  ['cancelled on portal', 'Cancelled on the portal'],
];
function Outcomes({ rows }) {
  const total = rows.length;
  const counts = OUTCOMES.map(([k, l]) => [k, l, rows.filter((o) => o.status === k).length]).filter(([, , n]) => n);
  if (!total) return <div className="py-6 text-sm text-muted-foreground">No orders in this period.</div>;
  return (
    <div className="space-y-3">
      {counts.map(([k, l, n]) => (
        <div key={k}>
          <div className="flex items-baseline justify-between gap-3 text-[13px]">
            <span className={cn(k === 'placed' ? 'text-foreground' : 'text-muted-foreground', /refused|cancelled/.test(k) && 'text-bad')}>{l}</span>
            <span className="num"><span className="font-semibold">{n}</span><span className="ml-2 text-muted-foreground">{Math.round((n / total) * 100)}%</span></span>
          </div>
          <div className="mt-1.5 h-1 w-full bg-muted">
            <motion.div className={cn('h-1', k === 'placed' ? 'bg-primary' : /refused|cancelled|rejected/.test(k) ? 'bg-charcoal/40' : 'bg-charcoal/25')} initial={{ width: 0 }} animate={{ width: (n / total) * 100 + '%' }} transition={{ duration: 0.25, ease: 'easeOut' }} />
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- bot health
const secs = (ms) => (ms == null ? '—' : ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' s');
function Health({ h }) {
  if (!h) return <div className="py-6 text-sm text-muted-foreground">Reading the bot's measurements…</div>;
  const o = (h.agentTurns && h.agentTurns.outcomes) || {};
  const guarded = Object.entries(o).filter(([k]) => k.startsWith('guard:')).reduce((s, [, n]) => s + n, 0);
  const problems = (o.timeout || 0) + (o.failed || 0);
  const rows = [
    ['Reply time', h.replies.n ? `${secs(h.replies.p50)}` : '—', h.replies.n ? `typical · slow ${secs(h.replies.p90)} · ${h.replies.n} replies` : 'no replies', h.replies.p90 > 30000],
    ['AI turns', String(h.agentTurns.n), `${o.replied || 0} answered · ${o.paused || 0} to a person · ${guarded} caught and rewritten`, false],
    ['AI problems', String(problems), `${o.timeout || 0} too slow · ${o.failed || 0} failed`, problems > 0],
    ['Dealer portal', h.portal.n ? secs(h.portal.p90) : '—', `${h.portal.errors} errors in ${h.portal.n} calls`, h.portal.errors > 0],
    ['Messages failed on', String(h.crashes), h.crashes ? 'customers were told, admins alerted' : 'none', h.crashes > 0],
  ];
  return (
    <dl className="-mx-3 grid grid-cols-2 sm:grid-cols-3 lg:-mx-6 lg:grid-cols-5 lg:divide-x">
      {rows.map(([k, v, sub, warn]) => (
        <div key={k} className={cn('min-w-0 px-3 py-3 lg:px-6', HOVER)}>
          <dt className="text-xs font-medium text-muted-foreground">{k}</dt>
          <dd className={cn('num mt-1.5 text-2xl font-semibold leading-none tracking-tight', warn && 'text-bad')}>{v}</dd>
          <dd className="mt-1.5 text-xs leading-4 text-muted-foreground">{sub}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---------------------------------------------------------------- the page section
export default function Overview({ data, health, s, ranges, onPick, activeTab }) {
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
    const enq = (data.enquiries || []).filter((y) => !y.response && y.status !== 'closed — converted').length;
    return {
      ordersWaiting: st(data.orders, /^waiting/),
      customersWaiting: st(data.customers, /^waiting for approval$/),
      enquiries: enq,
      creditNotes: st(data.creditNotes, /waiting/),
    };
  }, [data]);

  const ledger = [
    ['customers', 'Customers created', s.customers.created, `${s.customers.waiting} waiting · ${s.customers.rejected} rejected`, s.customers.notDelivered ? `${s.customers.notDelivered} approval not delivered` : null],
    ['orders', 'Orders placed', s.orders.placed, `${rs(s.orders.value)} · ${s.orders.waiting} waiting · ${s.orders.rejected} rejected`, s.orders.refused || s.orders.cancelled ? `${s.orders.refused} refused · ${s.orders.cancelled} cancelled on the portal` : null],
    ['discounts', 'Discounts approved', s.discounts.approved, `${s.discounts.waiting} waiting · ${s.discounts.rejected} rejected`],
    ['payments', 'Payments settled', s.payments.settled, `${s.payments.open} open`],
    ['cash', 'Cash collected', s.cash.total, `${s.cash.notes} notes · ${s.cash.waiting} waiting`, null, true],
    ['creditNotes', 'Credit notes issued', s.creditNotes.issued, `${s.creditNotes.waiting} waiting · ${s.creditNotes.rejected} rejected`],
    ['mrp', 'MRP fixed', s.mrp.fixed, `${s.mrp.correct} already correct · ${s.mrp.open} open`],
    ['advance', 'Advance orders booked', s.advance.booked, `${s.advance.waiting} waiting · ${s.advance.declined} declined`, s.advance.noVendor || s.advance.refused ? `${s.advance.noVendor} no vendor · ${s.advance.refused} refused by the portal` : null],
    ['experts', 'Expert questions answered', s.experts.answered, `${s.experts.waiting} waiting`, s.experts.unanswered ? `${s.experts.unanswered} never answered` : null],
    ['cheques', 'Cheques — order punched', s.cheques.punched, `${s.cheques.entered} entered · ${s.cheques.withAccounts} with accounts`],
    ['enquiries', 'Enquiries', s.enquiries.total, `${s.enquiries.responded} answered by the agent · ${s.enquiries.converted} became an order or account`, s.enquiries.noResponse ? `${s.enquiries.noResponse} with no response` : null],
    ['loss', 'Loss billing requests', s.loss.total, `${s.loss.approved} approved · ${s.loss.waiting} waiting · ${s.loss.rejected} rejected`, s.loss.loss ? `${rs(s.loss.loss)} below cost` : null],
    ['reports', 'Reports sent', s.reports.sent, `${s.reports.waiting} waiting`, s.reports.missed ? `${s.reports.missed} not delivered` : null],
  ];

  return (
    <div className="space-y-10">
      {/* PERIOD */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="eyebrow">Business overview · last {days} days</div>
        <div className="inline-flex rounded-md border bg-background p-0.5" role="radiogroup" aria-label="Period">
          {PERIODS.map(([d, l]) => (
            <button
              key={d}
              role="radio"
              aria-checked={days === d}
              onClick={() => setDays(d)}
              className={cn('num rounded-[4px] px-3 py-1 text-xs font-medium transition-colors duration-150 cursor-pointer', days === d ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground')}
            >
              {l}
            </button>
          ))}
        </div>
      </div>

      {/* PRIMARY — the numbers that matter most, on the canvas, divided by hairlines. */}
      <section className="-mx-3 -mt-6 grid grid-cols-2 border-b lg:-mx-6 lg:grid-cols-4 lg:divide-x">
        <Primary label="Order value" emphasis value={view.value.now} format={(v) => '₹' + inr(v)} foot={<Change now={view.value.now} before={view.value.before} days={days} unit={(v) => '₹' + short(v)} />} />
        <Primary label="Orders placed" value={view.orders.now} foot={<Change now={view.orders.now} before={view.orders.before} days={days} />} />
        <Primary label="Customers created" value={view.customers.now} foot={<Change now={view.customers.now} before={view.customers.before} days={days} />} />
        <Primary label="Cash collected" value={view.cash.now} format={(v) => '₹' + inr(v)} foot={<Change now={view.cash.now} before={view.cash.before} days={days} unit={(v) => '₹' + short(v)} />} />
      </section>

      {/* SECONDARY — what is waiting on someone right now. */}
      <section className="-mx-3 -mt-4 grid grid-cols-2 sm:-mx-6 sm:grid-cols-4 sm:divide-x">
        <Secondary label="Average order" value={view.avg ? '₹' + short(view.avg) : '—'} foot={`over ${view.orders.now} orders in ${days} days`} />
        <Secondary label="Orders waiting" value={now.ordersWaiting} foot="approval, payment or the portal" onClick={() => onPick('orders')} />
        <Secondary label="Enquiries without a response" value={now.enquiries} foot="the agent has not answered yet" tone={now.enquiries ? 'bad' : null} onClick={() => onPick('enquiries')} />
        <Secondary label="New customers waiting" value={now.customersWaiting} foot="for approval" onClick={() => onPick('customers')} />
      </section>

      {/* PERFORMANCE — one dominant trend, two supporting readings. */}
      <section className="grid grid-cols-1 gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,2.2fr)_minmax(0,1fr)]">
        <div className="min-w-0 rounded-lg border border-transparent p-0 transition-colors duration-200 hover:border-border hover:bg-background sm:-m-5 sm:p-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight">Orders placed, day by day</h2>
              <p className="mt-0.5 text-[13px] text-muted-foreground">Every order the bot placed on the portal, and the customers opened on the same days.</p>
            </div>
            <div className="flex items-center gap-4 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5"><span className="h-[2px] w-4 bg-chart-1" />Orders placed</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-0 w-4 border-t-[1.5px] border-dashed border-chart-2" />Customers created</span>
            </div>
          </div>
          <div className="mt-5"><Trend series={view.series} days={days} /></div>
        </div>
        <div className="min-w-0 rounded-lg border border-transparent transition-colors duration-200 hover:border-border hover:bg-background sm:-m-5 sm:p-5">
          <h2 className="text-[15px] font-semibold tracking-tight">Where orders ended</h2>
          <p className="mt-0.5 mb-5 text-[13px] text-muted-foreground">{view.allInPeriod.length} orders started in the last {days} days.</p>
          <Outcomes rows={view.allInPeriod} />
        </div>
      </section>

      {/* THE BOT — how it served people in the last day. */}
      <section>
        <div className="flex items-baseline justify-between gap-3 border-b pb-3">
          <h2 className="text-[15px] font-semibold tracking-tight">The bot, last 24 hours</h2>
          <span className="hidden text-xs text-muted-foreground sm:inline">From the bot's own measurements</span>
        </div>
        <div className="pt-5"><Health h={health} /></div>
      </section>

      {/* SUPPORTING — every other measure, compact; each opens its records below. */}
      <section>
        <div className="flex items-baseline justify-between gap-3 border-b pb-3">
          <h2 className="text-[15px] font-semibold tracking-tight">Every request the bot handled</h2>
          <span className="hidden text-xs text-muted-foreground sm:inline">Each uses its own date range — choose it in the records below</span>
        </div>
        <div className="-mx-3 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
          {ledger.map(([k, label, value, foot, alert, money]) => {
            const range = rangeLabel(ranges[k]);
            return (
              <button
                key={k}
                onClick={() => onPick(k)}
                className={cn(
                  'group flex items-start justify-between gap-4 border-b px-3 py-3.5 text-left cursor-pointer sm:pr-6',
                  HOVER,
                  activeTab === k ? 'bg-background' : '',
                )}
              >
                <div className="min-w-0">
                  <div className={cn('flex items-center gap-2 text-[13px] font-medium', activeTab === k ? 'text-foreground' : 'text-charcoal group-hover:text-foreground')}>
                    {activeTab === k ? <span className="h-3 w-[2px] bg-primary" aria-hidden /> : null}
                    {label}
                    {range !== 'All time' ? <span className="text-[11px] font-normal text-faint">· {range}</span> : null}
                  </div>
                  <div className="mt-0.5 truncate text-xs text-muted-foreground">{foot}</div>
                  {alert ? <div className="mt-0.5 truncate text-xs text-bad">{alert}</div> : null}
                </div>
                <div className="num shrink-0 text-xl font-semibold tracking-tight">{money ? '₹' + short(value) : inr(value)}</div>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
