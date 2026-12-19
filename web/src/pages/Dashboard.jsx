import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, LayoutGroup, MotionConfig, motion, animate, useMotionValue, useTransform } from 'framer-motion';
import {
  Search, Download, ChevronRight, Eye, EyeOff, RefreshCw, AlertTriangle, KeyRound, Phone, Trash2, Plus, Loader2, X, Users, Pencil, Trophy, BarChart3, ArrowLeft, ArrowUpRight, Rows3, PieChart, FileText, MapPin, UserCog, Percent, Package, TrendingUp, Star, Brain,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Select } from '@/components/ui/input';

import { Skeleton } from '@/components/ui/table';
import { cn, when, rs, ymd, store, fmtPhone } from '@/lib/utils';
import { setSuperAdmin, DATE_BY, PRESETS, TABS, blankRange, bounds, byDay, rangeLabel, rowsOf, summaryOf, statusVariant, Dash } from '@/lib/dashboard.jsx';
import { downloadOne, downloadAll } from '@/lib/excel';
import Overview from '@/pages/Overview.jsx';
import RecordStats from '@/pages/RecordStats.jsx';
import Report, { openReport } from '@/pages/Report.jsx';
import Approvals from '@/pages/Approvals.jsx';
import CustomerGroups from '@/pages/CustomerGroups.jsx';
import PriorityCustomers from '@/pages/PriorityCustomers.jsx';
import CustomerMemory from '@/pages/CustomerMemory.jsx';
import StockLists from '@/pages/StockLists.jsx';
import PartsStock from '@/pages/PartsStock.jsx';
import AgentChange from '@/pages/AgentChange.jsx';
import Beats from '@/pages/Beats.jsx';
import BulkDiscount from '@/pages/BulkDiscount.jsx';
import AgentCustomers from '@/pages/AgentCustomers.jsx';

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

// THE DASHBOARD'S SIGN-IN, the same as the console's (founder, 12 Nov: "make grediant on login"): a deep red-to-black
// field across the page, the form on a white card.
const LOGIN_BG = {
  background:
    'radial-gradient(900px 520px at 12% 8%, rgba(180,35,47,.55), transparent 60%), radial-gradient(700px 480px at 92% 96%, rgba(143,29,40,.45), transparent 62%), linear-gradient(135deg, #141414 0%, #1e1213 48%, #3a1418 100%)',
};
function KeyLogin({ onSubmit, error }) {
  const [k, setK] = useState('');
  const [show, setShow] = useState(false);
  return (
    <div className="fixed inset-0 z-40 grid place-items-center overflow-auto px-4 py-6" style={LOGIN_BG}>
      <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22, ease: 'easeOut' }} className="w-full max-w-[400px]">
        <div className="mb-5 flex items-center gap-2.5 text-[13px] font-semibold tracking-[0.04em] text-white">
          <span className="h-[18px] w-[3px] rounded-full bg-[#e0636d]" aria-hidden />CARTRENDS <span className="font-normal text-white/60">AutoFlow</span>
        </div>
        <div className="rounded-[10px] bg-white p-7 text-[#171717] shadow-[0_24px_60px_rgba(0,0,0,0.35)]">
          <div className="text-xl font-semibold tracking-tight">Sign in</div>
          <p className="mt-1.5 text-sm text-[#6f6f6d]">Enter your admin or super admin password.</p>
          <form
            className="mt-5"
            onSubmit={(e) => {
              e.preventDefault();
              if (k.trim()) onSubmit(k.trim());
            }}
          >
            <label htmlFor="dash-key" className="mb-1.5 block text-xs font-medium text-[#343434]">Password</label>
            <div className="relative">
              <input
                id="dash-key"
                type={show ? 'text' : 'password'}
                autoFocus
                autoComplete="current-password"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="••••••••"
                value={k}
                onChange={(e) => setK(e.target.value)}
                className="h-[42px] w-full rounded-md border border-[#dfdfdd] bg-white pl-3 pr-11 text-sm text-[#171717] outline-none transition-[border-color,box-shadow] duration-150 focus:border-[#b4232f] focus:shadow-[0_0_0_3px_rgba(180,35,47,0.16)]"
              />
              <button
                type="button"
                onClick={() => setShow((s) => !s)}
                aria-label={show ? 'Hide password' : 'Show password'}
                title={show ? 'Hide password' : 'Show password'}
                className="absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 cursor-pointer place-items-center rounded text-[#6f6f6d] hover:bg-[#f3f3f2] hover:text-[#171717]"
              >
                {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            <button type="submit" className="mt-3.5 h-[42px] w-full cursor-pointer rounded-md bg-gradient-to-br from-[#b4232f] to-[#8f1d28] text-sm font-semibold text-white transition-[filter] duration-150 hover:brightness-110">
              Open dashboard
            </button>
            {error ? <div className="mt-3 border-l-2 border-[#b4232f] bg-[#f8edee] px-2.5 py-2 text-[13px] text-[#8f1d28]">{error}</div> : null}
          </form>
        </div>
        <div className="mt-4 text-center text-xs text-white/50">WhatsApp sales bot · Cartrends</div>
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
// THE DASHBOARD (redesign, 13 Nov), two pages on one set of data:
//  - mode 'home' (/dashboard): the AutoFlow pulse, one screen;
//  - mode 'records' (/dashboard/records/<type>): every record type as a tile; one opens into a workspace (rows and stats),
//    the others shrinking into a strip beside it. The address holds the open one, so Back and a shared link work.
export default function Dashboard({ mode = 'records', path = location.pathname, navigate }) {
  const { key, data, state, error, busy, load, signIn } = useDashboard();
  const health = useHealth(key, state === 'ready');
  const seg = (path.match(/^\/dashboard\/records\/([^/?#]+)/) || [])[1];
  const tab = mode === 'records' && seg && (TABS[seg] || ['ratio', 'poc', 'agents', 'board', 'report', 'approvals', 'groups', 'priority', 'memory', 'stock', 'trend', 'replenish', 'beats', 'mapping', 'bulkdiscount'].includes(seg)) ? seg : null;
  const nav = navigate || ((to) => { history.pushState(null, '', to); dispatchEvent(new PopStateEvent('popstate')); });
  const [filter, setFilter] = useState('all');
  const [view, setView] = useState(() => store.get('dashView', 'records'));
  useEffect(() => store.set('dashView', view), [view]);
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
  useEffect(() => setFilter('all'), [tab]);
  // Esc closes the open record type (not while typing in a field).
  useEffect(() => {
    if (!tab) return undefined;
    const onKey = (e) => { if (e.key === 'Escape' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '')) nav('/dashboard/records'); };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [tab]);
  // The page jumps to the top before the tile grows (a smooth scroll during the grow would move what it measures).
  const go = (k, replace) => { if (window.scrollY > 120) window.scrollTo({ top: 0 }); nav('/dashboard/records/' + k, replace); };
  const back = () => nav('/dashboard/records');
  useEffect(() => setShown(PAGE), [tab, filter, search]);

  const r = (TABS[tab] && ranges[tab]) || blankRange('customers');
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

  const down = Object.entries(data.sources || {}).filter(([, v]) => v !== 'ok');
  // THE AUTOFLOW PULSE: the one-screen homepage. Every number opens its records.
  if (mode === 'home') return <Overview data={data} health={health} onPick={(k) => go(k)} at={data.at} busy={busy} onRefresh={() => load()} down={down} />;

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
  const tiles = [
    ...Object.entries(TABS).map(([k, v]) => ({ k, label: v.label, count: rowsOf(data, ranges, k).length, metric: metricOf(s, k), range: rangeLabel(ranges[k]) })),
    // Approval categories: Super Admin only (founder, 17 Nov).
    ...TOOLS.filter(([k]) => !['approvals', 'beats', 'mapping', 'bulkdiscount'].includes(k) || data.superAdmin).map(([k, Icon, label, about]) => ({ k, label, Icon, metric: [about] })),
  ];
  const TOOL = TOOLS.find(([k]) => k === tab);

  return (
    <MotionConfig reducedMotion="user">
    <LayoutGroup id="records">
      <div className="mx-auto max-w-[1440px] px-4 pb-16 pt-5 sm:px-8">
        <AnimatePresence mode="popLayout" initial={false}>
          {!tab ? (
            // ------------------------------------------------ THE TILES: every record type, one look each.
            <motion.div key="grid" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.28, ease: 'easeOut' } }} transition={{ duration: 0.35, delay: 0.15 }}>
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.02em]">Dashboard</h1>
                  <p className="text-[13px] text-muted-foreground">Every record the bot keeps. Open one to search, filter, export and read its stats.</p>
                </div>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="num">Updated {when(data.at)}</span>
                  <Button variant="outline" size="sm" onClick={() => load()} title="Refresh now"><RefreshCw className={cn(busy && 'animate-spin')} />Refresh</Button>
                </div>
              </div>
              {down.length ? (
                <div className="mt-4 flex items-start gap-2 border-l-2 border-wait bg-wait-bg px-3 py-2 text-[13px] text-charcoal">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-wait" />
                  <div>Portal: {down.map(([k, v]) => `${k}: ${v}`).join(' · ')} — showing the bot's own record for these.</div>
                </div>
              ) : null}
              <SuperAdminLine on={data.superAdmin} signIn={signIn} />
              <div className="eyebrow mb-2 mt-5">Records</div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" role="list">
                <RatioTile orders={data.orders || []} onOpen={() => go('ratio')} />
                {tiles.filter((x) => !x.Icon).map((x) => <Tile key={x.k} {...x} onOpen={() => go(x.k)} />)}
              </div>
              <div className="eyebrow mb-2 mt-6">Tools</div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" role="list">
                {tiles.filter((x) => x.Icon && x.k !== 'ratio').map((x) => <Tile key={x.k} {...x} onOpen={() => go(x.k)} />)}
              </div>
              <p className="mt-4 text-xs text-faint">Each record type keeps its own date range. Refreshes every minute without moving anything you are reading.</p>
            </motion.div>
          ) : (
            // ------------------------------------------------ ONE RECORD TYPE OPEN: the others become a strip.
            // ------------------------------------------------ ONE BOX OPEN: its own page, the full width (founder, 13 Nov: "i dont want side bar i want complete dedicate page of box").
            <motion.div key="open" initial={{ opacity: 1 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.2 } }}>
              <motion.button
                type="button"
                onClick={back}
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.3, delay: 0.35 }}
                className="mb-3 inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
                title="Back to all boxes (Esc)"
              >
                <ArrowLeft className="h-4 w-4" />All records
              </motion.button>
              <div key={tab} className="relative min-w-0">
                {/* THE TILE GROWS INTO THIS PANEL (founder, 13 Nov): the same layoutId as the clicked tile, so Framer Motion
                    carries its size, place and corners over; the records fade in once it has room. Back runs it in reverse. */}
                <motion.div layoutId={'tile-' + tab} data-shape={'tile-' + tab} className="absolute inset-0 border bg-card shadow-[0_8px_30px_rgb(0_0_0/0.06)]" style={{ borderRadius: 12 }} transition={GROW} />
                <motion.div className="relative" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.1 } }} transition={{ duration: 0.35, delay: 0.32 }}>
                  {/* workspace header */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3.5 sm:px-5">
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="h-6 w-[3px] shrink-0 rounded-full bg-primary" aria-hidden />
                      <div className="min-w-0">
                        <h1 className="truncate text-lg font-semibold leading-tight tracking-tight">{T ? T.label : TOOL[2]}</h1>
                        <div className="truncate text-[12.5px] text-muted-foreground">
                          {T ? <><span className="num font-medium text-foreground">{inTab.length.toLocaleString('en-IN')}</span> records · {rangeLabel(r)}{metricOf(s, tab)[0] ? ' · ' + metricOf(s, tab)[0] : ''}</> : TOOL[3]}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {T ? (
                        <div className="inline-flex rounded-md border bg-background p-0.5" role="tablist" aria-label="View">
                          {[['records', 'Records'], ['stats', 'Stats']].map(([v, l]) => (
                            <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)} className={cn('relative rounded-[4px] px-3 py-1 text-xs font-medium transition-colors duration-150 cursor-pointer', view === v ? 'text-background' : 'text-muted-foreground hover:text-foreground')}>
                              {view === v && <motion.span layoutId="view-pill" className="absolute inset-0 rounded-[4px] bg-foreground" transition={SPRING} />}
                              <span className="relative inline-flex items-center gap-1.5">{v === 'stats' ? <BarChart3 className="h-3.5 w-3.5" /> : <Rows3 className="h-3.5 w-3.5" />}{l}</span>
                            </button>
                          ))}
                        </div>
                      ) : null}
                      <Button variant="ghost" size="sm" onClick={back} title="Back to all records (Esc)"><X />Close</Button>
                    </div>
                  </div>

                  {!T ? (
                    <div className="p-3 sm:p-4">
                      {tab === 'ratio' ? <OrderStats orders={data.orders || []} /> : tab === 'poc' ? <Poc dashKey={key} /> : tab === 'agents' ? <Agents dashKey={key} /> : tab === 'groups' ? <CustomerGroups dashKey={key} /> : tab === 'priority' ? <PriorityCustomers dashKey={key} /> : tab === 'memory' ? <CustomerMemory dashKey={key} /> : tab === 'stock' ? <StockLists dashKey={key} /> : tab === 'trend' || tab === 'replenish' ? <PartsStock dashKey={key} /> : tab === 'approvals' ? (data.superAdmin ? <Approvals dashKey={key} /> : <Card className="p-10 text-center text-sm text-muted-foreground">Approval categories are for the Super Admin only — use <b>Super Admin sign-in</b> on the dashboard.</Card>) : tab === 'report' ? <Report key={location.search} data={data} dashKey={key} /> : tab === 'bulkdiscount' ? (data.superAdmin ? <BulkDiscount dashKey={key} /> : <Card className="p-10 text-center text-sm text-muted-foreground">Bulk discount is for the Super Admin only — use <b>Super Admin sign-in</b> on the dashboard.</Card>) : tab === 'mapping' ? (data.superAdmin ? <AgentChange dashKey={key} /> : <Card className="p-10 text-center text-sm text-muted-foreground">Agent mapping requests are for the Super Admin only — use <b>Super Admin sign-in</b> on the dashboard.</Card>) : tab === 'beats' ? (data.superAdmin ? <Beats dashKey={key} /> : <Card className="p-10 text-center text-sm text-muted-foreground">Beat routes are for the Super Admin only — use <b>Super Admin sign-in</b> on the dashboard.</Card>) : <AgentBoard dashKey={key} />}
                    </div>
                  ) : (
                    <>
                      {/* summary: each status with its count — a click filters the rows */}
                      <div className="flex flex-wrap items-center gap-1.5 border-b px-4 py-2.5 sm:px-5">
                        {['all', ...T.statuses].map((st) => {
                          const n = st === 'all' ? inTab.length : inTab.filter((x) => x.status === st).length;
                          if (st !== 'all' && !n && filter !== st) return null;
                          return (
                            <button
                              key={st}
                              onClick={() => setFilter(st)}
                              className={cn('relative inline-flex items-center gap-1.5 rounded-[4px] border px-2.5 py-1 text-xs font-medium transition-colors duration-150 cursor-pointer', st === filter ? 'border-foreground text-background' : 'border-border text-charcoal hover:border-input hover:text-foreground')}
                            >
                              {st === filter && <motion.span layoutId={'chip-' + tab} className="absolute inset-0 rounded-[3px] bg-foreground" transition={SPRING} />}
                              {st !== 'all' ? <span className={cn('relative h-1.5 w-1.5 rounded-full', DOT[statusVariant(st)] || 'bg-faint')} /> : null}
                              <span className="relative">{st === 'all' ? 'All' : st}</span>
                              <span className={cn('num relative', st === filter ? 'opacity-75' : 'text-faint')}>{n.toLocaleString('en-IN')}</span>
                            </button>
                          );
                        })}
                      </div>

                      {/* toolbar */}
                      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3 sm:px-5">
                        <div className="relative min-w-[200px] flex-1">
                          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                          <Input className="pl-9 pr-8" placeholder="Search name, phone, GSTIN, order, agent…" value={typed} onChange={(e) => setTyped(e.target.value)} />
                          {typed ? (
                            <button className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground cursor-pointer" onClick={() => setTyped('')} aria-label="Clear search">
                              <X className="h-3.5 w-3.5" />
                            </button>
                          ) : null}
                        </div>
                        <Select
                          value={r.range}
                          aria-label="Dates"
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
                        <div className="ml-auto flex gap-2">
                          <Button variant="outline" size="sm" onClick={() => downloadOne({ which: tab, label: T.label, rows: list, filter, span: span(tab), search }).catch(fail)}>
                            <Download />Excel ({list.length})
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            title="One file, a sheet per record type — each its own dates, with the search applied"
                            onClick={() =>
                              downloadAll({
                                search,
                                sheets: Object.keys(TABS).map((k) => ({ which: k, label: TABS[k].label, rows: rowsOf(data, ranges, k).filter((x) => !search || JSON.stringify(x).toLowerCase().includes(search)) })),
                              }).catch(fail)
                            }
                          >
                            <Download />All
                          </Button>
                        </div>
                      </div>

                      <AnimatePresence mode="wait" initial={false}>
                        {view === 'stats' ? (
                          <motion.div key="stats" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }}>
                            <RecordStats tab={tab} rows={list} range={r} label={T.label} />
                            {tab === 'orders' ? <div className="border-t p-3 sm:p-4"><OrderStats orders={data.orders || []} /></div> : null}
                          </motion.div>
                        ) : (
                          <motion.div key="rows" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }}>
                            {/* day by day */}
                            {r.range !== 'all' ? (
                              <div className="border-b bg-page/60 px-4 py-3 sm:px-5">
                                <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                                  <span className="eyebrow">Day by day</span><span className="num">{rangeLabel(r)}</span>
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
                              <div className="flex flex-wrap gap-2 border-b px-4 py-3 text-sm sm:px-5">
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
                                <table className="w-full min-w-[860px] text-[13px]">
                                  <thead className="bg-card">
                                    <tr className="border-b">
                                      <th className="w-8" />
                                      {T.cols.map((c) => <th key={c} className="h-10 px-2.5 text-left text-[11px] font-semibold uppercase leading-tight tracking-[0.06em] text-muted-foreground">{c}</th>)}
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {list.slice(0, shown).map((x, i) => {
                                      const id = tab + ':' + (x.id || x.at || i);
                                      const isOpen = open.has(id);
                                      const toggle = () => setOpen((o) => { const n = new Set(o); n.has(id) ? n.delete(id) : n.add(id); return n; });
                                      return (
                                        <Fragment key={id}>
                                          <tr
                                            onClick={toggle}
                                            tabIndex={0}
                                            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}
                                            aria-expanded={isOpen}
                                            className={cn('border-b border-border/70 cursor-pointer outline-none transition-colors duration-150 hover:bg-accent/70 focus-visible:bg-accent', isOpen && 'bg-accent/70')}
                                          >
                                            <td className="pl-3 py-2.5 align-top">
                                              <motion.span animate={{ rotate: isOpen ? 90 : 0 }} className="inline-block text-muted-foreground"><ChevronRight className="h-4 w-4" /></motion.span>
                                            </td>
                                            {T.row(x).map((c, j) => <td key={j} className="px-2.5 py-2.5 align-top">{c}</td>)}
                                          </tr>
                                          <AnimatePresence initial={false}>
                                            {isOpen ? (
                                              <tr className="border-b bg-page/70">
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
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </>
                  )}
                </motion.div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </LayoutGroup>
    </MotionConfig>
  );
}

// ---------------------------------------------------------------- explorer bits
const SPRING = { type: 'spring', stiffness: 420, damping: 40, mass: 0.9 };
// A box growing into its page, and back (founder, 13 Nov: "make animation lil slow"): about 0.8 s, no bounce.
const GROW = { type: 'spring', stiffness: 150, damping: 25, mass: 1 };
const DOT = { ok: 'bg-ok', wait: 'bg-wait', bad: 'bg-bad', info: 'bg-charcoal/50' };
const TOOLS = [
  ['ratio', PieChart, 'Customer vs agent', 'Placed orders: who placed each one'],
  ['poc', Phone, 'POC numbers', "Customers' other order numbers"],
  ['agents', Users, 'Sales agents', 'Who the bot treats as staff'],
  ['groups', Users, 'Customer groups', 'Live: groups made, active and quiet; add or remove people'],
  ['priority', Star, 'Priority customers', 'Live enquiry vs fulfilment report with previous days, and your top 100 customers in order'],
  ['memory', Brain, 'Customer memory', 'What the bot remembers about each chat: profile (editable) and past conversations'],
  ['stock', Package, "Today's stock", 'Complete stock file and brand-wise PDFs to download'],
  ['trend', TrendingUp, 'Parts & stock', 'Live part trend with the daily stock plan: enquiries and orders by month, out of stock, what to order — with filters'],
  ['approvals', KeyRound, 'Approval categories', 'Who approves what, and who is told'],
  ['beats', MapPin, 'Beat routes', "Each agent's visit days, and when they go"],
  ['mapping', UserCog, 'Agent mapping requests', "Change a customer's agent — sent to the Super Admin"],
  ['bulkdiscount', Percent, 'Bulk discount', 'One part, a discount for every customer'],
  ['board', Trophy, 'Agent leaderboard', 'Orders and customers per agent'],
  ['report', FileText, 'Agent / customer report', 'Everything one agent or customer did, any dates'],
];
const short = (n) => {
  const v = Math.round(Number(n) || 0);
  if (v >= 10000000) return (v / 10000000).toFixed(1) + ' Cr';
  if (v >= 100000) return (v / 100000).toFixed(1) + ' L';
  return v.toLocaleString('en-IN');
};
// CUSTOMER VS AGENT (founder, 13 Nov: "no stats of customer and agent order ratio circle graph"): placed orders split by who
// placed them — the customer on the bot, or an agent for them. Counted from the dashboard's own orders.
const byCustomer = (o) => o.placedBy === 'customer';
function splitOrders(orders, days) {
  const since = days ? Date.now() - days * 86400000 : 0;
  const rows = orders.filter((o) => o.status === 'placed' && (!since || Date.parse(o.at) >= since));
  const sum = (list) => ({ n: list.length, amount: list.reduce((t, o) => t + (Number(o.amount) || 0), 0) });
  const cust = sum(rows.filter(byCustomer));
  const agent = sum(rows.filter((o) => !byCustomer(o)));
  const all = cust.n + agent.n;
  return { rows, cust, agent, all, pct: (n) => (all ? Math.round((n / all) * 100) : 0) };
}
const CUST_C = 'var(--primary)';
const AGENT_C = 'var(--charcoal)';
// A ring: customers in red, agents in charcoal; the customers' share in the middle.
function Donut({ cust, agent, size = 96, stroke = 12, label = 'by customers' }) {
  const all = cust + agent;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const share = all ? cust / all : 0;
  const gap = all && cust && agent ? 2 : 0;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} className="-rotate-90" role="img" aria-label={`${Math.round(share * 100)}% of placed orders by customers, ${100 - Math.round(share * 100)}% by agents`}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--muted)" strokeWidth={stroke} />
        {all ? (
          <>
            {/* agents: the part of the ring after the customers' part */}
            <motion.circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={AGENT_C} strokeOpacity="0.55" strokeWidth={stroke} strokeDashoffset={-(c * share + gap / 2)}
              initial={{ strokeDasharray: `0 ${c}` }} animate={{ strokeDasharray: `${Math.max(0, c * (1 - share) - gap)} ${c}` }} transition={{ type: 'spring', stiffness: 140, damping: 26 }} />
            <motion.circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={CUST_C} strokeWidth={stroke} strokeDashoffset={-gap / 2}
              initial={{ strokeDasharray: `0 ${c}` }} animate={{ strokeDasharray: `${Math.max(0, c * share - gap)} ${c}` }} transition={{ type: 'spring', stiffness: 140, damping: 26 }} />
          </>
        ) : null}
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center leading-none">
        <div>
          <div className="num font-semibold tracking-tight" style={{ fontSize: size * 0.22 }}>{all ? Math.round(share * 100) + '%' : '—'}</div>
          <div className="mt-0.5 text-muted-foreground" style={{ fontSize: Math.max(9, size * 0.095) }}>{label}</div>
        </div>
      </div>
    </div>
  );
}
function RatioLine({ color, label, v, pct }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground"><span className="h-2 w-2 shrink-0 rounded-[2px]" style={{ background: color, opacity: color === AGENT_C ? 0.55 : 1 }} />{label}</div>
      <div className="num mt-0.5 text-[20px] font-semibold leading-none tracking-tight">{v.n.toLocaleString('en-IN')}<span className="ml-1.5 text-[12px] font-normal text-muted-foreground">{pct}%</span></div>
      <div className="num mt-0.5 truncate text-[11.5px] text-faint">₹{short(v.amount)}</div>
    </div>
  );
}
// The tile on the dashboard: the ring and the two numbers; a click grows it into the full split.
function RatioTile({ orders, onOpen }) {
  const x = useMemo(() => splitOrders(orders, 30), [orders]);
  return (
    <button type="button" role="listitem" onClick={onOpen} className="group relative col-span-2 min-h-[112px] min-w-0 rounded-lg p-4 text-left outline-none cursor-pointer focus-visible:ring-2 focus-visible:ring-ring">
      <motion.span layoutId="tile-ratio" data-shape="tile-ratio" className="absolute inset-0 border bg-card transition-colors duration-200 group-hover:border-input" style={{ borderRadius: 8 }} transition={GROW} />
      <span className="absolute inset-x-0 top-0 h-[2px] origin-left scale-x-0 rounded-t-lg bg-primary transition-transform duration-200 group-hover:scale-x-100" aria-hidden />
      <span className="relative flex h-full items-center gap-4">
        <Donut cust={x.cust.n} agent={x.agent.n} size={84} stroke={11} label="customers" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-start justify-between gap-2">
            <span className="truncate text-[13px] font-medium text-charcoal group-hover:text-foreground">Orders: customer vs agent</span>
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-faint opacity-0 transition-all duration-200 group-hover:text-primary group-hover:opacity-100" />
          </span>
          <span className="text-[11.5px] text-faint">{x.all.toLocaleString('en-IN')} placed · last 30 days</span>
          <span className="mt-2 grid grid-cols-2 gap-3">
            <RatioLine color={CUST_C} label="By customers" v={x.cust} pct={x.pct(x.cust.n)} />
            <RatioLine color={AGENT_C} label="By agents" v={x.agent} pct={x.pct(x.agent.n)} />
          </span>
        </span>
      </span>
    </button>
  );
}

// The one line that says the most about a record type: [what it is, what needs a look].
function metricOf(s, k) {
  if (!s) return [''];
  switch (k) {
    case 'customers': return [`${s.customers.created} created · ${s.customers.waiting} waiting`, s.customers.notDelivered ? `${s.customers.notDelivered} approval not delivered` : null];
    case 'orders': return [`₹${short(s.orders.value)} placed · ${s.orders.waiting} waiting`, s.orders.refused || s.orders.cancelled ? `${s.orders.refused} refused · ${s.orders.cancelled} cancelled on the portal` : null];
    case 'discounts': return [`${s.discounts.approved} approved · ${s.discounts.waiting} waiting`];
    case 'payments': return [`${s.payments.settled} settled · ${s.payments.open} open`];
    case 'cash': return [`₹${short(s.cash.total)} collected · ${s.cash.waiting} waiting`];
    case 'creditNotes': return [`${s.creditNotes.issued} issued · ${s.creditNotes.waiting} waiting`];
    case 'mrp': return [`${s.mrp.fixed} fixed · ${s.mrp.open} open`];
    case 'advance': return [`${s.advance.booked} booked · ${s.advance.waiting} waiting`, s.advance.noVendor ? `${s.advance.noVendor} with no vendor` : null];
    case 'experts': return [`${s.experts.answered} answered · ${s.experts.waiting} waiting`, s.experts.unanswered ? `${s.experts.unanswered} never answered` : null];
    case 'cheques': return [`${s.cheques.punched} punched · ${s.cheques.entered} entered`];
    case 'enquiries': return [`${s.enquiries.responded} answered · ${s.enquiries.converted} converted`, s.enquiries.noResponse ? `${s.enquiries.noResponse} with no response` : null];
    case 'loss': return [`${s.loss.approved} approved · ${s.loss.waiting} waiting`, s.loss.loss ? `₹${short(s.loss.loss)} below cost` : null];
    case 'reports': return [`${s.reports.sent} sent · ${s.reports.waiting} waiting`, s.reports.missed ? `${s.reports.missed} not delivered` : null];
    default: return [''];
  }
}

// A record type as a tile. Its shape (layoutId) is what grows into the open panel.
function Tile({ k, label, count, metric, range, Icon, onOpen }) {
  const [line, alertLine] = metric || [];
  return (
    <button type="button" role="listitem" onClick={onOpen} className={cn('group relative min-w-0 rounded-lg p-4', count == null ? 'min-h-[88px]' : 'min-h-[112px]', 'text-left outline-none cursor-pointer focus-visible:ring-2 focus-visible:ring-ring')}>
      <motion.span layoutId={'tile-' + k} data-shape={'tile-' + k} className="absolute inset-0 border bg-card transition-colors duration-200 group-hover:border-input" style={{ borderRadius: 8 }} transition={GROW} />
      <span className="absolute inset-x-0 top-0 h-[2px] origin-left scale-x-0 rounded-t-lg bg-primary transition-transform duration-200 group-hover:scale-x-100" aria-hidden />
      <span className="relative flex h-full flex-col">
        <span className="flex items-start justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-charcoal group-hover:text-foreground">
            {Icon ? <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : null}
            <span className="truncate">{label}</span>
          </span>
          <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-faint opacity-0 transition-all duration-200 group-hover:translate-x-0.5 group-hover:text-primary group-hover:opacity-100" />
        </span>
        {count != null ? (
          <span className="num mt-2 text-[26px] font-semibold leading-none tracking-[-0.02em]">{count.toLocaleString('en-IN')}</span>
        ) : null}
        <span className={cn('mt-auto pt-2 text-[12px] leading-4 text-muted-foreground', count == null && 'pt-3')}>
          <span className="line-clamp-1">{line}</span>
          {alertLine ? <span className="line-clamp-1 text-bad">{alertLine}</span> : range && range !== 'All time' ? <span className="line-clamp-1 text-faint">{range}</span> : null}
        </span>
      </span>
    </button>
  );
}

// SUPER ADMIN (founder, 30 Oct): the switch, and when on, where its buttons are.
function SuperAdminLine({ on, signIn }) {
  if (on)
    return (
      <div className="mt-4 flex flex-wrap items-center gap-2 border-l-2 border-primary bg-primary-soft px-3 py-2 text-xs text-charcoal">
        <span className="font-semibold text-primary">Super Admin</span>
        <span>Open a row that is <b>waiting for approval</b> (Customers or Discounts) to <b>edit</b> it or <b>send the approval again</b>.</span>
      </div>
    );
  return (
    <div className="mt-2 flex justify-end">
      <button type="button" className="text-xs text-faint underline-offset-2 hover:text-foreground hover:underline cursor-pointer" onClick={() => { const k = window.prompt('Super Admin key'); if (k) signIn(k.trim()); }}>
        Super Admin sign-in
      </button>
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
  const [syncing, setSyncing] = useState(false);
  const [synced, setSynced] = useState(null);
  const req = async (url, opts = {}) => {
    const r = await fetch(url, { ...opts, credentials: 'same-origin', headers: { ...(dashKey ? { 'x-dashboard-key': dashKey } : {}), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    return j;
  };
  // Each agent's mobile as the Dealer Portal has it — only when this is pressed (founder, 17 Nov).
  const syncPortal = async () => {
    if (!confirm("Take every agent's mobile from the Dealer Portal? An agent whose portal number is different moves to it, and the old number stops being a sales agent.")) return;
    setSyncing(true); setErr(''); setMsg(''); setWarn(''); setSynced(null);
    try { const j = await req('/api/agents/sync-portal', { method: 'POST' }); setRows(j.agents); setSynced(j); } catch (e) { setErr(e.message); }
    setSyncing(false);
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
            <div className="flex items-center gap-1">
              <Button variant="outline" size="sm" onClick={syncPortal} disabled={syncing} title="Take each agent's mobile from their Dealer Portal user"><RefreshCw className={cn(syncing && 'animate-spin')} />{syncing ? 'Syncing…' : 'Sync numbers from portal'}</Button>
              <Button variant="ghost" size="sm" onClick={() => setByCount((v) => !v)}>{byCount ? 'Sort by name' : 'Sort by customers'}</Button>
            </div>
          </div>
        </div>
        {err ? <div className="border-b bg-bad-bg px-4 py-2.5 text-sm text-bad">{err}</div> : null}
        {synced ? (
          <div className="space-y-1 border-b px-4 py-2.5 text-sm">
            {synced.changed.length ? (
              <div className="text-ok">
                {synced.changed.length} number{synced.changed.length === 1 ? '' : 's'} updated from the portal:
                {synced.changed.map((c) => <div key={c.to} className="ml-2">• {c.name} ({c.username}): {fmtPhone(c.from)} → <b>{fmtPhone(c.to)}</b>{c.note ? <span className="text-wait"> — {c.note}</span> : null}</div>)}
              </div>
            ) : <div className="text-ok">All {synced.checked} agents with a portal login already have the portal's number.</div>}
            {synced.skipped.length ? (
              <div className="text-wait">
                Not changed:
                {synced.skipped.map((c) => <div key={c.username + c.phone} className="ml-2">• {c.name} ({c.username}){c.portalPhone ? ' — portal ' + fmtPhone(c.portalPhone) : ''}: {c.why}</div>)}
              </div>
            ) : null}
          </div>
        ) : null}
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
                    <Button variant="ghost" size="icon" onClick={() => openReport({ agent: a.phone })} title="Full report"><FileText /></Button>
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
    <AgentCustomers dashKey={dashKey} agents={rows} />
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
                  <span role="button" tabIndex={0} title="Full report" onClick={(e) => { e.stopPropagation(); openReport({ agent: a.phone }); }} className="inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-xs text-muted-foreground hover:text-foreground"><FileText className="h-3.5 w-3.5" />Report</span>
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
          <div className="flex flex-col items-center gap-5 rounded-lg border p-4 sm:flex-row sm:gap-8 sm:p-5">
            <Donut cust={cust.n} agent={agent.n} size={150} stroke={18} label="by customers" />
            <div className="grid w-full flex-1 grid-cols-1 gap-3 sm:grid-cols-2">
              {[['By customers', cust, CUST_C, 'placed by the customer on the bot'], ['By agents', agent, AGENT_C, 'placed by an agent for the customer']].map(([title, v, color, about]) => (
                <div key={title} className="rounded-md bg-page/70 p-4">
                  <div className="flex items-center gap-2 text-sm text-muted-foreground"><span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: color, opacity: color === AGENT_C ? 0.55 : 1 }} />{title}</div>
                  <div className="num mt-1 text-3xl font-semibold">{v.n}<span className="ml-2 text-base font-normal text-muted-foreground">{pct(v.n)}%</span></div>
                  <div className="num text-sm text-muted-foreground">{rs(Math.round(v.amount))}</div>
                  <div className="mt-1 text-xs text-faint">{about}</div>
                </div>
              ))}
            </div>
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
