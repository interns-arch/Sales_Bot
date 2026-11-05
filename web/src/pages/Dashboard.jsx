import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, animate, useMotionValue, useTransform } from 'framer-motion';
import {
  UserPlus, ShoppingCart, Percent, Wallet, ReceiptText, Tag, CalendarClock, MessageCircleQuestion, Landmark, FileBarChart,
  Search, Download, ChevronRight, RefreshCw, AlertTriangle, KeyRound, Phone, Trash2, Plus, Loader2, X, Users, Pencil, Trophy, Inbox, TrendingDown, BarChart3,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Select } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/table';
import { cn, when, rs, ymd, store, fmtPhone } from '@/lib/utils';
import { setSuperAdmin, DATE_BY, PRESETS, TABS, blankRange, bounds, byDay, rangeLabel, rowsOf, summaryOf, Dash } from '@/lib/dashboard.jsx';
import { downloadOne, downloadAll } from '@/lib/excel';

const PAGE = 100;
const saveKey = (k) => { try { k ? localStorage.setItem('dashKey', k) : localStorage.removeItem('dashKey'); } catch { /* ignore */ } };

// ---------------------------------------------------------------- data
// What the dashboard last showed: back on it from another screen, it shows at once.
let lastData = null;
let lastBody = '';
function useDashboard() {
  // Kept as plain text under "dashKey", as the old page kept it.
  const [key, setKey] = useState(() => {
    const q = new URLSearchParams(location.search).get('key');
    if (q) {
      saveKey(q);
      history.replaceState(null, '', location.pathname);
      return q;
    }
    try { return localStorage.getItem('dashKey') || ''; } catch { return ''; }
  });
  const [data, setDataNow] = useState(lastData);
  const setData = useCallback((v) => setDataNow((d) => (lastData = typeof v === 'function' ? v(d) : v)), []);
  const [state, setState] = useState(lastData ? 'ready' : 'loading'); // loading | ready | login | error
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const last = useRef(lastBody);
  const moreSoon = useRef(false);

  const load = useCallback(async (k = key) => {
    setBusy(true);
    try {
      const r = await fetch('/api/dashboard', { headers: k ? { 'x-dashboard-key': k } : {}, credentials: 'same-origin' });
      if (r.status === 401) {
        saveKey('');
        setState('login');
        setError(k ? 'Wrong password.' : '');
        return;
      }
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
      const text = await r.text();
      // An older copy, answered at once while a fresh one is built: read again shortly.
      if (Number(r.headers.get('x-data-age')) > 20 && !moreSoon.current) {
        moreSoon.current = true;
        setTimeout(() => load(k), 6000);
      } else if (Number(r.headers.get('x-data-age')) <= 20) moreSoon.current = false;
      // THE SAME DATA DRAWS NOTHING: the minute's refresh only touches the
      // screen when something changed — nobody loses their place.
      const body = text.replace(/"at":"[^"]*"/, '');
      setSuperAdmin(JSON.parse(text).superAdmin);
      if (body !== last.current) {
        last.current = body;
        lastBody = body;
        dispatchEvent(new Event('role-changed'));
        setData(JSON.parse(text));
      } else setData((d) => (d ? { ...d, at: JSON.parse(text).at } : JSON.parse(text)));
      setState('ready');
      setError('');
    } catch (e) {
      setError(e.message);
      setState((s) => (s === 'ready' ? 'ready' : 'error'));
    } finally {
      setBusy(false);
    }
  }, [key]);

  useEffect(() => {
    load();
    const t = setInterval(() => load(), 60000);
    return () => clearInterval(t);
  }, [load]);

  const signIn = (k) => {
    saveKey(k);
    setKey(k);
  };
  return { key, data, state, error, busy, load, signIn };
}

// ---------------------------------------------------------------- bits
function Counter({ value }) {
  const mv = useMotionValue(value);
  const shown = useTransform(mv, (v) => Math.round(v).toLocaleString('en-IN'));
  useEffect(() => {
    const c = animate(mv, value, { duration: 0.6, ease: 'easeOut' });
    return () => c.stop();
  }, [value, mv]);
  return <motion.span>{shown}</motion.span>;
}

function StatCard({ icon: Icon, title, value, sub, range, active, onClick, i }) {
  return (
    <motion.button
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: i * 0.03, duration: 0.3 }}
      whileHover={{ y: -2 }}
      onClick={onClick}
      className={cn(
        'group rounded-xl border bg-card p-4 text-left shadow-sm transition-colors cursor-pointer hover:border-foreground/20',
        active && 'ring-2 ring-primary/80 border-transparent',
      )}
    >
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">{title}</span>
        <span className="grid h-7 w-7 place-items-center rounded-md bg-muted text-muted-foreground group-hover:text-foreground">
          <Icon className="h-3.5 w-3.5" />
        </span>
      </div>
      <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">
        <Counter value={value} />
      </div>
      <div className="mt-1 text-xs leading-relaxed text-muted-foreground">{sub}</div>
      {range !== 'All time' ? <div className="mt-2"><Badge variant="info">{range}</Badge></div> : null}
    </motion.button>
  );
}

function KeyLogin({ onSubmit, error }) {
  const [k, setK] = useState('');
  return (
    <div className="grid min-h-[70vh] place-items-center px-4">
      <motion.div initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} className="w-full max-w-sm">
        <Card className="p-6">
          <div className="mb-4 grid h-10 w-10 place-items-center rounded-lg bg-muted"><KeyRound className="h-5 w-5" /></div>
          <div className="text-lg font-semibold">Sign in</div>
          <p className="mt-1 text-sm text-muted-foreground">Enter your admin or super admin password.</p>
          <form
            className="mt-4 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (k.trim()) onSubmit(k.trim());
            }}
          >
            <Input type="password" autoFocus placeholder="Password" value={k} onChange={(e) => setK(e.target.value)} />
            <Button className="w-full" type="submit">Open dashboard</Button>
            {error ? <div className="text-sm text-bad">{error}</div> : null}
          </form>
        </Card>
      </motion.div>
    </div>
  );
}

function LoadingView() {
  return (
    <div className="mx-auto max-w-[1500px] space-y-4 p-4 sm:p-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 10 }).map((_, i) => <Skeleton key={i} className="h-[118px] rounded-xl" />)}
      </div>
      <Skeleton className="h-10 w-full max-w-3xl" />
      <Skeleton className="h-[420px] w-full rounded-xl" />
    </div>
  );
}

// ---------------------------------------------------------------- page
// HOW THE BOT IS DOING (core/metrics; QA review): the last 24 hours.
function useHealth(dashKey, ready) {
  const [h, setH] = useState(null);
  useEffect(() => {
    if (!ready) return undefined;
    let live = true;
    const get = () =>
      fetch('/api/metrics?hours=24', { credentials: 'same-origin', headers: dashKey ? { 'x-dashboard-key': dashKey } : {} })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => live && j && setH(j))
        .catch(() => {});
    get();
    const t = setInterval(get, 60000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [dashKey, ready]);
  return h;
}
const secs = (ms) => (ms == null ? '—' : ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' s');

function HealthStrip({ h }) {
  if (!h) return null;
  const o = (h.agentTurns && h.agentTurns.outcomes) || {};
  const guarded = Object.entries(o).filter(([k]) => k.startsWith('guard:')).reduce((s, [, n]) => s + n, 0);
  const items = [
    ['Reply time (typical / slow)', h.replies.n ? `${secs(h.replies.p50)} / ${secs(h.replies.p90)}` : '—', `${h.replies.n} replies`, h.replies.p90 > 30000 ? 'wait' : 'ok'],
    ['AI turns', String(h.agentTurns.n), `${o.replied || 0} answered · ${o.paused || 0} to a person · ${guarded} caught & rewritten`, 'ok'],
    ['AI problems', String((o.timeout || 0) + (o.failed || 0)), `${o.timeout || 0} too slow · ${o.failed || 0} failed`, (o.timeout || 0) + (o.failed || 0) ? 'bad' : 'ok'],
    ['Dealer portal', h.portal.n ? secs(h.portal.p90) : '—', `${h.portal.errors} errors of ${h.portal.n} calls`, h.portal.errors ? 'wait' : 'ok'],
    ['Messages the bot failed on', String(h.crashes), h.crashes ? 'customers were told, admins alerted' : 'none', h.crashes ? 'bad' : 'ok'],
  ];
  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center justify-between">
        <div className="text-sm font-semibold">Bot health — last 24 hours</div>
        <span className="text-xs text-muted-foreground">from the bot's own measurements</span>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {items.map(([k, v, sub, tone]) => (
          <div key={k} className="rounded-lg border bg-muted/30 px-3 py-2.5">
            <div className="text-xs text-muted-foreground">{k}</div>
            <div className={cn('mt-0.5 text-lg font-semibold tabular-nums', tone === 'bad' ? 'text-bad' : tone === 'wait' ? 'text-wait' : '')}>{v}</div>
            <div className="text-xs text-muted-foreground">{sub}</div>
          </div>
        ))}
      </div>
    </Card>
  );
}

export default function Dashboard() {
  const { key, data, state, error, busy, load, signIn } = useDashboard();
  const health = useHealth(key, state === 'ready');
  const [tab, setTab] = useState(() => store.get('dashTab', 'customers'));
  const [filter, setFilter] = useState('all');
  // Enquiries: by the customer's agent, and by who the message went to.
  const [enqAgent, setEnqAgent] = useState('all');
  const [enqTo, setEnqTo] = useState('all');
  const [typed, setTyped] = useState('');
  const search = typed.trim().toLowerCase();
  const [open, setOpen] = useState(() => new Set());
  const [shown, setShown] = useState(PAGE);
  const [ranges, setRanges] = useState(() => {
    const base = Object.fromEntries(Object.keys(DATE_BY).map((k) => [k, blankRange(k)]));
    const saved = store.get('dashRanges', null);
    if (saved) for (const k of Object.keys(base)) if (saved[k]) base[k] = { ...base[k], ...saved[k] };
    return base;
  });
  useEffect(() => store.set('dashRanges', ranges), [ranges]);
  useEffect(() => store.set('dashTab', tab), [tab]);
  useEffect(() => setShown(PAGE), [tab, filter, search]);

  const r = ranges[tab] || blankRange('customers');
  const setR = (patch) => setRanges((all) => ({ ...all, [tab]: { ...all[tab], ...patch } }));
  const s = useMemo(() => (data ? summaryOf(data, ranges) : null), [data, ranges]);
  const inTab = useMemo(() => (data && TABS[tab] ? rowsOf(data, ranges, tab) : []), [data, ranges, tab]);
  const list = useMemo(
    () =>
      inTab.filter(
        (x) =>
          (filter === 'all' || x.status === filter) &&
          (!search || JSON.stringify(x).toLowerCase().includes(search)) &&
          (tab !== 'enquiries' || ((enqAgent === 'all' || (x.agent || 'none mapped') === enqAgent) && (enqTo === 'all' || (x.sentTo || '—') === enqTo))),
      ),
    [inTab, filter, search, tab, enqAgent, enqTo],
  );

  if (state === 'login') return <KeyLogin onSubmit={signIn} error={error} />;
  if (!data) {
    if (state === 'error')
      return (
        <div className="grid min-h-[60vh] place-items-center p-6 text-center">
          <div>
            <AlertTriangle className="mx-auto mb-2 h-6 w-6 text-wait" />
            <div className="font-medium">Could not load the dashboard</div>
            <div className="text-sm text-muted-foreground">{error}</div>
            <Button className="mt-4" variant="outline" onClick={() => load()}>Try again</Button>
          </div>
        </div>
      );
    return <LoadingView />;
  }

  const lbl = (w) => rangeLabel(ranges[w]);
  const pick = (w) => {
    setTab(w);
    setFilter('all');
  };
  const cards = [
    ['customers', UserPlus, 'Customers created', s.customers.created, <>{s.customers.waiting} waiting · {s.customers.rejected} rejected{s.customers.notDelivered ? <> · <span className="text-bad">{s.customers.notDelivered} not delivered</span></> : null}</>],
    ['orders', ShoppingCart, 'Orders placed', s.orders.placed, <>{rs(s.orders.value)} · {s.orders.waiting} waiting · {s.orders.rejected} rejected{s.orders.refused ? <> · <span className="text-bad">{s.orders.refused} refused</span></> : null}{s.orders.cancelled ? <> · <span className="text-bad">{s.orders.cancelled} cancelled</span></> : null}</>],
    ['discounts', Percent, 'Discounts approved', s.discounts.approved, <>{s.discounts.waiting} waiting · {s.discounts.rejected} rejected</>],
    ['payments', Wallet, 'Payments settled', s.payments.settled, <>{s.payments.open} open</>],
    ['cash', Wallet, 'Cash collected (₹)', s.cash.total, <>{s.cash.notes} notes · {s.cash.waiting} waiting</>],
    ['creditNotes', ReceiptText, 'Credit notes issued', s.creditNotes.issued, <>{s.creditNotes.waiting} waiting · {s.creditNotes.rejected} rejected</>],
    ['mrp', Tag, 'MRP fixed', s.mrp.fixed, <>{s.mrp.correct} already correct · {s.mrp.open ? <span className="text-wait">{s.mrp.open} open</span> : '0 open'}</>],
    ['advance', CalendarClock, 'Advance orders booked', s.advance.booked, <>{s.advance.waiting} waiting · {s.advance.declined} declined{s.advance.noVendor ? <> · <span className="text-bad">{s.advance.noVendor} no vendor</span></> : null}{s.advance.refused ? <> · <span className="text-bad">{s.advance.refused} refused by portal</span></> : null}</>],
    ['experts', MessageCircleQuestion, 'Expert questions answered', s.experts.answered, <>{s.experts.waiting} waiting{s.experts.unanswered ? <> · <span className="text-bad">{s.experts.unanswered} never answered</span></> : null}</>],
    ['cheques', Landmark, 'Cheques — order punched', s.cheques.punched, <>{s.cheques.entered} entered · {s.cheques.withAccounts} with accounts</>],
    ['enquiries', Inbox, 'Enquiries', s.enquiries.total, <>{s.enquiries.responded} agent responded · {s.enquiries.noResponse ? <span className="text-bad">{s.enquiries.noResponse} no response</span> : '0 no response'} · {s.enquiries.noAgent} no agent mapped · {s.enquiries.converted} became order / account</>],
    ['loss', TrendingDown, 'Loss billing requests', s.loss.total, <><span className="text-bad">{rs(s.loss.loss)} loss</span> · {s.loss.approved} approved ({rs(s.loss.approvedLoss)}) · {s.loss.waiting} waiting · {s.loss.rejected} rejected</>],
    ['reports', FileBarChart, 'Reports sent', s.reports.sent, <>{s.reports.missed ? <span className="text-bad">{s.reports.missed} not delivered</span> : '0 not delivered'} · {s.reports.waiting} waiting</>],
  ];
  const down = Object.entries(data.sources || {}).filter(([, v]) => v !== 'ok');
  const T = TABS[tab];
  const days = T && r.range !== 'all' ? byDay(r, list) : [];
  const dayNames = [...new Set(days.flatMap(([, c]) => Object.keys(c)))];
  const span = (w) => {
    const rr = ranges[w];
    if (rr.range === 'all') return null;
    const [bf, bt] = bounds(rr);
    return (bf ? ymd(bf) : 'start') + '-to-' + (bt ? ymd(new Date(+bt - 1)) : ymd(new Date()));
  };
  const fail = (e) => alert('Could not make the Excel file: ' + e.message);

  return (
    <div className="mx-auto max-w-[1500px] space-y-5 p-4 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
          <p className="text-sm text-muted-foreground">Customers, orders, discounts, payments and every request the bot handled.</p>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>Updated {when(data.at)}</span>
          <Button variant="ghost" size="icon" onClick={() => load()} title="Refresh now">
            <RefreshCw className={cn('h-4 w-4', busy && 'animate-spin')} />
          </Button>
        </div>
      </div>

      {down.length ? (
        <div className="flex items-start gap-2 rounded-lg border border-wait/30 bg-wait-bg px-4 py-3 text-sm text-wait">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>Portal: {down.map(([k, v]) => `${k}: ${v}`).join(' · ')} — showing the bot's own record for these.</div>
        </div>
      ) : null}

      <HealthStrip h={health} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {cards.map(([w, icon, title, value, sub], i) => (
          <StatCard key={w} i={i} icon={icon} title={title} value={value} sub={sub} range={lbl(w)} active={tab === w} onClick={() => pick(w)} />
        ))}
      </div>

      {/* SUPER ADMIN (founder, 30 Oct: "this super admin feature not showing when I open
          with 654321"): a normal sign-in that is still active never asks for a key, so the
          switch is here; and when on, it says so and where the buttons are. */}
      {data && data.superAdmin ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
          <Badge variant="wait">Super Admin</Badge>
          <span>Open a row that is <b>waiting for approval</b> (Customers or Discounts) to <b>edit</b> it or <b>send the approval again</b>.</span>
        </div>
      ) : (
        <div className="flex justify-end">
          <button type="button" className="text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => { const k = window.prompt('Super Admin key'); if (k) signIn(k.trim()); }}>
            Super Admin sign-in
          </button>
        </div>
      )}

      <Tabs value={tab} onValueChange={pick}>
        <div className="-mx-4 overflow-x-auto px-4 scroll-thin sm:mx-0 sm:px-0">
          <TabsList className="flex-nowrap sm:flex-wrap">
            {Object.entries(TABS).map(([k, v]) => (
              <TabsTrigger key={k} value={k}>
                {v.label}
                <span className="rounded bg-muted-foreground/10 px-1.5 text-[11px] tabular-nums">{rowsOf(data, ranges, k).length}</span>
              </TabsTrigger>
            ))}
            <TabsTrigger value="poc"><Phone className="h-3.5 w-3.5" />POC numbers</TabsTrigger>
            <TabsTrigger value="agents"><Users className="h-3.5 w-3.5" />Sales agents</TabsTrigger>
            <TabsTrigger value="board"><Trophy className="h-3.5 w-3.5" />Agent leaderboard</TabsTrigger>
            <TabsTrigger value="stats"><BarChart3 className="h-3.5 w-3.5" />Stats</TabsTrigger>
          </TabsList>
        </div>
      </Tabs>

      {/* New content mounts at once and fades in — never waits on the old one leaving. */}
      <motion.div key={tab} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }}>
          {tab === 'poc' ? (
            <Poc dashKey={key} />
          ) : tab === 'agents' ? (
            <Agents dashKey={key} />
          ) : tab === 'board' ? (
            <AgentBoard dashKey={key} />
          ) : tab === 'stats' ? (
            <OrderStats orders={data.orders || []} />
          ) : (
            <Card className="overflow-hidden">
              {/* toolbar */}
              <div className="flex flex-col gap-3 border-b p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-[220px] flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input className="pl-9 pr-8" placeholder="Search name, phone, GSTIN, order, agent…" value={typed} onChange={(e) => setTyped(e.target.value)} />
                    {typed ? (
                      <button className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground cursor-pointer" onClick={() => setTyped('')}>
                        <X className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </div>
                  <Select
                    value={r.range}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v === 'custom' && !r.from && !r.to) {
                        const t = ymd(new Date());
                        setR({ range: v, from: t, to: t });
                      } else setR({ range: v });
                    }}
                  >
                    {PRESETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </Select>
                  {r.range === 'custom' ? (
                    <>
                      <Input type="date" className="w-auto" value={r.from} onChange={(e) => setR({ from: e.target.value, range: 'custom' })} />
                      <span className="text-xs text-muted-foreground">to</span>
                      <Input type="date" className="w-auto" value={r.to} onChange={(e) => setR({ to: e.target.value, range: 'custom' })} />
                    </>
                  ) : null}
                  {tab === 'enquiries' ? (
                    <>
                      <Select value={enqAgent} onChange={(e) => setEnqAgent(e.target.value)} title="Agent = who the portal maps the customer to">
                        <option value="all">Agent: all</option>
                        {[...new Set(inTab.map((x) => x.agent || 'none mapped'))].sort().map((a) => <option key={a} value={a}>Agent: {a}</option>)}
                      </Select>
                      <Select value={enqTo} onChange={(e) => setEnqTo(e.target.value)} title="Sent to = who got the message">
                        <option value="all">Sent to: all</option>
                        {[...new Set(inTab.map((x) => x.sentTo || '—'))].sort().map((a) => <option key={a} value={a}>Sent to: {a}</option>)}
                      </Select>
                    </>
                  ) : null}
                  {DATE_BY[tab].length > 1 ? (
                    <Select value={r.by} onChange={(e) => setR({ by: e.target.value })} title="Count by">
                      {DATE_BY[tab].map(([f, l]) => <option key={f} value={f}>By: {l}</option>)}
                    </Select>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {['all', ...T.statuses].map((st) => (
                      <button
                        key={st}
                        onClick={() => setFilter(st)}
                        className={cn(
                          'relative rounded-full border px-3 py-1 text-xs font-medium transition-colors cursor-pointer',
                          st === filter ? 'border-transparent text-primary-foreground' : 'text-muted-foreground hover:text-foreground hover:border-foreground/30',
                        )}
                      >
                        {st === filter && <motion.span layoutId={'chip-' + tab} className="absolute inset-0 rounded-full bg-primary" transition={{ type: 'spring', bounce: 0.15, duration: 0.35 }} />}
                        <span className="relative">{st}</span>
                      </button>
                    ))}
                  </div>
                  <div className="ml-auto flex gap-2">
                    <Button variant="outline" size="sm" onClick={() => downloadOne({ which: tab, label: T.label, rows: list, filter, span: span(tab), search }).catch(fail)}>
                      <Download />Excel ({list.length})
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      title="One file, a sheet per tab — each tab's own dates, with the search applied"
                      onClick={() =>
                        downloadAll({
                          search,
                          sheets: Object.keys(TABS).map((k) => ({ which: k, label: TABS[k].label, rows: rowsOf(data, ranges, k).filter((x) => !search || JSON.stringify(x).toLowerCase().includes(search)) })),
                        }).catch(fail)
                      }
                    >
                      <Download />All tabs
                    </Button>
                  </div>
                </div>
              </div>

              {/* day by day */}
              {r.range !== 'all' ? (
                <div className="border-b bg-muted/30 px-4 py-3">
                  <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                    <Badge variant="info">{rangeLabel(r)}</Badge> day by day
                  </div>
                  {days.length ? (
                    <div className="overflow-x-auto scroll-thin">
                      <table className="text-sm">
                        <thead className="text-xs text-muted-foreground">
                          <tr>
                            <th className="py-1 pr-6 text-left font-medium">Date</th>
                            {dayNames.map((n) => <th key={n} className="px-3 py-1 text-right font-medium">{n}</th>)}
                            <th className="pl-3 py-1 text-right font-medium">Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {days.map(([d, c]) => (
                            <tr key={d} className="border-t border-border/60">
                              <td className="py-1.5 pr-6 whitespace-nowrap">{new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' })}</td>
                              {dayNames.map((n) => <td key={n} className="px-3 py-1.5 text-right tabular-nums">{c[n] ? <b>{c[n]}</b> : <span className="text-muted-foreground">0</span>}</td>)}
                              <td className="pl-3 py-1.5 text-right font-semibold tabular-nums">{Object.values(c).reduce((a, b) => a + b, 0)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="text-sm text-muted-foreground">Nothing on these dates{DATE_BY[tab].length > 1 && r.by === 'decidedAt' ? ' (counted by the day it was decided)' : ''}.</div>
                  )}
                </div>
              ) : null}

              {/* Cash collected: each agent's total on these dates (rejected left out). */}
              {tab === 'cash' && list.length ? (
                <div className="flex flex-wrap gap-2 border-b px-4 py-3 text-sm">
                  {Object.entries(list.filter((x) => x.status !== 'rejected').reduce((all, x) => ({ ...all, [x.agent || '—']: (all[x.agent || '—'] || 0) + (Number(x.amount) || 0) }), {}))
                    .sort((a, b) => b[1] - a[1])
                    .map(([who, total]) => (
                      <span key={who} className="rounded-md border px-2.5 py-1"><span className="text-muted-foreground">{who}</span> <b className="tabular-nums">{rs(total)}</b></span>
                    ))}
                </div>
              ) : null}

              {/* rows */}
              {list.length ? (
                <div className="overflow-x-auto scroll-thin">
                  <table className="w-full min-w-[900px] text-sm">
                    <thead className="sticky top-0 z-10 bg-card">
                      <tr className="border-b">
                        <th className="w-8" />
                        {T.cols.map((c) => <th key={c} className="h-10 px-3 text-left text-xs font-medium text-muted-foreground whitespace-nowrap">{c}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {list.slice(0, shown).map((x, i) => {
                        const id = tab + ':' + (x.id || x.at || i);
                        const isOpen = open.has(id);
                        const toggle = () => setOpen((o) => { const n = new Set(o); n.has(id) ? n.delete(id) : n.add(id); return n; });
                        return (
                          <Fragment key={id}>
                            <tr onClick={toggle} className={cn('border-b cursor-pointer transition-colors hover:bg-muted/50', isOpen && 'bg-muted/40')}>
                              <td className="pl-3 py-2.5 align-top">
                                <motion.span animate={{ rotate: isOpen ? 90 : 0 }} className="inline-block text-muted-foreground"><ChevronRight className="h-4 w-4" /></motion.span>
                              </td>
                              {T.row(x).map((c, j) => <td key={j} className="px-3 py-2.5 align-top">{c}</td>)}
                            </tr>
                            <AnimatePresence initial={false}>
                              {isOpen ? (
                                <tr className="border-b bg-muted/30">
                                  <td colSpan={T.cols.length + 1} className="p-0">
                                    <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.22 }} className="overflow-hidden">
                                      <div className="px-11 py-4">{T.detail(x)}</div>
                                    </motion.div>
                                  </td>
                                </tr>
                              ) : null}
                            </AnimatePresence>
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                  {list.length > shown ? (
                    <div className="flex items-center justify-center gap-3 border-t p-3 text-sm text-muted-foreground">
                      Showing {shown} of {list.length}
                      <Button variant="outline" size="sm" onClick={() => setShown((n) => n + PAGE)}>Show more</Button>
                      <Button variant="ghost" size="sm" onClick={() => setShown(list.length)}>Show all</Button>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="p-12 text-center text-sm text-muted-foreground">Nothing here{search ? ` for "${typed.trim()}"` : ''}.</div>
              )}
            </Card>
          )}
      </motion.div>
      <p className="text-xs text-muted-foreground">Click a row for every detail. Refreshes every minute without moving anything you are reading.</p>
    </div>
  );
}

// ---------------------------------------------------------------- POC
// A CUSTOMER'S SECONDARY NUMBERS (founder, 5 Oct): search any customer, see
// their profile, add the other numbers they order from, delete one.
function Poc({ dashKey }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState(null);
  const [profile, setProfile] = useState(null);
  const [numbers, setNumbers] = useState([]);
  const [phone, setPhone] = useState('');
  const [label, setLabel] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const req = async (url, opts = {}) => {
    const r = await fetch(url, { ...opts, credentials: 'same-origin', headers: { ...(dashKey ? { 'x-dashboard-key': dashKey } : {}), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    return j;
  };
  const doSearch = async () => {
    setBusy(true); setErr(''); setMsg(''); setSel(null); setProfile(null);
    try { setRows((await req('/api/poc/search?q=' + encodeURIComponent(q))).rows); } catch (e) { setErr(e.message); setRows([]); }
    setBusy(false);
  };
  const openAcc = async (id) => {
    setSel(id); setBusy(true); setErr(''); setMsg(''); setProfile(null);
    try { const j = await req('/api/poc/account/' + encodeURIComponent(id)); setProfile(j.profile); setNumbers(j.numbers); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const add = async () => {
    setErr(''); setMsg('');
    try {
      const j = await req('/api/poc/account/' + encodeURIComponent(sel) + '/numbers', { method: 'POST', body: JSON.stringify({ phone, label }) });
      setNumbers(j.numbers); setMsg('Added — the bot now treats ' + phone + ' as ' + profile.name + '.'); setPhone(''); setLabel('');
    } catch (e) { setErr(e.message); }
  };
  const del = async (p) => {
    if (!confirm('Remove +' + p + ' from ' + profile.name + '? The bot will stop treating it as this customer.')) return;
    setErr(''); setMsg('');
    try { const j = await req('/api/poc/account/' + encodeURIComponent(sel) + '/numbers/' + encodeURIComponent(p), { method: 'DELETE' }); setNumbers(j.numbers); setMsg('+' + p + ' removed.'); } catch (e) { setErr(e.message); }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Card className="overflow-hidden">
        <div className="border-b p-4">
          <div className="font-semibold">POC — a customer's other numbers</div>
          <div className="mt-1 text-sm text-muted-foreground">Search a customer by name, mobile or GSTIN. Every number added can order and do everything on WhatsApp as that customer.</div>
          <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); doSearch(); }}>
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input className="pl-9" placeholder="Customer name, mobile or GSTIN…" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <Button type="submit" disabled={busy && !sel}>{busy && !sel ? <Loader2 className="animate-spin" /> : <Search />}Search</Button>
          </form>
        </div>
        {err ? <div className="border-b bg-bad-bg px-4 py-2.5 text-sm text-bad">{err}</div> : null}
        {rows === null ? (
          <div className="p-10 text-center text-sm text-muted-foreground">Search to see customers.</div>
        ) : rows.length ? (
          <div className="max-h-[560px] overflow-auto scroll-thin">
            {rows.map((r) => (
              <button
                key={r.id}
                onClick={() => openAcc(r.id)}
                className={cn('flex w-full items-start justify-between gap-3 border-b px-4 py-3 text-left transition-colors hover:bg-muted/50 cursor-pointer', String(r.id) === String(sel) && 'bg-muted')}
              >
                <div className="min-w-0">
                  <div className="truncate font-medium">{r.name}</div>
                  <div className="text-xs text-muted-foreground">
                    account {r.id}{r.phone ? ' · ' + fmtPhone(r.phone) : ''}{r.state ? ' · ' + r.state : ''}{r.agent ? ' · ' + r.agent : ''}
                  </div>
                </div>
                {r.pocs ? <Badge variant="info">{r.pocs} POC</Badge> : null}
              </button>
            ))}
          </div>
        ) : (
          <div className="p-10 text-center text-sm text-muted-foreground">No customer found.</div>
        )}
      </Card>

      <Card className="p-5">
        {!sel ? (
          <div className="grid h-full min-h-[240px] place-items-center text-sm text-muted-foreground">Pick a customer to see their numbers.</div>
        ) : !profile ? (
          <div className="space-y-3"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-4 w-1/3" /><Skeleton className="h-24 w-full" /></div>
        ) : (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <div className="text-lg font-semibold">{profile.name}</div>
            <div className="text-sm text-muted-foreground">account {profile.id}{profile.agent ? ' · agent ' + profile.agent : ''}</div>
            <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              {[
                ['Main mobile', profile.phone ? fmtPhone(profile.phone) : null],
                ['GSTIN', profile.gst],
                ['Address', [profile.address, profile.state].filter(Boolean).join(', ')],
                ['Email', profile.email],
                ['Home branch', profile.branch],
                ['Due now', profile.balance != null ? rs(profile.balance) : null],
              ].filter(([, v]) => v).map(([k, v]) => (
                <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="break-words">{v}</dd></div>
              ))}
            </dl>
            <div className="mt-5 text-sm font-medium">Secondary numbers ({numbers.length})</div>
            <div className="mt-2 space-y-2">
              <AnimatePresence initial={false}>
                {numbers.map((n) => (
                  <motion.div key={n.phone} layout initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: 12 }} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2">
                    <div>
                      <div className="font-medium">{fmtPhone(n.phone)}</div>
                      <div className="text-xs text-muted-foreground">{n.label || '—'} · {when(n.addedAt)}{n.addedBy ? ' · ' + n.addedBy : ''}</div>
                    </div>
                    <Button variant="ghost" size="icon" className="text-bad hover:text-bad" onClick={() => del(n.phone)} title="Delete"><Trash2 /></Button>
                  </motion.div>
                ))}
              </AnimatePresence>
              {!numbers.length ? <div className="text-sm text-muted-foreground">None yet — only the main mobile orders as this customer.</div> : null}
            </div>
            <form className="mt-4 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); add(); }}>
              <Input className="w-40" inputMode="numeric" placeholder="10-digit mobile" value={phone} onChange={(e) => setPhone(e.target.value)} />
              <Input className="min-w-[200px] flex-1" placeholder="Name / note (optional)" value={label} onChange={(e) => setLabel(e.target.value)} />
              <Button type="submit"><Plus />Add number</Button>
            </form>
            {msg ? <div className="mt-3 rounded-md bg-ok-bg px-3 py-2 text-sm text-ok">{msg}</div> : null}
          </motion.div>
        )}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- AGENTS
// THE SALES AGENTS THE BOT WORKS WITH (founder, 12 Oct): the mobile they
// write from, their name, and their own Dealer Portal login — used to open
// customers (as the sales representative), ask discounts and punch orders.
// Saved on the server at once; no restart. Passwords go in, never come out.
const EMPTY_AGENT = { phone: '', name: '', username: '', password: '', userId: '' };
function Agents({ dashKey }) {
  const [rows, setRows] = useState(null);
  const [logins, setLogins] = useState(null);
  const [counts, setCounts] = useState({ at: null, loading: false });
  const [byCount, setByCount] = useState(false);
  const [form, setForm] = useState(EMPTY_AGENT);
  const [editing, setEditing] = useState(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [warn, setWarn] = useState('');
  const [err, setErr] = useState('');
  const req = async (url, opts = {}) => {
    const r = await fetch(url, { ...opts, credentials: 'same-origin', headers: { ...(dashKey ? { 'x-dashboard-key': dashKey } : {}), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    return j;
  };
  const load = async () => {
    setErr('');
    try { const j = await req('/api/agents'); setRows(j.agents); setLogins(j.portalLogins); setCounts({ at: j.countsAt, loading: j.countsLoading }); } catch (e) { setErr(e.message); setRows([]); }
  };
  useEffect(() => { load(); }, []);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const edit = (a) => {
    setEditing(a.phone); setMsg(''); setWarn(''); setErr('');
    setForm({ phone: String(a.phone).slice(-10), name: a.name || '', username: a.username || '', password: '', userId: a.userId || '' });
  };
  const reset = () => { setEditing(null); setForm(EMPTY_AGENT); };
  const save = async () => {
    setBusy(true); setErr(''); setMsg(''); setWarn('');
    try {
      const j = await req('/api/agents', { method: 'POST', body: JSON.stringify(form) });
      setRows(j.agents); setMsg((editing ? 'Saved — ' : 'Added — ') + form.name + ' is used by the bot from now.'); setWarn(j.warning || ''); reset();
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const del = async (a) => {
    if (!confirm('Remove ' + (a.name || fmtPhone(a.phone)) + '? The bot will stop treating this number as a sales agent and stop using their portal login.')) return;
    setErr(''); setMsg(''); setWarn('');
    try { const j = await req('/api/agents/' + encodeURIComponent(a.phone), { method: 'DELETE' }); setRows(j.agents); setMsg((a.name || a.phone) + ' removed.'); if (editing === a.phone) reset(); } catch (e) { setErr(e.message); }
  };
  const shown = (rows || [])
    .filter((a) => !q || [a.name, a.phone, a.username].join(' ').toLowerCase().includes(q.toLowerCase()))
    .sort((x, y) => (byCount ? (y.customers || 0) - (x.customers || 0) : 0));

  return (
    <div className="space-y-4">
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <Card className="overflow-hidden">
        <div className="border-b p-4">
          <div className="font-semibold">Sales agents the bot works with</div>
          <div className="mt-1 text-sm text-muted-foreground">Their own portal login is used to punch their orders and to name them on new customers. No login: orders go on the shared sales account.</div>
          <div className="relative mt-3">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input className="pl-9" placeholder="Search name, mobile or login…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {counts.at
                ? <>Customers from the portal's agent mapping · updated {when(counts.at)}{counts.loading ? ' · refreshing…' : ''}</>
                : counts.loading ? 'Counting customers from the portal… (about a minute — reopen the tab)' : 'Customer counts not read yet.'}
            </span>
            <Button variant="ghost" size="sm" onClick={() => setByCount((v) => !v)}>{byCount ? 'Sort by name' : 'Sort by customers'}</Button>
          </div>
        </div>
        {err ? <div className="border-b bg-bad-bg px-4 py-2.5 text-sm text-bad">{err}</div> : null}
        {rows === null ? (
          <div className="space-y-2 p-4"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /></div>
        ) : shown.length ? (
          <div className="max-h-[620px] overflow-auto scroll-thin">
            <AnimatePresence initial={false}>
              {shown.map((a) => (
                <motion.div key={a.phone} layout initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, x: 12 }} className={cn('flex items-center justify-between gap-3 border-b px-4 py-3', editing === a.phone && 'bg-muted')}>
                  <div className="min-w-0">
                    <div className="truncate font-medium">{a.name || <span className="text-muted-foreground">No name</span>}</div>
                    <div className="text-xs text-muted-foreground">
                      {fmtPhone(a.phone)}{a.username ? ' · login ' + a.username : ''}{a.userId ? ' · user ' + a.userId : ''}{a.changedAt ? ' · changed ' + when(a.changedAt) : ''}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {a.customers != null ? <Badge variant="info" title="Customers mapped to this agent on the portal">{a.customers.toLocaleString('en-IN')} customers</Badge> : null}
                    {a.username ? <Badge variant={a.hasPassword ? 'ok' : 'wait'}>{a.hasPassword ? 'Portal login' : 'No password'}</Badge> : <Badge variant="secondary">No login</Badge>}
                    {!a.salesTeam ? <Badge variant="secondary">Name only</Badge> : null}
                    <Button variant="ghost" size="icon" onClick={() => edit(a)} title="Edit"><Pencil /></Button>
                    <Button variant="ghost" size="icon" className="text-bad hover:text-bad" onClick={() => del(a)} title="Remove"><Trash2 /></Button>
                  </div>
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        ) : (
          <div className="p-10 text-center text-sm text-muted-foreground">{rows.length ? 'No agent matches.' : 'No agents yet.'}</div>
        )}
        <div className="border-t px-4 py-2 text-xs text-muted-foreground">{rows ? rows.length + ' agents' : ''}</div>
      </Card>

      <Card className="p-5">
        <div className="font-semibold">{editing ? 'Edit agent' : 'Add an agent'}</div>
        <div className="mt-1 text-sm text-muted-foreground">{editing ? 'Leave the password blank to keep the one saved.' : 'Mobile and name are enough for a name on accounts; add the portal login so their orders go on their own account.'}</div>
        <form className="mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); save(); }} autoComplete="off">
          <label className="block text-sm">Mobile (WhatsApp)<Input className="mt-1" inputMode="numeric" placeholder="10-digit mobile" value={form.phone} onChange={set('phone')} disabled={Boolean(editing)} /></label>
          <label className="block text-sm">Name<Input className="mt-1" placeholder="e.g. Rajeev Kumar" value={form.name} onChange={set('name')} /></label>
          <label className="block text-sm">Portal username<Input className="mt-1" placeholder="e.g. rajeev_sales" value={form.username} onChange={set('username')} list="portal-logins" autoComplete="off" /></label>
          {logins && logins.length ? <datalist id="portal-logins">{logins.map((u) => <option key={u} value={u} />)}</datalist> : null}
          <label className="block text-sm">Portal password<Input className="mt-1" type="password" placeholder={editing ? 'unchanged' : 'needed with a username'} value={form.password} onChange={set('password')} autoComplete="new-password" /></label>
          <label className="block text-sm">Portal user ID <span className="text-muted-foreground">(optional)</span><Input className="mt-1" inputMode="numeric" placeholder="e.g. 1227" value={form.userId} onChange={set('userId')} /></label>
          <div className="flex gap-2 pt-1">
            <Button type="submit" disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : editing ? <Pencil /> : <Plus />}{editing ? 'Save' : 'Add agent'}</Button>
            {editing ? <Button type="button" variant="ghost" onClick={reset}><X />Cancel</Button> : null}
          </div>
        </form>
        {msg ? <div className="mt-3 rounded-md bg-ok-bg px-3 py-2 text-sm text-ok">{msg}</div> : null}
        {warn ? <div className="mt-2 rounded-md bg-wait-bg px-3 py-2 text-sm text-wait">{warn}</div> : null}
      </Card>
    </div>
    <Unassigned dashKey={dashKey} />
    </div>
  );
}

// ---------------------------------------------------------------- NO AGENT
// CUSTOMERS WITH NO AGENT (founder, 19 Oct): the accounts customers opened
// themselves on WhatsApp. The best agents by location (same PIN, then area,
// then city — the portal's agent mapping), and Save: the bot uses that agent
// at once, and the portal's mapping is written (waiting while the portal does
// not allow the bot to) — core/agentAssign.
function Unassigned({ dashKey }) {
  const [data, setData] = useState(null);
  const [pick, setPick] = useState({});
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const req = async (url, opts = {}) => {
    const r = await fetch(url, { ...opts, credentials: 'same-origin', headers: { ...(dashKey ? { 'x-dashboard-key': dashKey } : {}), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || j.why || 'HTTP ' + r.status);
    return j;
  };
  const load = async () => {
    setErr('');
    try { setData(await req('/api/agents/unassigned')); } catch (e) { setErr(e.message); setData({ rows: [], team: [] }); }
  };
  useEffect(() => { load(); }, []);
  const choiceOf = (r) => pick[r.requestId] || (r.agent && r.agent.phone) || (r.suggestions[0] && r.suggestions[0].phone) || '';
  const save = async (r) => {
    const agentPhone = choiceOf(r);
    if (!agentPhone || !r.accountId) return;
    setBusy(r.requestId); setErr(''); setMsg('');
    try {
      const j = await req('/api/agents/assign', { method: 'POST', body: JSON.stringify({ accountId: r.accountId, customer: r.customer, agentPhone }) });
      setMsg(r.customer + ' → ' + j.agent.name + (j.portal === 'set' || j.portal === 'had' ? ' — set in the bot and on the Dealer Portal.' : ' — set in the bot. The Dealer Portal is updated by itself once it allows the bot to.'));
      await load();
    } catch (e) { setErr(e.message); }
    setBusy(null);
  };
  const rows = data ? data.rows : null;
  return (
    <Card className="overflow-hidden">
      <div className="border-b p-4">
        <div className="font-semibold">Customers with no agent</div>
        <div className="mt-1 text-sm text-muted-foreground">Accounts customers opened themselves on WhatsApp. The suggestion is the agent with the most customers in the same PIN (then area, then city) on the portal's agent mapping.</div>
      </div>
      {err ? <div className="border-b bg-bad-bg px-4 py-2.5 text-sm text-bad">{err}</div> : null}
      {msg ? <div className="border-b bg-ok-bg px-4 py-2.5 text-sm text-ok">{msg}</div> : null}
      {rows === null ? (
        <div className="space-y-2 p-4"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /></div>
      ) : rows.length ? (
        <div className="overflow-auto scroll-thin">
          <table className="w-full text-sm">
            <thead className="bg-muted text-left text-xs text-muted-foreground">
              <tr><th className="px-4 py-2">Customer</th><th className="px-4 py-2">Opened</th><th className="px-4 py-2">Location</th><th className="px-4 py-2">Suggested agent</th><th className="px-4 py-2">Set agent</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.requestId} className="border-b align-top">
                  <td className="px-4 py-3">
                    <div className="font-medium">{r.customer}</div>
                    <div className="text-xs text-muted-foreground">{r.phone ? fmtPhone(r.phone) : ''}{r.accountId ? ' · account ' + r.accountId : ' · not found on the portal'}</div>
                  </td>
                  <td className="px-4 py-3 text-xs text-muted-foreground">{r.openedAt ? when(r.openedAt) : ''}</td>
                  <td className="max-w-[260px] px-4 py-3 text-xs">
                    <div className="line-clamp-2">{r.address || '—'}</div>
                    {r.pin ? <Badge variant="secondary" className="mt-1">PIN {r.pin}</Badge> : null}
                  </td>
                  <td className="px-4 py-3 text-xs">
                    {r.suggestions.length ? r.suggestions.map((s, i) => (
                      <div key={s.phone} className={cn(i === 0 && 'font-semibold')}>{i === 0 ? '⭐ ' : ''}{s.name} — {s.count} customer{s.count === 1 ? '' : 's'} in {s.by}</div>
                    )) : <span className="text-muted-foreground">No agent has customers nearby</span>}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <Select value={choiceOf(r)} onChange={(e) => setPick((p) => ({ ...p, [r.requestId]: e.target.value }))} disabled={!r.accountId}>
                        <option value="">Choose agent…</option>
                        {(data.team || []).map((a) => <option key={a.phone} value={a.phone}>{a.name}</option>)}
                      </Select>
                      <Button size="sm" onClick={() => save(r)} disabled={!r.accountId || !choiceOf(r) || busy === r.requestId}>{busy === r.requestId ? <Loader2 className="animate-spin" /> : null}Save</Button>
                    </div>
                    {r.agent ? (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        <Badge variant="ok">Agent in bot: {r.agent.name}</Badge>
                        <Badge variant={r.portal === 'updated' ? 'ok' : 'wait'}>{r.portal === 'updated' ? 'Portal updated' : 'Portal: waiting for permission'}</Badge>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="p-10 text-center text-sm text-muted-foreground">Every customer who opened an account themselves has an agent.</div>
      )}
      <div className="border-t px-4 py-2 text-xs text-muted-foreground">{rows ? rows.length + ' customers' : ''}</div>
    </Card>
  );
}

// ---------------------------------------------------------------- LEADERBOARD
// HOW EACH AGENT USES THE BOT (founder, 12 Oct): ranked by what they got done
// on the bot; the features they use, the ones they have never tried, and the
// ones they started and could not finish — with why.
function AgentBoard({ dashKey }) {
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(null);
  const [q, setQ] = useState('');
  const [onlyActive, setOnlyActive] = useState(true);
  const [err, setErr] = useState('');
  const load = async (d) => {
    setErr(''); setData(null);
    try {
      const r = await fetch('/api/agents/leaderboard?days=' + d, { credentials: 'same-origin', headers: dashKey ? { 'x-dashboard-key': dashKey } : {} });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
      setData(j);
    } catch (e) { setErr(e.message); }
  };
  useEffect(() => { load(days); }, [days]);
  const rows = (data ? data.agents : [])
    .filter((a) => !onlyActive || a.used.length || a.messages)
    .filter((a) => !q || [a.name, a.phone].join(' ').toLowerCase().includes(q.toLowerCase()));
  const medal = (r) => (r === 1 ? '🥇' : r === 2 ? '🥈' : r === 3 ? '🥉' : '#' + r);
  const total = data ? data.features.length : 0;

  return (
    <Card className="overflow-hidden">
      <div className="border-b p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="font-semibold">Agent leaderboard</div>
            <div className="mt-1 text-sm text-muted-foreground">Ranked by what each agent got done on the bot. Green: features they use · grey: never tried · red: started but could not finish.</div>
          </div>
          <div className="flex items-center gap-2">
            <Select value={days} onChange={(e) => setDays(Number(e.target.value))}>
              <option value={7}>Last 7 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
            </Select>
            <Button variant="ghost" size="icon" onClick={() => load(days)} title="Refresh"><RefreshCw /></Button>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input className="pl-9" placeholder="Search agent…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 text-sm text-muted-foreground"><input type="checkbox" checked={onlyActive} onChange={(e) => setOnlyActive(e.target.checked)} />Hide agents with no activity</label>
        </div>
      </div>
      {err ? <div className="border-b bg-bad-bg px-4 py-2.5 text-sm text-bad">{err}</div> : null}
      {!data && !err ? (
        <div className="space-y-2 p-4"><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /></div>
      ) : data && !rows.length ? (
        <div className="p-10 text-center text-sm text-muted-foreground">No agent activity in this period.</div>
      ) : (
        <div>
          {rows.map((a) => {
            const isOpen = open === a.phone;
            return (
              <div key={a.phone} className="border-b">
                <button onClick={() => setOpen(isOpen ? null : a.phone)} className={cn('flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50 cursor-pointer', isOpen && 'bg-muted/50')}>
                  <div className="w-10 shrink-0 text-center text-lg tabular-nums">{medal(a.rank)}</div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{a.name || fmtPhone(a.phone)}</div>
                    <div className="text-xs text-muted-foreground">
                      {a.used.length}/{total} features used · {a.messages} messages{a.lastActive ? ' · last active ' + when(a.lastActive) : ''}
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {a.features.map((f) => (
                        <span key={f.key} title={f.used ? `${f.label}: ${f.done} done, ${f.notDone} not finished, ${f.open} open` : f.label + ': never used'}
                          className={cn('rounded px-1.5 py-0.5 text-[11px]', !f.used ? 'bg-muted text-muted-foreground' : f.notDone > f.done ? 'bg-bad-bg text-bad' : 'bg-ok-bg text-ok')}>
                          {f.label}{f.used ? ' ' + f.done + '/' + f.used : ''}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-xl font-semibold tabular-nums">{a.score}</div>
                    <div className="text-[11px] text-muted-foreground">score</div>
                  </div>
                  <ChevronRight className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform', isOpen && 'rotate-90')} />
                </button>
                <AnimatePresence initial={false}>
                  {isOpen ? (
                    <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                      <div className="grid gap-4 px-4 pb-4 pl-[4.25rem] md:grid-cols-3">
                        <div>
                          <div className="text-xs font-medium text-ok">Uses</div>
                          {a.used.length ? a.features.filter((f) => f.used).map((f) => (
                            <div key={f.key} className="mt-1 text-sm">{f.label} — <span className="tabular-nums">{f.done} done</span>{f.open ? ', ' + f.open + ' open' : ''}{f.last ? <span className="text-xs text-muted-foreground"> · {when(f.last)}</span> : null}</div>
                          )) : <div className="mt-1 text-sm text-muted-foreground">Nothing yet.</div>}
                        </div>
                        <div>
                          <div className="text-xs font-medium text-muted-foreground">Never tried</div>
                          {a.notUsed.length ? <div className="mt-1 flex flex-wrap gap-1">{a.notUsed.map((l) => <Badge key={l} variant="secondary">{l}</Badge>)}</div> : <div className="mt-1 text-sm text-muted-foreground">Uses every feature.</div>}
                        </div>
                        <div>
                          <div className="text-xs font-medium text-bad">Tried, could not finish</div>
                          {a.stuck.length ? a.stuck.map((s) => (
                            <div key={s.label} className="mt-1 text-sm">
                              <span className="font-medium">{s.label}</span> ×{s.n}
                              <div className="text-xs text-muted-foreground">{s.why.map((w) => w.why + (w.n > 1 ? ' (' + w.n + ')' : '')).join(' · ')}</div>
                            </div>
                          )) : <div className="mt-1 text-sm text-muted-foreground">Nothing stuck.</div>}
                        </div>
                      </div>
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>
            );
          })}
        </div>
      )}
      {data ? <div className="px-4 py-2 text-xs text-muted-foreground">Score: each order punched or account opened 3, discount approved 2, anything else done 1, plus 1 per feature used. Built {when(data.at)}.</div> : null}
    </Card>
  );
}

export { Dash };

// WHO PLACES THE ORDERS (founder, 26 Oct: "a stats tab of how much order placed
// by customer and how much it done by agent"). Placed orders only, from the
// same list as the Orders tab: "customer" when the customer ordered on the
// bot, else the agent (or admin) who placed it.
function OrderStats({ orders }) {
  const [days, setDays] = useState(30);
  const since = days ? Date.now() - days * 86400000 : 0;
  const rows = orders.filter((o) => o.status === 'placed' && (!since || Date.parse(o.at) >= since));
  const byCustomer = (o) => o.placedBy === 'customer';
  const who = (o) => String(o.placedBy || '').replace(/\s*\(agent\)\s*$/, '');
  const sum = (list) => ({ n: list.length, amount: list.reduce((t, o) => t + (Number(o.amount) || 0), 0) });
  const cust = sum(rows.filter(byCustomer));
  const agent = sum(rows.filter((o) => !byCustomer(o)));
  const all = cust.n + agent.n;
  const pct = (n) => (all ? Math.round((n / all) * 100) : 0);
  const agents = Object.values(
    rows.filter((o) => !byCustomer(o)).reduce((m, o) => {
      const k = who(o) || 'unknown';
      m[k] = m[k] || { name: k, n: 0, amount: 0 };
      m[k].n += 1;
      m[k].amount += Number(o.amount) || 0;
      return m;
    }, {}),
  ).sort((a, b) => b.n - a.n || b.amount - a.amount);
  // Per customer (founder, 26 Oct): how many orders each customer got, and
  // how many of them they placed themselves vs an agent placed for them.
  const [custQ, setCustQ] = useState('');
  const customers = Object.values(
    rows.reduce((m, o) => {
      const k = o.customer || 'unknown';
      m[k] = m[k] || { name: k, n: 0, self: 0, byAgent: 0, amount: 0 };
      m[k].n += 1;
      m[k][byCustomer(o) ? 'self' : 'byAgent'] += 1;
      m[k].amount += Number(o.amount) || 0;
      return m;
    }, {}),
  )
    .filter((c) => !custQ || c.name.toLowerCase().includes(custQ.toLowerCase()))
    .sort((a, b) => b.n - a.n || b.amount - a.amount);
  const daily = Object.entries(
    rows.reduce((m, o) => {
      const d = o.at ? ymd(new Date(o.at)) : 'unknown';
      m[d] = m[d] || { c: 0, a: 0 };
      m[d][byCustomer(o) ? 'c' : 'a'] += 1;
      return m;
    }, {}),
  ).sort((a, b) => b[0].localeCompare(a[0]));

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b p-4">
        <div>
          <div className="font-semibold">Orders: customer vs agent</div>
          <div className="mt-1 text-sm text-muted-foreground">Placed orders only — who placed each one on the bot.</div>
        </div>
        <Select value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={1}>Last 24 hours</option>
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
          <option value={0}>All time</option>
        </Select>
      </div>
      {!all ? (
        <div className="p-10 text-center text-sm text-muted-foreground">No placed orders in this period.</div>
      ) : (
        <div className="space-y-5 p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {[['By customers', cust, 'bg-ok'], ['By agents', agent, 'bg-primary']].map(([title, v, dot]) => (
              <div key={title} className="rounded-lg border p-4">
                <div className="flex items-center gap-2 text-sm text-muted-foreground"><span className={cn('h-2.5 w-2.5 rounded-full', dot)} />{title}</div>
                <div className="mt-1 text-3xl font-semibold tabular-nums">{v.n}<span className="ml-2 text-base font-normal text-muted-foreground">{pct(v.n)}%</span></div>
                <div className="text-sm text-muted-foreground tabular-nums">{rs(Math.round(v.amount))}</div>
              </div>
            ))}
          </div>
          <div className="flex h-3 overflow-hidden rounded-full bg-muted" title={`Customers ${pct(cust.n)}% · Agents ${pct(agent.n)}%`}>
            <div className="bg-ok" style={{ width: pct(cust.n) + '%' }} />
            <div className="bg-primary" style={{ width: pct(agent.n) + '%' }} />
          </div>
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-medium">Orders by customer <span className="font-normal text-muted-foreground">({customers.length})</span></div>
              <div className="relative w-full max-w-[260px]">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input className="pl-9" placeholder="Search customer…" value={custQ} onChange={(e) => setCustQ(e.target.value)} />
              </div>
            </div>
            <div className="max-h-[420px] overflow-auto scroll-thin">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-card"><tr className="border-b text-left text-muted-foreground"><th className="py-1.5 font-normal">Customer</th><th className="py-1.5 text-right font-normal">Orders</th><th className="py-1.5 text-right font-normal">By customer</th><th className="py-1.5 text-right font-normal">By agent</th><th className="py-1.5 text-right font-normal">Value</th></tr></thead>
                <tbody>
                  {customers.length ? customers.map((c) => (
                    <tr key={c.name} className="border-b last:border-0"><td className="py-1.5">{c.name}</td><td className="py-1.5 text-right tabular-nums">{c.n}</td><td className="py-1.5 text-right tabular-nums">{c.self}</td><td className="py-1.5 text-right tabular-nums">{c.byAgent}</td><td className="py-1.5 text-right tabular-nums">{rs(Math.round(c.amount))}</td></tr>
                  )) : <tr><td colSpan={5} className="py-3 text-muted-foreground">No customer found.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <div>
              <div className="mb-2 text-sm font-medium">Orders by agent</div>
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-muted-foreground"><th className="py-1.5 font-normal">Agent</th><th className="py-1.5 text-right font-normal">Orders</th><th className="py-1.5 text-right font-normal">Value</th></tr></thead>
                <tbody>
                  {agents.length ? agents.map((a) => (
                    <tr key={a.name} className="border-b last:border-0"><td className="py-1.5">{a.name}</td><td className="py-1.5 text-right tabular-nums">{a.n}</td><td className="py-1.5 text-right tabular-nums">{rs(Math.round(a.amount))}</td></tr>
                  )) : <tr><td colSpan={3} className="py-3 text-muted-foreground">No agent orders in this period.</td></tr>}
                </tbody>
              </table>
            </div>
            <div>
              <div className="mb-2 text-sm font-medium">By day</div>
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-muted-foreground"><th className="py-1.5 font-normal">Date</th><th className="py-1.5 text-right font-normal">Customers</th><th className="py-1.5 text-right font-normal">Agents</th></tr></thead>
                <tbody>
                  {daily.slice(0, 31).map(([d, v]) => (
                    <tr key={d} className="border-b last:border-0"><td className="py-1.5 tabular-nums">{d}</td><td className="py-1.5 text-right tabular-nums">{v.c}</td><td className="py-1.5 text-right tabular-nums">{v.a}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}
