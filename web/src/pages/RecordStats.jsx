// STATS FOR ONE RECORD TYPE (redesign, 13 Nov): the rows the table shows — the same dates, status filter and search —
// read as numbers and charts. Nothing is made up: every figure is counted from those rows, and a comparison is shown
// only when the earlier period has rows of its own.
import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { cn, ymd } from '@/lib/utils';
import { bounds, rangeLabel, statusVariant } from '@/lib/dashboard.jsx';

const DAY = 86400000;
const inr = (n) => Math.round(Number(n) || 0).toLocaleString('en-IN');
const short = (n) => {
  const v = Math.round(Number(n) || 0);
  if (v >= 10000000) return (v / 10000000).toFixed(1) + ' Cr';
  if (v >= 100000) return (v / 100000).toFixed(1) + ' L';
  return v.toLocaleString('en-IN');
};
// Who each record is counted under, and which money it carries.
const PERSON = {
  customers: ['openedBy', 'Opened by'],
  orders: ['placedBy', 'Placed by'],
  discounts: ['createdBy', 'Created by'],
  payments: ['checkedBy', 'Checked by'],
  cash: ['agent', 'Agent'],
  creditNotes: ['requestedBy', 'Requested by'],
  mrp: ['reportedBy', 'Reported by'],
  advance: ['offeredBy', 'Offered by'],
  experts: ['askedTo', 'Asked to'],
  cheques: ['agent', 'Agent'],
  reports: ['report', 'Report'],
  enquiries: ['agent', 'Agent'],
  loss: ['placedBy', 'Placed by'],
};
const MONEY = { orders: ['amount', 'Value of these orders'], cash: ['amount', 'Amount collected'], cheques: ['amount', 'Cheque amount'], loss: ['lossTotal', 'Below cost'] };
const BAR = { ok: 'var(--primary)', wait: 'var(--chart-2)', bad: 'var(--charcoal)', info: 'var(--faint)' };
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const cleanWho = (v) => String(v || '').replace(/\s*\(agent\)\s*$/, '').trim() || 'not recorded';
const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

function useWidth() {
  const ref = useRef(null);
  const [w, setW] = useState(800);
  useEffect(() => {
    if (!ref.current) return undefined;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

// One dominant trend: records per day (bars), with the money on hover when the type carries any.
function DayChart({ series, money }) {
  const [ref, W] = useWidth();
  const [hover, setHover] = useState(null);
  const H = 220;
  const pad = { l: 34, r: 8, t: 10, b: 24 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const max = Math.max(4, ...series.map((d) => d.n));
  const step = Math.ceil(max / 4);
  const top = step * 4;
  const bw = iw / Math.max(1, series.length);
  const y = (v) => pad.t + ih - (v / top) * ih;
  const every = Math.ceil(series.length / Math.max(2, Math.floor(iw / 64)));
  const label = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  const h = hover != null ? series[hover] : null;
  return (
    <div ref={ref} className="relative w-full">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        height={H}
        className="block select-none"
        role="img"
        aria-label="Records per day"
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          const i = Math.floor((((e.clientX - b.left) / b.width) * W - pad.l) / bw);
          setHover(i >= 0 && i < series.length ? i : null);
        }}
      >
        {[0, 1, 2, 3, 4].map((g) => (
          <g key={g}>
            <line x1={pad.l} x2={W - pad.r} y1={y(g * step)} y2={y(g * step)} stroke="var(--grid)" shapeRendering="crispEdges" />
            <text x={pad.l - 8} y={y(g * step)} dy="0.32em" textAnchor="end" className="num fill-[var(--faint)] text-[11px]">{g * step}</text>
          </g>
        ))}
        {series.map((d, i) => {
          const bh = Math.max(d.n ? 2 : 0, y(0) - y(d.n));
          return (
            <motion.rect
              key={d.d}
              x={pad.l + i * bw + Math.min(2, bw * 0.15)}
              width={Math.max(1, bw - Math.min(4, bw * 0.3))}
              initial={{ y: y(0), height: 0 }}
              animate={{ y: y(0) - bh, height: bh }}
              transition={{ type: 'spring', stiffness: 300, damping: 34, delay: Math.min(0.15, i * 0.004) }}
              rx={Math.min(2, bw / 4)}
              fill={hover === i ? 'var(--primary-deep)' : 'var(--primary)'}
              fillOpacity={hover == null || hover === i ? 1 : 0.55}
            />
          );
        })}
        {series.map((d, i) => (i % every === 0 || (i === series.length - 1 && i % every >= every / 2) ? (
          <text key={'l' + d.d} x={pad.l + i * bw + bw / 2} y={H - 6} textAnchor="middle" className="fill-[var(--faint)] text-[11px]">{label(d.d)}</text>
        ) : null))}
      </svg>
      {h ? (
        <div
          className="pointer-events-none absolute top-1 z-10 w-44 rounded-md border bg-popover px-3 py-2 text-xs shadow-[0_4px_16px_rgb(0_0_0/0.06)]"
          style={{ left: ((pad.l + hover * bw + bw / 2) / W) * 100 + '%', transform: `translateX(${hover > series.length * 0.6 ? 'calc(-100% - 10px)' : '10px'})` }}
        >
          <div className="mb-1 font-medium">{new Date(h.d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</div>
          <div className="flex justify-between gap-3"><span className="text-muted-foreground">Records</span><span className="num font-semibold">{h.n}</span></div>
          {money ? <div className="flex justify-between gap-3"><span className="text-muted-foreground">{money}</span><span className="num">₹{inr(h.amount)}</span></div> : null}
        </div>
      ) : null}
    </div>
  );
}

// Horizontal bars: a name, its share, its count.
function Bars({ rows, total, tone }) {
  if (!rows.length) return <div className="py-4 text-sm text-muted-foreground">Nothing to show.</div>;
  const max = Math.max(...rows.map((x) => x.n));
  return (
    <ul className="space-y-2.5">
      {rows.map((x) => (
        <li key={x.name}>
          <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
            <span className="flex min-w-0 items-center gap-1.5 truncate text-charcoal" title={x.name}>
              {tone ? <span className="h-2 w-2 shrink-0 rounded-[2px]" style={{ background: BAR[tone(x.name)] }} /> : null}
              <span className="truncate">{x.name}</span>
            </span>
            <span className="num shrink-0">
              <b className="font-semibold">{x.n.toLocaleString('en-IN')}</b>
              {x.amount != null ? <span className="ml-2 text-muted-foreground">₹{short(x.amount)}</span> : null}
              <span className="ml-2 text-faint">{total ? Math.round((x.n / total) * 100) : 0}%</span>
            </span>
          </div>
          <div className="mt-1 h-1.5 w-full rounded-full bg-muted">
            <motion.div className="h-1.5 rounded-full" style={{ background: tone ? BAR[tone(x.name)] : 'var(--chart-2)' }} initial={{ width: 0 }} animate={{ width: (x.n / max) * 100 + '%' }} transition={{ type: 'spring', stiffness: 260, damping: 32 }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function Metric({ label, value, foot, tone }) {
  return (
    <div className="min-w-0 px-4 py-3.5 sm:px-5">
      <div className="text-[11.5px] font-medium text-muted-foreground">{label}</div>
      <div className={cn('num mt-1.5 text-[22px] font-semibold leading-none tracking-tight', tone === 'bad' && 'text-bad', tone === 'primary' && 'text-primary')}>{value}</div>
      {foot ? <div className="mt-1.5 truncate text-[11.5px] text-muted-foreground" title={typeof foot === 'string' ? foot : undefined}>{foot}</div> : null}
    </div>
  );
}

function Panel({ title, sub, children, className }) {
  return (
    <section className={cn('min-w-0 px-4 py-4 sm:px-5', className)}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-[13.5px] font-semibold tracking-tight">{title}</h3>
        {sub ? <span className="text-[11.5px] text-faint">{sub}</span> : null}
      </div>
      {children}
    </section>
  );
}

export default function RecordStats({ tab, rows, range, label }) {
  const by = range.by;
  const [person, personLabel] = PERSON[tab] || [null, ''];
  const [moneyKey, moneyLabel] = MONEY[tab] || [null, null];

  const st = useMemo(() => {
    const at = (x) => (x[by] ? new Date(x[by]) : null);
    const dated = rows.filter((x) => at(x) && !isNaN(at(x)));
    const amount = (list) => list.reduce((t, x) => t + (Number(x[moneyKey]) || 0), 0);
    // The days to draw: the chosen range, or (all time) the last 30 days that have rows.
    let [from, to] = range.range === 'all' ? [null, null] : bounds(range);
    const today = dayStart(new Date());
    if (!to) to = new Date(+today + DAY);
    if (!from) {
      const first = dated.reduce((m, x) => Math.min(m, +at(x)), Infinity);
      from = isFinite(first) ? dayStart(new Date(Math.max(first, +to - 30 * DAY))) : new Date(+to - 30 * DAY);
    }
    const nDays = Math.max(1, Math.min(120, Math.round((+to - +from) / DAY)));
    const start = new Date(+to - nDays * DAY);
    const series = Array.from({ length: nDays }, (_, i) => ({ d: ymd(new Date(+start + i * DAY)), n: 0, amount: 0 }));
    const idx = new Map(series.map((d, i) => [d.d, i]));
    for (const x of dated) {
      const i = idx.get(ymd(at(x)));
      if (i == null) continue;
      series[i].n += 1;
      series[i].amount += Number(x[moneyKey]) || 0;
    }
    const tally = (key, withMoney) => {
      const m = new Map();
      for (const x of rows) {
        const k = key(x);
        const v = m.get(k) || { name: k, n: 0, amount: withMoney ? 0 : undefined };
        v.n += 1;
        if (withMoney) v.amount += Number(x[moneyKey]) || 0;
        m.set(k, v);
      }
      return [...m.values()].sort((a, b) => b.n - a.n || (b.amount || 0) - (a.amount || 0));
    };
    const statuses = tally((x) => String(x.status || 'not recorded'));
    const people = person ? tally((x) => cleanWho(x[person]), !!moneyKey) : [];
    const customers = tab !== 'reports' && tab !== 'mrp' ? tally((x) => String(x.customer || 'not recorded').trim(), !!moneyKey).filter((x) => x.name !== 'not recorded') : [];
    const week = WEEK.map((name) => ({ name, n: 0 }));
    for (const x of dated) week[(at(x).getDay() + 6) % 7].n += 1;
    const v = (k) => rows.filter((x) => statusVariant(String(x.status || '')) === k).length;
    const todayN = dated.filter((x) => +at(x) >= +today).length;
    const busiest = series.reduce((b, d) => (d.n > b.n ? d : b), { n: 0 });
    // The same length of time just before, when a range is chosen — only to compare against.
    return { series, statuses, people, customers, week, ok: v('ok'), wait: v('wait'), bad: v('bad'), todayN, busiest, money: moneyKey ? amount(rows) : null, daysWithRows: series.filter((d) => d.n).length, nDays };
  }, [rows, by, range, moneyKey, person, tab]);

  const total = rows.length;
  const decided = st.ok + st.bad;
  if (!total)
    return <div className="p-12 text-center text-sm text-muted-foreground">No {label.toLowerCase()} on these dates with this filter — change the dates or the status above.</div>;

  return (
    <div>
      {/* SUMMARY */}
      <div className="grid grid-cols-2 border-b sm:grid-cols-3 lg:grid-cols-5 lg:divide-x">
        <Metric label={`${label} · ${rangeLabel(range)}`} value={total.toLocaleString('en-IN')} foot={`${st.todayN} today`} />
        {st.money != null ? <Metric label={moneyLabel} tone={tab === 'loss' ? 'bad' : 'primary'} value={'₹' + short(st.money)} foot={`average ₹${short(st.money / total)}`} /> : <Metric label="Busiest day" value={st.busiest.n ? st.busiest.n.toLocaleString('en-IN') : '—'} foot={st.busiest.n ? new Date(st.busiest.d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }) : 'no dated rows'} />}
        <Metric label="Done" value={st.ok.toLocaleString('en-IN')} foot={decided ? `${Math.round((st.ok / decided) * 100)}% of those decided` : 'none decided yet'} />
        <Metric label="Waiting" value={st.wait.toLocaleString('en-IN')} foot="on someone now" />
        <Metric label="Rejected or failed" value={st.bad.toLocaleString('en-IN')} tone={st.bad ? 'bad' : null} foot={total ? `${Math.round((st.bad / total) * 100)}% of all` : ''} />
      </div>

      {/* THE TREND */}
      <Panel title={`${label} per day`} sub={`${st.daysWithRows} of ${st.nDays} days had records · counted by ${by === 'at' ? 'date' : by.replace(/At$/, '').replace(/([A-Z])/g, ' $1').toLowerCase()}`} className="border-b">
        <DayChart series={st.series} money={moneyLabel} />
      </Panel>

      {/* DISTRIBUTIONS */}
      <div className="grid grid-cols-1 lg:grid-cols-3 lg:divide-x">
        <Panel title="By status" sub={`${st.statuses.length} statuses`} className="border-b lg:border-b-0">
          <Bars rows={st.statuses} total={total} tone={(n) => statusVariant(n)} />
        </Panel>
        <Panel title={`By ${personLabel.toLowerCase() || 'person'}`} sub={st.people.length ? `top ${Math.min(8, st.people.length)} of ${st.people.length}` : null} className="border-b lg:border-b-0">
          <Bars rows={st.people.slice(0, 8)} total={total} />
        </Panel>
        <Panel title={st.customers.length ? 'Top customers' : 'By weekday'} sub={st.customers.length ? `top ${Math.min(8, st.customers.length)} of ${st.customers.length}` : 'all dated rows'}>
          <Bars rows={st.customers.length ? st.customers.slice(0, 8) : st.week} total={total} />
        </Panel>
      </div>
      {st.customers.length ? (
        <Panel title="By weekday" sub="which days the work arrives" className="border-t">
          <div className="grid grid-cols-7 gap-2">
            {st.week.map((d) => {
              const max = Math.max(1, ...st.week.map((x) => x.n));
              return (
                <div key={d.name} className="text-center">
                  <div className="flex h-16 items-end justify-center">
                    <motion.div className="w-full max-w-[44px] rounded-t-[3px]" style={{ background: d.n === max ? 'var(--primary)' : 'var(--chart-2)', opacity: d.n === max ? 1 : 0.6 }} initial={{ height: 0 }} animate={{ height: (d.n / max) * 64 }} transition={{ type: 'spring', stiffness: 280, damping: 32 }} />
                  </div>
                  <div className="mt-1 text-[11px] text-muted-foreground">{d.name}</div>
                  <div className="num text-[12px] font-semibold">{d.n}</div>
                </div>
              );
            })}
          </div>
        </Panel>
      ) : null}
    </div>
  );
}
