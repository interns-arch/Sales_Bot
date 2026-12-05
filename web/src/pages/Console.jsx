import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  MessagesSquare, Bot, FlaskConical, Megaphone, ScrollText, Package, Search, ArrowDown, Radio, Pause, ArrowLeft,
  FileText, Image as ImageIcon, Mic, Send, Loader2, Users, X, Sparkles, Hand, UserRound, MessageSquarePlus, BookOpen, ExternalLink, Gauge, RefreshCw, Trash2, Paperclip, Square,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Textarea, Select, Label } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/table';
import { cn, fmtPhone, when } from '@/lib/utils';

// ---------------------------------------------------------------- api
async function api(path, opts = {}) {
  const r = await fetch(path, { credentials: 'same-origin', ...opts });
  if (r.status === 401) {
    location.href = '/login?next=' + encodeURIComponent(location.pathname);
    throw new Error('signed out');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
  return j;
}
const post = (p, body) => api(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

// Runs fn now and every ms while `on`; never two at once.
function usePoll(fn, ms, on = true) {
  const saved = useRef(fn);
  saved.current = fn;
  useEffect(() => {
    if (!on) return undefined;
    let alive = true;
    let busy = false;
    let ran = false;
    // A hidden tab skips the repeats (not the first load), and catches up
    // the moment it is looked at again.
    const tick = async () => {
      if (busy || (ran && document.hidden)) return;
      busy = true;
      ran = true;
      try { await saved.current(); } catch { /* shown by the caller */ } finally { busy = false; }
    };
    const onShow = () => !document.hidden && alive && tick();
    tick();
    const t = setInterval(() => alive && tick(), ms);
    document.addEventListener('visibilitychange', onShow);
    return () => { alive = false; clearInterval(t); document.removeEventListener('visibilitychange', onShow); };
  }, [ms, on]);
}

const SECTIONS = [
  ['chats', 'Chats', MessagesSquare],
  ['bots', 'Bots', Bot],
  ['sim', 'Simulator', FlaskConical],
  ['engage', 'Customers & offers', Megaphone],
  ['orders', 'Orders', Package],
  ['log', 'Activity log', ScrollText],
  ['api', 'API calls', Gauge],
  ['docs', 'API docs', BookOpen],
];

// THE CONSOLE (redesign, 13 Nov): WhatsApp Web's shape — a slim rail of sections on the left, the work filling the
// rest of the screen — in the console's green (theme-console, index.css).
export default function Console() {
  const [section, setSection] = useState(() => (location.hash || '').slice(1) || 'chats');
  useEffect(() => { history.replaceState(null, '', '#' + section); }, [section]);
  const label = (SECTIONS.find(([k]) => k === section) || [])[1];
  return (
    <div className="flex flex-col gap-3 p-3 sm:p-4 lg:flex-row lg:gap-4">
      <aside className="lg:w-[64px] lg:shrink-0">
        <nav aria-label="Console sections" className="flex gap-1 overflow-x-auto scroll-thin lg:sticky lg:top-[4.5rem] lg:flex-col lg:items-center lg:gap-1.5 lg:overflow-visible lg:rounded-lg lg:border lg:bg-card lg:py-2">
          {SECTIONS.map(([k, name, Icon]) => (
            <button
              key={k}
              onClick={() => setSection(k)}
              title={name}
              aria-label={name}
              aria-current={section === k ? 'page' : undefined}
              className={cn(
                'group relative flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-3 py-1.5 text-[13px] font-medium transition-colors duration-150 cursor-pointer',
                'lg:h-11 lg:w-11 lg:justify-center lg:px-0 lg:py-0',
                section === k ? 'text-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              {section === k && <motion.span layoutId="side-pill" className="absolute inset-0 rounded-full bg-primary-soft" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
              <Icon className="relative h-[18px] w-[18px]" />
              <span className="relative lg:hidden">{name}</span>
              {/* the name beside the rail on hover */}
              <span className="pointer-events-none absolute left-full z-20 ml-2 hidden rounded-md bg-foreground px-2 py-1 text-[11.5px] font-medium text-background opacity-0 shadow-sm transition-opacity duration-150 group-hover:opacity-100 lg:block">{name}</span>
            </button>
          ))}
        </nav>
      </aside>
      <section className="min-w-0 flex-1" aria-label={label}>
        <motion.div key={section} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.16 }}>
            {section === 'chats' && <Chats />}
            {section === 'bots' && <Bots />}
            {section === 'sim' && <Simulator />}
            {section === 'engage' && <Engage />}
            {section === 'orders' && <Orders />}
            {section === 'log' && <ActivityLog />}
            {section === 'api' && <ApiCalls />}
            {section === 'docs' && <ApiDocs />}
        </motion.div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- API calls
// HOW MANY API CALLS (founder, 14 Nov: "in dashbaord of console add tab which show how much api call on dealer portal
// and bot api call"): the bot's calls to the Dealer Portal, and the calls made to the bot's own API, by the hour or the
// day, with the busiest endpoints (GET /api/api-stats; core/apiStats).
const fmtN = (n) => (n == null ? '—' : Number(n).toLocaleString('en-IN'));
const fmtMs = (ms) => (ms == null ? '—' : ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' s');
function slotLabel(slot, by) {
  if (by === 'day') return new Date(slot + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  return new Date(slot + ':00:00Z').toLocaleTimeString('en-IN', { hour: 'numeric' });
}
function CallsChart({ series, slots, by }) {
  const [hover, setHover] = useState(null);
  const W = 640;
  const H = 150;
  const pad = { l: 40, r: 6, t: 8, b: 22 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const max = Math.max(4, ...series.map((s) => s.n));
  const step = Math.ceil(max / 4);
  const top = step * 4;
  const bw = iw / Math.max(1, series.length);
  const y = (v) => pad.t + ih - (v / top) * ih;
  const every = Math.ceil(series.length / 8);
  const h = hover != null ? series[hover] : null;
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" className="block select-none" role="img" aria-label="Calls over time" onMouseLeave={() => setHover(null)}>
        {[0, 1, 2, 3, 4].map((g) => (
          <g key={g}>
            <line x1={pad.l} x2={W - pad.r} y1={y(g * step)} y2={y(g * step)} stroke="var(--border)" shapeRendering="crispEdges" />
            <text x={pad.l - 6} y={y(g * step)} dy="0.32em" textAnchor="end" className="fill-[var(--faint)] text-[10px]">{fmtN(g * step)}</text>
          </g>
        ))}
        {series.map((s, i) => {
          const x = pad.l + i * bw + Math.min(1.5, bw * 0.12);
          const w = Math.max(1, bw - Math.min(3, bw * 0.24));
          const bh = Math.max(s.n ? 1.5 : 0, y(0) - y(s.n));
          const eh = s.err ? Math.max(1.5, y(0) - y(s.err)) : 0;
          return (
            <g key={i} onMouseEnter={() => setHover(i)}>
              <rect x={pad.l + i * bw} y={pad.t} width={bw} height={ih} fill="transparent" />
              <rect x={x} y={y(0) - bh} width={w} height={bh} rx="1.5" fill="var(--primary)" fillOpacity={hover == null || hover === i ? 0.9 : 0.45} />
              {eh ? <rect x={x} y={y(0) - eh} width={w} height={eh} fill="var(--bad)" /> : null}
            </g>
          );
        })}
        {slots.map((sl, i) => (i % every === 0 ? <text key={sl} x={pad.l + i * bw + bw / 2} y={H - 6} textAnchor="middle" className="fill-[var(--faint)] text-[10px]">{slotLabel(sl, by)}</text> : null))}
      </svg>
      {h ? (
        <div className="pointer-events-none absolute right-2 top-1 rounded-md border bg-popover px-2.5 py-1.5 text-[11.5px] shadow-sm">
          <div className="font-medium">{by === 'day' ? slotLabel(slots[hover], 'day') : new Date(slots[hover] + ':00:00Z').toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric' })}</div>
          <div>{fmtN(h.n)} calls{h.err ? <span className="text-bad"> · {fmtN(h.err)} failed</span> : null}</div>
        </div>
      ) : null}
    </div>
  );
}
function CallsPanel({ title, about, k }) {
  const rate = k && k.calls ? ((k.errors / k.calls) * 100).toFixed(k.errors / k.calls < 0.1 ? 1 : 0) : null;
  return (
    <div className="grid grid-cols-3 divide-x border-b">
      <div className="col-span-3 border-b px-4 py-2.5 sm:col-span-3">
        <div className="text-[14px] font-semibold">{title}</div>
        <div className="text-[12px] text-muted-foreground">{about}</div>
      </div>
      <div className="px-4 py-3"><div className="text-[11.5px] text-muted-foreground">Calls</div><div className="num mt-1 text-[22px] font-semibold leading-none">{fmtN(k && k.calls)}</div></div>
      <div className="px-4 py-3"><div className="text-[11.5px] text-muted-foreground">Failed</div><div className={cn('num mt-1 text-[22px] font-semibold leading-none', k && k.errors ? 'text-bad' : '')}>{fmtN(k && k.errors)}</div><div className="mt-1 text-[11px] text-faint">{rate != null ? rate + '% of calls' : ''}</div></div>
      <div className="px-4 py-3"><div className="text-[11.5px] text-muted-foreground">Average time</div><div className="num mt-1 text-[22px] font-semibold leading-none">{fmtMs(k && k.avgMs)}</div></div>
    </div>
  );
}
function ApiCalls() {
  const [hours, setHours] = useState(24);
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [which, setWhich] = useState('portal');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    try {
      setData(await api('/api/api-stats?hours=' + hours));
      setErr('');
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }, [hours]);
  usePoll(load, 60000);
  // A new period reads at once, not at the next minute.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    load();
  }, [load]);
  const K = data && data[which];
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold tracking-tight">API calls</h2>
          <p className="text-[12.5px] text-muted-foreground">The bot's calls to the Dealer Portal, and the calls made to the bot's own API. Counted by the hour, kept 30 days.</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-full bg-muted p-0.5" role="radiogroup" aria-label="Period">
            {[[24, '24 hours'], [168, '7 days'], [720, '30 days']].map(([h, l]) => (
              <button key={h} role="radio" aria-checked={hours === h} onClick={() => setHours(h)} className={cn('rounded-full px-3 py-1 text-[12px] font-medium transition-colors cursor-pointer', hours === h ? 'bg-background text-primary shadow-sm' : 'text-muted-foreground hover:text-foreground')}>{l}</button>
            ))}
          </div>
          <Button variant="ghost" size="icon" className="rounded-full" onClick={load} title="Refresh now"><RefreshCw className={cn(busy && 'animate-spin')} /></Button>
        </div>
      </div>
      {err ? <div className="border-b bg-bad-bg px-4 py-2 text-[12.5px] text-bad">{err}</div> : null}
      {!data ? (
        <div className="space-y-3 p-4"><Skeleton className="h-20 w-full" /><Skeleton className="h-36 w-full" /></div>
      ) : (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-2 lg:divide-x">
            {[['portal', 'Dealer Portal', 'Stock, prices, customers, orders — every call the bot makes'], ['bot', "Bot's API", 'The console, the dashboard, other apps and the WhatsApp webhook calling the bot']].map(([k, title, about]) => (
              <div key={k} className="min-w-0">
                <CallsPanel title={title} about={about} k={data[k]} />
                <div className="px-3 pb-2 pt-3">
                  <CallsChart series={data[k].series} slots={data.slots} by={data.by} />
                </div>
              </div>
            ))}
          </div>
          <div className="border-t">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-2 pt-3">
              <h3 className="text-[14px] font-semibold">Busiest endpoints</h3>
              <div className="flex gap-1.5">
                {[['portal', 'Dealer Portal'], ['bot', "Bot's API"]].map(([k, l]) => (
                  <button key={k} onClick={() => setWhich(k)} aria-pressed={which === k} className={cn('rounded-full px-3 py-1 text-[12.5px] font-medium cursor-pointer transition-colors', which === k ? 'bg-primary-soft text-primary' : 'bg-muted text-muted-foreground hover:text-foreground')}>{l}</button>
                ))}
              </div>
            </div>
            <div className="overflow-x-auto scroll-thin">
              <table className="w-full min-w-[560px] text-[13px]">
                <thead>
                  <tr className="border-y text-left text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
                    <th className="px-4 py-2 font-semibold">Endpoint</th>
                    <th className="px-3 py-2 text-right font-semibold">Calls</th>
                    <th className="px-3 py-2 text-right font-semibold">Share</th>
                    <th className="px-3 py-2 text-right font-semibold">Failed</th>
                    <th className="px-4 py-2 text-right font-semibold">Avg time</th>
                  </tr>
                </thead>
                <tbody>
                  {K && K.endpoints.length ? (
                    K.endpoints.map((e) => (
                      <tr key={e.method + e.path} className="border-b border-border/60 hover:bg-accent">
                        <td className="px-4 py-2"><span className="mr-2 inline-block w-12 rounded bg-muted px-1.5 py-0.5 text-center font-mono text-[10.5px] font-semibold text-muted-foreground">{e.method}</span><span className="font-mono text-[12px]">{e.path}</span></td>
                        <td className="num px-3 py-2 text-right font-semibold">{fmtN(e.calls)}</td>
                        <td className="num px-3 py-2 text-right text-muted-foreground">{K.calls ? Math.round((e.calls / K.calls) * 100) : 0}%</td>
                        <td className={cn('num px-3 py-2 text-right', e.errors ? 'text-bad' : 'text-faint')}>{fmtN(e.errors)}</td>
                        <td className="num px-4 py-2 text-right text-muted-foreground">{fmtMs(e.avgMs)}</td>
                      </tr>
                    ))
                  ) : (
                    <tr><td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">No calls in this period yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <p className="px-4 py-2.5 text-[11.5px] text-faint">Failed = the call did not go through, or was answered with an error (4xx/5xx). Refreshes every minute.{data.backfilled ? '' : ' Dealer Portal history before today is being filled in from the bot\'s own records.'}</p>
          </div>
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- API docs
// THE BOT'S API, INSIDE THE CONSOLE (founder, 14 Nov: "add docs in console tab on dashboard"): the Swagger page the
// server serves at /api-docs (src/console/openapi.js), in the console's own frame; the same sign-in opens it.
function ApiDocs() {
  const [loaded, setLoaded] = useState(false);
  return (
    <Card className="flex h-[calc(100dvh-5.5rem)] min-h-[520px] flex-col overflow-hidden lg:h-[calc(100dvh-6rem)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold tracking-tight">API docs</h2>
          <p className="text-[12.5px] text-muted-foreground">Every endpoint of the bot — what it takes, who may call it, what it answers. Many send real WhatsApp messages: "Try it out" with care.</p>
        </div>
        <div className="flex items-center gap-2">
          <a href="/api-docs/openapi.json" target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-[12.5px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
            <FileText className="h-3.5 w-3.5" />OpenAPI JSON
          </a>
          <a href="/api-docs/" target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-[12.5px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
            <ExternalLink className="h-3.5 w-3.5" />Open in a new tab
          </a>
        </div>
      </div>
      <div className="relative min-h-0 flex-1 bg-white">
        {!loaded ? <div className="absolute inset-0 grid place-items-center text-sm text-muted-foreground"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Opening the docs…</div> : null}
        <iframe title="Bot API docs" src="/api-docs/" onLoad={() => setLoaded(true)} className="relative h-full w-full border-0" />
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- chats
const roleVariant = (role) => (/admin/.test(role) ? 'bad' : /customer group/.test(role) ? 'ok' : /sales team|data entry|helper/.test(role) ? 'info' : 'secondary');
const initials = (s) => String(s || '?').replace(/^\+?\d[\d\s]*$/, '#').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
const msgKey = (m, i) => m.id || m.wamid || `${m.at}|${m.dir}|${i}`;

// The list as last shown: back on the console from another screen, it shows at once.
let lastChats = null;
function Chats() {
  const [chats, setChats] = useState(lastChats);
  const [q, setQ] = useState('');
  const [who, setWho] = useState('all');
  const [live, setLive] = useState(true);
  const [starting, setStarting] = useState(false);
  const [openId, setOpenId] = useState(() => new URLSearchParams(location.search).get('chat') || null);
  const listSig = useRef(null); // null, not '': an empty list must still replace the loading rows

  usePoll(async () => {
    const r = await api('/api/chats');
    const rows = r.chats || [];
    // Unchanged list, untouched screen: nothing re-renders, nothing jumps.
    const sig = rows.map((c) => [c.key, c.at, c.count, c.name, c.role].join('|')).join('\n');
    if (sig !== listSig.current) {
      listSig.current = sig;
      lastChats = rows;
      setChats(rows);
    }
  }, 3000, live);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (chats || []).filter((c) => {
      if (who === 'customers' && c.role && c.role !== 'customer') return false;
      if (who === 'staff' && (!c.role || c.role === 'customer')) return false;
      // Groups with our staff and a customer in them (founder, 29 Oct).
      if (who === 'customerGroups' && c.groupKind !== 'customer') return false;
      return !t || `${c.phone} ${c.name || ''} ${c.last || ''} ${c.role || ''} ${c.groupCustomer || ''}`.toLowerCase().includes(t);
    });
  }, [chats, q, who]);
  const current = (chats || []).find((c) => c.key === openId) || null;

  return (
    <Card className="grid h-[calc(100dvh-5.5rem)] min-h-[520px] grid-cols-1 overflow-hidden lg:h-[calc(100dvh-6rem)] lg:grid-cols-[minmax(320px,30%)_minmax(0,1fr)] xl:grid-cols-[400px_minmax(0,1fr)]">
      {/* list */}
      <div className={cn('flex min-h-0 min-w-0 flex-col lg:border-r', openId && 'hidden lg:flex')}>
        <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-3">
          <h2 className="text-[19px] font-semibold tracking-tight">Chats</h2>
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => setLive((v) => !v)} title={live ? 'Live — click to pause' : 'Paused — click to go live'} className={cn('inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer', live ? 'text-primary hover:bg-primary-soft' : 'bg-wait-bg text-wait')}>
              {live ? <><span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-50" /><span className="relative inline-flex h-2 w-2 rounded-full bg-primary" /></span>Live</> : <><Pause className="h-3.5 w-3.5" />Paused</>}
            </button>
            <Button variant={starting ? 'secondary' : 'ghost'} size="icon" className="rounded-full" onClick={() => setStarting((v) => !v)} title="New chat — message a customer first (you reply by hand; hand it to the bot later)">
              <MessageSquarePlus />
            </Button>
          </div>
        </div>
        <div className="space-y-2 border-b px-3 pb-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              className="h-9 w-full rounded-full border border-transparent bg-muted pl-10 pr-8 text-[13.5px] outline-none transition-colors placeholder:text-muted-foreground focus:border-primary focus:bg-background"
              placeholder="Search number, name or word"
              aria-label="Search chats"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            {q ? <button type="button" aria-label="Clear search" onClick={() => setQ('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-muted-foreground hover:text-foreground cursor-pointer"><X className="h-3.5 w-3.5" /></button> : null}
          </div>
          {starting ? <NewChat onStarted={(key) => { setStarting(false); setOpenId(key); }} onClose={() => setStarting(false)} /> : null}
          <div className="flex items-center gap-1.5 overflow-x-auto scroll-thin">
            {[['all', 'All'], ['customers', 'Customers'], ['staff', 'Staff'], ['customerGroups', 'Customer groups']].map(([k, l]) => (
              <button key={k} onClick={() => setWho(k)} aria-pressed={who === k} className={cn('shrink-0 rounded-full px-3 py-1 text-[12.5px] font-medium cursor-pointer transition-colors duration-150', who === k ? 'bg-primary-soft text-primary' : 'bg-muted text-muted-foreground hover:text-foreground')}>{l}</button>
            ))}
            <span className="num ml-auto shrink-0 pl-2 text-[11.5px] text-faint">{shown.length}</span>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
          {chats === null ? (
            <div className="space-y-3 p-3">{Array.from({ length: 8 }).map((_, i) => <div key={i} className="flex gap-3"><Skeleton className="h-10 w-10 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className="h-3 w-2/3" /><Skeleton className="h-3 w-full" /></div></div>)}</div>
          ) : shown.length ? (
            shown.map((c) => (
              <button
                key={c.key}
                onClick={() => setOpenId(c.key)}
                aria-current={openId === c.key ? 'true' : undefined}
                className={cn('group flex w-full gap-3 px-3 text-left transition-colors duration-150 cursor-pointer hover:bg-accent', openId === c.key && 'bg-accent')}
              >
                <div className={cn('my-2.5 grid h-11 w-11 shrink-0 place-items-center rounded-full text-[13px] font-semibold', c.group ? 'bg-primary-soft text-primary' : c.role && c.role !== 'customer' ? 'bg-info-bg text-info' : 'bg-muted text-muted-foreground')}>
                  {c.group ? <Users className="h-[18px] w-[18px]" /> : initials(c.name || c.phone)}
                </div>
                <div className="min-w-0 flex-1 border-b border-border/70 py-2.5 group-last:border-b-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-[14.5px] font-medium">{c.name || fmtPhone(c.phone) || c.chatId}</span>
                    <span className="num shrink-0 text-[11.5px] text-muted-foreground">{listTime(c.at)}</span>
                  </div>
                  <div className="mt-0.5 truncate text-[13px] text-muted-foreground">
                    {c.lastDir === 'out' ? <span className="font-medium text-primary">Bot: </span> : null}
                    {c.last || ''}
                  </div>
                  <div className="mt-1 flex items-center gap-1.5">
                    {c.role ? <Badge variant={roleVariant(c.role)} className="px-1.5 py-0 text-[10px]">{c.role}</Badge> : null}
                    {c.groupCustomer ? <span className="truncate text-[10.5px] text-muted-foreground">{c.groupCustomer}</span> : null}
                    <span className="num ml-auto shrink-0 text-[10.5px] text-faint" title="Messages in this chat">{c.count} msgs</span>
                  </div>
                </div>
              </button>
            ))
          ) : (
            <div className="p-8 text-center text-sm text-muted-foreground">No chats match.</div>
          )}
        </div>
      </div>
      {/* thread */}
      <div className={cn('flex min-h-0 min-w-0 flex-col', !openId && 'hidden lg:flex')}>
        {openId ? (
          <Thread key={openId} id={openId} chat={current} live={live} onBack={() => setOpenId(null)} />
        ) : (
          <div className="grid flex-1 place-items-center border-b-[6px] border-primary bg-muted/40 px-6 text-center">
            <div className="max-w-sm">
              <div className="mx-auto mb-4 grid h-16 w-16 place-items-center rounded-full bg-primary-soft text-primary"><MessagesSquare className="h-7 w-7" /></div>
              <div className="text-[22px] font-light tracking-tight text-foreground">Cartrends Console</div>
              <p className="mt-2 text-[13.5px] text-muted-foreground">Pick a chat on the left to read it as the customer sees it. Take a chat over to reply by hand; hand it back and the bot carries on.</p>
              <p className="mt-4 text-[11.5px] text-faint">{live ? 'Live — the list refreshes every 3 seconds' : 'Paused — the list is not refreshing'}</p>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

// One chat. Keyed by id in the parent, so switching chats is a clean mount:
// an answer for the chat you left can never draw over the one you opened.
function Thread({ id, chat, live, onBack }) {
  const [msgs, setMsgs] = useState(null);
  const [meta, setMeta] = useState({ name: '', role: '' });
  const [newBelow, setNewBelow] = useState(0);
  const [habitsOpen, setHabitsOpen] = useState(false);
  const [tk, setTk] = useState(null);
  const [superAdmin, setSuperAdmin] = useState(false);
  const group = /@(whapi|g\.us|sensibot)/.test(String(id));
  const box = useRef(null);
  const sig = useRef('');
  const first = useRef(true);
  const nearBottom = () => {
    const b = box.current;
    return !b || b.scrollTop + b.clientHeight >= b.scrollHeight - 80;
  };

  const count = useRef(0);
  const liveRef = useRef(live);
  liveRef.current = live;
  const load = useCallback(async () => {
    if (!liveRef.current && sig.current) return; // paused: keep what is on screen
    const r = await api('/api/chats/' + encodeURIComponent(id));
    const list = r.messages || [];
    const last = list[list.length - 1] || {};
    const s = list.length + '|' + (last.at || '') + '|' + String(last.text || '').length;
    setMeta((m) => (m.name === r.name && m.role === r.role ? m : { name: r.name, role: r.role }));
    if (r.takeover) setTk((p) => (p && JSON.stringify(p) === JSON.stringify(r.takeover) ? p : r.takeover));
    setSuperAdmin(Boolean(r.superAdmin));
    if (s === sig.current) return; // nothing new: no render, no jump
    const grew = sig.current && list.length > count.current;
    const stay = nearBottom();
    sig.current = s;
    count.current = list.length;
    setMsgs(list);
    if (grew && !stay) setNewBelow((n) => n + 1);
  }, [id]);
  usePoll(load, 3000);
  // Polled even when the thread is paused: two admins see the same control.
  usePoll(async () => {
    if (liveRef.current) return;
    const r = await api('/api/chats/' + encodeURIComponent(id) + '?limit=1');
    if (r.takeover) setTk(r.takeover);
    setSuperAdmin(Boolean(r.superAdmin));
  }, 5000);

  // First paint: straight to the newest. Later: follow only if already there.
  useLayoutEffect(() => {
    const b = box.current;
    if (!b || !msgs) return;
    if (first.current) {
      b.scrollTop = b.scrollHeight;
      first.current = false;
    } else if (b.scrollTop + b.clientHeight >= b.scrollHeight - 200) {
      b.scrollTo({ top: b.scrollHeight, behavior: 'smooth' });
    }
  }, [msgs]);

  const toBottom = () => {
    box.current && box.current.scrollTo({ top: box.current.scrollHeight, behavior: 'smooth' });
    setNewBelow(0);
  };
  const name = (chat && chat.name) || meta.name || fmtPhone(id) || id;
  const role = (chat && chat.role) || meta.role;

  return (
    <>
      <div className="flex items-center gap-3 border-b bg-muted/60 px-4 py-2.5">
        <Button variant="ghost" size="icon" className="rounded-full lg:hidden" onClick={onBack} aria-label="Back to chats"><ArrowLeft /></Button>
        <div className={cn('grid h-10 w-10 shrink-0 place-items-center rounded-full text-xs font-semibold', group ? 'bg-primary-soft text-primary' : role && role !== 'customer' ? 'bg-info-bg text-info' : 'bg-background text-muted-foreground')}>{group ? <Users className="h-[18px] w-[18px]" /> : initials(name)}</div>
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{name}</div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            {/* A group has no phone: its id is not a number to show (founder, 7 Nov). */}
            {(chat && chat.group) || /^wag-|@g\.us$/.test(String(id)) ? null : <span>{fmtPhone(chat ? chat.phone : id)}</span>}
            {role ? <Badge variant={roleVariant(role)} className="px-1.5 py-0 text-[10px]">{role}</Badge> : null}
          </div>
        </div>
        <AiControl id={id} tk={tk} onState={setTk} superAdmin={superAdmin} group={group} />
        <Button variant={habitsOpen ? 'secondary' : 'ghost'} size="sm" onClick={() => setHabitsOpen((v) => !v)} title="What this customer usually does, counted from their messages and orders">
          <Sparkles />Habits
        </Button>
        <Button variant="ghost" size="icon" className="hidden lg:inline-flex" onClick={onBack} title="Close"><X /></Button>
      </div>
      <TakeoverBar tk={tk ? { ...tk, group } : tk} />
      <AnimatePresence initial={false}>{habitsOpen ? <Habits phone={chat ? chat.phone : id} /> : null}</AnimatePresence>
      <div className="relative min-h-0 flex-1">
        <div
          ref={box}
          onScroll={() => newBelow && nearBottom() && setNewBelow(0)}
          className="absolute inset-0 overflow-y-auto scroll-thin bg-wallpaper bg-[radial-gradient(rgb(0_0_0/0.045)_1px,transparent_1px)] [background-size:16px_16px] px-3 py-3 dark:bg-[radial-gradient(rgb(255_255_255/0.035)_1px,transparent_1px)] sm:px-[6%]"
        >
          {msgs === null ? (
            <div className="space-y-3">{[60, 40, 70, 30, 55].map((w, i) => <Skeleton key={i} className={cn('h-12 rounded-2xl', i % 2 ? 'ml-auto' : '')} style={{ width: w + '%' }} />)}</div>
          ) : msgs.length ? (
            <AnimatePresence initial={false}>
              {msgs.map((m, i) => {
                const d = dayOf(m.at);
                const sep = d && d !== dayOf(msgs[i - 1] && msgs[i - 1].at);
                return [
                  sep ? <DaySep key={'d' + d + i} at={m.at} /> : null,
                  <Bubble key={msgKey(m, i)} m={m} onDelete={superAdmin && group ? () => deleteForEveryone(id, m, load) : null} tail={!!sep || !msgs[i - 1] || msgs[i - 1].dir !== m.dir || msgs[i - 1].dir === 'note'} />,
                ];
              })}
            </AnimatePresence>
          ) : (
            <div className="pt-10 text-center text-sm text-muted-foreground">No messages.</div>
          )}
        </div>
        <AnimatePresence>
          {newBelow ? (
            <motion.button
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 10 }}
              onClick={toBottom}
              className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground shadow-lg cursor-pointer"
            >
              <ArrowDown className="h-3.5 w-3.5" /> New messages
            </motion.button>
          ) : null}
        </AnimatePresence>
      </div>
      {tk && tk.on && (!group || superAdmin) ? <AdminComposer id={id} onSent={(st) => { if (st) setTk(st); load(); }} /> : null}
    </>
  );
}

// THE ADMIN WRITES FIRST (founder, 28 Oct): the chat starts in human hands; the
// bot takes it only when handed it. A number that has not written in 24 hours
// gets WhatsApp's approved template with these words in it.
function NewChat({ onStarted, onClose }) {
  const [phone, setPhone] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const start = async () => {
    const by = askAdminName();
    if (!by) return;
    setBusy(true);
    setErr('');
    try {
      const r = await post('/api/chats/start', { phone, text, by });
      onStarted(r.key);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 rounded-lg border bg-muted/40 p-2.5">
      <div className="flex items-center justify-between text-xs font-medium">
        <span>New chat — you reply by hand</span>
        <button onClick={onClose} className="cursor-pointer text-muted-foreground hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
      </div>
      <Input placeholder="Mobile number (10 digits)" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
      <Textarea rows={3} placeholder="First message…" value={text} onChange={(e) => setText(e.target.value)} className="resize-none" />
      {err ? <div className="text-xs text-bad">{err}</div> : null}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] leading-tight text-muted-foreground">Never wrote to us (or not in 24 h)? It goes as WhatsApp’s approved “order update” message.</span>
        <Button size="sm" onClick={start} disabled={busy || !phone.trim() || !text.trim()}>{busy ? <Loader2 className="animate-spin" /> : <Send />}Send</Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- human takeover
// (core/takeover, founder, 28 Oct). ON: the bot says nothing to this chat and
// the admin replies from the box below. OFF: the bot answers the latest
// customer message once, if it still needs an answer. The page shows a state
// only after the server confirmed it.
const ADMIN_KEY = 'ct.adminName';
function adminName() {
  try {
    return localStorage.getItem(ADMIN_KEY) || '';
  } catch (_) {
    return '';
  }
}
function askAdminName() {
  let n = adminName();
  if (n) return n;
  n = (window.prompt('Your name — shown on the chat and in the audit for the messages you send:') || '').trim().slice(0, 40);
  if (n) {
    try {
      localStorage.setItem(ADMIN_KEY, n);
    } catch (_) {
      /* asked again next time */
    }
  }
  return n;
}
const HANDOVER_SAYS = {
  'nothing pending': 'Back with the bot — nothing was waiting for a reply.',
  acknowledgment: 'Back with the bot — the last message was only a thanks, so no reply was sent.',
  answered: 'Back with the bot — it answered the customer’s last message.',
  "answered after the admin's promise": 'Back with the bot — you had said you would check, so it checked and answered the customer.',
  'still taken over': 'Taken over again while the bot was replying — its reply was not sent.',
  failed: 'Back with the bot — but it could not answer the last message; please check the chat.',
  'already with the bot': 'Already with the bot.',
};
// AI OFF IN THIS CHAT: for 24 hours or permanently (founder, 2 Nov for groups; 13 Nov for every chat: "it doesnot show perment
// takeoff fron ai option"). Permanent stays until someone hands it back. A group's AI is the Super Admin's: an Admin sees
// that, and can sign in as Super Admin right here.
function AiControl({ id, tk, onState, superAdmin, group }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const on = Boolean(tk && tk.on);
  const where = group ? 'in this group' : 'in this chat';
  const send = async (body, said) => {
    const by = askAdminName();
    if (!by) return;
    setBusy(true);
    setMsg('');
    try {
      const r = await post('/api/chats/' + encodeURIComponent(id) + '/takeover', { ...body, by, version: tk ? tk.version : 0 });
      if (r.state) onState(r.state);
      setMsg(said || HANDOVER_SAYS[r.result] || 'Back with the bot.');
    } catch (e) {
      setMsg(/409|conflict/i.test(e.message) ? 'Someone else changed it just now — refreshed.' : e.message);
      api('/api/chats/' + encodeURIComponent(id) + '?limit=1').then((r) => r.takeover && onState(r.takeover)).catch(() => {});
    } finally {
      setBusy(false);
      setTimeout(() => setMsg(''), 6000);
    }
  };
  const superSignIn = async () => {
    const k = window.prompt('Super Admin key');
    if (!k) return;
    try {
      // The server swaps this browser's role cookie when the key is the Super Admin's; the next refresh shows the controls.
      const r = await fetch('/api/me', { credentials: 'same-origin', headers: { 'x-dashboard-key': k.trim() } });
      const j = await r.json().catch(() => ({}));
      setMsg(j.role === 'super' ? 'Signed in as Super Admin.' : 'That is not the Super Admin key.');
      dispatchEvent(new Event('role-changed'));
    } catch {
      setMsg('Could not sign in just now.');
    }
    setTimeout(() => setMsg(''), 6000);
  };
  if (group && !superAdmin)
    return (
      <div className="flex flex-wrap items-center justify-end gap-2">
        {msg ? <span className="max-w-[220px] truncate text-xs text-muted-foreground" title={msg}>{msg}</span> : null}
        <span className="text-xs text-muted-foreground" title="Only the Super Admin turns the AI off in a group">AI control: Super Admin</span>
        <Button variant="outline" size="sm" onClick={superSignIn} title="Sign in with the Super Admin key to turn the AI off in this group">Super Admin sign-in</Button>
      </div>
    );
  const forever = (said) => {
    if (window.confirm(`Turn the AI off ${where} permanently? It stays off until someone hands it back to the bot.`)) send({ on: true, duration: 'permanent' }, said);
  };
  const day = (said) => send({ on: true, duration: '24h' }, said);
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {msg ? <span className="hidden max-w-[220px] truncate text-xs text-muted-foreground md:inline" title={msg}>{msg}</span> : null}
      {on ? (
        <>
          <Button variant="outline" size="sm" disabled={busy || !tk} onClick={() => (tk.until ? forever(`AI is off permanently ${where}.`) : day(`AI is off for the next 24 hours ${where}.`))} title={tk.until ? 'Keep the AI off until someone hands it back' : 'Give it back to the bot by itself in 24 hours'}>
            {tk.until ? 'Make permanent' : 'Change to 24 hours'}
          </Button>
          <Button variant="secondary" size="sm" disabled={busy || !tk} onClick={() => send({ on: false })} title="Hand this chat back to the bot">
            {busy ? <Loader2 className="animate-spin" /> : <Bot />}Hand back to bot
          </Button>
        </>
      ) : (
        <>
          <Button variant="outline" size="sm" disabled={busy || !tk} onClick={() => day(`AI is off for 24 hours ${where} — you reply.`)} title="The bot stops replying here for 24 hours, then takes it back by itself">
            {busy ? <Loader2 className="animate-spin" /> : <Hand />}AI off 24 hours
          </Button>
          <Button variant="outline" size="sm" disabled={busy || !tk} onClick={() => forever(`AI is off permanently ${where} — you reply.`)} title="The bot stops replying here until someone hands it back">
            <Hand />AI off permanently
          </Button>
        </>
      )}
    </div>
  );
}
function TakeoverBar({ tk }) {
  if (!tk) return null;
  const pending = (tk.pending || []).length;
  if (tk.on)
    return (
      <div className="flex flex-wrap items-center gap-2 border-b bg-wait-bg px-4 py-2 text-xs text-wait">
        <UserRound className="h-3.5 w-3.5" />
        <span className="font-semibold">Human Takeover Active — AI Paused</span>
        <span>· {tk.by || 'admin'} since {when(tk.since || tk.at)}{tk.until ? ` · back to the bot ${when(tk.until)}` : ' · permanent, until handed back'}{tk.group ? '' : ' — you reply to this customer'}</span>
        {pending ? <span className="ml-auto rounded-full bg-background/70 px-2 py-0.5 text-[10px] font-semibold">{pending} unanswered</span> : null}
      </div>
    );
  if (tk.handedBackAt || pending)
    return (
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-1.5 text-[11px] text-muted-foreground">
        <Bot className="h-3.5 w-3.5" />
        <span>AI Active{tk.handedBackAt ? ` · handed back by ${tk.by || 'admin'} ${when(tk.handedBackAt)}` : ''}</span>
        {tk.resume && tk.resume.status === 'interrupted' ? <span className="text-wait">· the handover was cut off by a restart — check the chat</span> : null}
        {pending ? <span className="ml-auto rounded-full bg-wait-bg px-2 py-0.5 text-[10px] font-semibold text-wait">{pending} unanswered</span> : null}
      </div>
    );
  return null;
}
// A FILE AS base64 for the JSON body.
const asBase64 = (blob) =>
  new Promise((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => no(new Error('the file could not be read'));
    r.readAsDataURL(blob);
  });
const kb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const kindOfFile = (f) => (/^image\/(jpeg|png|webp)$/.test(f.type) ? 'photo' : /^video\/(mp4|3gpp)$/.test(f.type) ? 'video' : 'file');
const mmss = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');

// THE ADMIN'S REPLY BOX: words, and a photo, video, file or voice note as on WhatsApp (founder, 5 Dec).
function AdminComposer({ id, onSent }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [file, setFile] = useState(null); // { file, kind, url }
  const [rec, setRec] = useState(null); // { started, secs }
  const picker = useRef(null);
  const recorder = useRef(null);
  const tick = useRef(null);
  useEffect(() => () => { clearInterval(tick.current); if (recorder.current && recorder.current.state !== 'inactive') { recorder.current.onstop = null; recorder.current.stop(); } }, []);
  const done = (r, what) => {
    setOk(what + ' ✓');
    setTimeout(() => setOk(''), 3000);
    onSent(r.state);
  };
  const sendMedia = async (kind, blob, name, mime, caption) => {
    const by = askAdminName();
    if (!by) return false;
    setBusy(true);
    setErr('');
    setOk('');
    try {
      if (blob.size > 16 * 1024 * 1024) throw new Error('too big — WhatsApp takes up to 16 MB');
      const r = await post('/api/chats/' + encodeURIComponent(id) + '/send-media', { kind, name, mime, caption, by, data: await asBase64(blob) });
      done(r, kind === 'voice' ? 'Voice note sent' : 'Sent');
      return true;
    } catch (e) {
      setErr(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const pick = (f) => {
    if (!f) return;
    if (file && file.url) URL.revokeObjectURL(file.url);
    const kind = kindOfFile(f);
    setFile({ file: f, kind, url: kind === 'photo' ? URL.createObjectURL(f) : null });
    setErr('');
  };
  const clearFile = () => {
    if (file && file.url) URL.revokeObjectURL(file.url);
    setFile(null);
    if (picker.current) picker.current.value = '';
  };
  const send = async () => {
    if (busy) return;
    const t = text.trim();
    if (file) {
      if (await sendMedia(file.kind, file.file, file.file.name, file.file.type || 'application/octet-stream', t)) {
        clearFile();
        setText('');
      }
      return;
    }
    if (!t) return;
    const by = askAdminName();
    if (!by) return;
    setBusy(true);
    setErr('');
    setOk('');
    try {
      const r = await post('/api/chats/' + encodeURIComponent(id) + '/send', { text: t, by });
      setText('');
      done(r, 'Sent');
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  // A VOICE NOTE: tap the mic, speak, tap send (or the bin to throw it away).
  const startRec = async () => {
    setErr('');
    if (!navigator.mediaDevices || !window.MediaRecorder) return setErr('this browser cannot record — use Chrome or Edge');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (_) {
      return setErr('the microphone is blocked — allow it for this site in the browser');
    }
    const type = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t));
    if (!type) {
      stream.getTracks().forEach((t) => t.stop());
      return setErr('this browser cannot record Opus — use Chrome, Edge or Firefox');
    }
    const parts = [];
    const r = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 32000 });
    r.ondataavailable = (e) => e.data && e.data.size && parts.push(e.data);
    r.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      if (r._send) sendMedia('voice', new Blob(parts, { type }), 'voice', type, '');
    };
    recorder.current = r;
    r.start(250);
    const started = Date.now();
    setRec({ started, secs: 0 });
    tick.current = setInterval(() => {
      const secs = (Date.now() - started) / 1000;
      setRec({ started, secs });
      if (secs >= 300) stopRec(true); // WhatsApp-sized: 5 minutes at most
    }, 250);
  };
  const stopRec = (sendIt) => {
    clearInterval(tick.current);
    const r = recorder.current;
    if (r && r.state !== 'inactive') {
      r._send = sendIt;
      r.stop();
    }
    recorder.current = null;
    setRec(null);
  };
  return (
    <div className="border-t bg-card px-3 py-2.5">
      {err ? <div className="mb-1.5 text-xs text-bad">Not sent — {err}</div> : null}
      {file ? (
        <div className="mb-2 flex items-center gap-2.5 rounded-md border bg-muted/40 p-2 text-[13px]">
          {file.url ? <img src={file.url} alt="" className="h-12 w-12 rounded object-cover" /> : <div className="grid h-12 w-12 place-items-center rounded bg-background"><FileText className="h-5 w-5 text-primary" /></div>}
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">{file.file.name}</div>
            <div className="text-[11px] text-muted-foreground">{file.kind === 'photo' ? 'Photo' : file.kind === 'video' ? 'Video' : 'File'} · {kb(file.file.size)}{file.kind === 'voice' ? '' : ' · the text below goes as its caption'}</div>
          </div>
          <Button variant="ghost" size="icon" onClick={clearFile} title="Remove" disabled={busy}><X /></Button>
        </div>
      ) : null}
      {rec ? (
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" onClick={() => stopRec(false)} title="Throw it away"><Trash2 /></Button>
          <div className="flex flex-1 items-center gap-2 rounded-md border px-3 py-2.5 text-sm">
            <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-bad" />
            <span className="num font-medium">{mmss(rec.secs)}</span>
            <span className="text-muted-foreground">Recording…</span>
          </div>
          <Button onClick={() => stopRec(true)} title="Stop and send"><Square />Send</Button>
        </div>
      ) : (
        <div className="flex items-end gap-2">
          <input ref={picker} type="file" className="hidden" onChange={(e) => pick(e.target.files && e.target.files[0])} />
          <Button variant="ghost" size="icon" onClick={() => picker.current && picker.current.click()} title="Photo, video or file" aria-label="Attach a photo, video or file" disabled={busy}><Paperclip /></Button>
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              const f = [...((e.clipboardData && e.clipboardData.files) || [])][0];
              if (f) {
                e.preventDefault();
                pick(f);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            rows={2}
            placeholder={file ? 'Caption (optional)…' : 'Reply as Cartrends (sent from the bot’s WhatsApp number)…'}
            className="min-h-[44px] flex-1 resize-none"
          />
          {text.trim() || file ? (
            <Button onClick={send} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Send />}Send</Button>
          ) : (
            <Button variant="secondary" onClick={startRec} disabled={busy} title="Record a voice note" aria-label="Record a voice note">{busy ? <Loader2 className="animate-spin" /> : <Mic />}</Button>
          )}
        </div>
      )}
      <div className="mt-1 text-[10px] text-muted-foreground">{ok || `Enter to send · Shift+Enter for a new line · 📎 photo / file · 🎤 voice note · as ${adminName() || 'you'}`}</div>
    </div>
  );
}

// A CUSTOMER'S OBSERVED HABITS (core/behavior): counted from what they did —
// messages, enquiries, orders — each with the number it rests on.
function Habits({ phone }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    api('/api/behavior/' + encodeURIComponent(String(phone || '').replace(/\D/g, '')))
      .then((j) => live && setD(j))
      .catch((e) => live && setErr(e.message));
    return () => { live = false; };
  }, [phone]);
  const p = d && d.profile;
  return (
    <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="overflow-hidden border-b bg-muted/30">
      <div className="max-h-64 overflow-y-auto scroll-thin px-4 py-3 text-sm">
        {err ? (
          <div className="text-bad">{err}</div>
        ) : !d ? (
          <div className="space-y-2"><Skeleton className="h-3 w-2/3" /><Skeleton className="h-3 w-1/2" /></div>
        ) : d.staff ? (
          <div className="text-muted-foreground">A staff number — habits are kept for customers only.</div>
        ) : !p || !p.traits.length ? (
          <div className="text-muted-foreground">Not enough yet — {p ? p.events : 0} event(s) recorded. Habits show after a few messages and orders.</div>
        ) : (
          <>
            <div className="mb-2 text-xs text-muted-foreground">
              From {p.counts.messages} messages, {p.counts.enquiries} part enquiries and {p.counts.orders} orders{p.since ? ' since ' + when(p.since) : ''}. Facts only — never shown to the customer.
            </div>
            <ul className="space-y-1">
              {p.traits.map((t) => (
                <li key={t.key} className="flex gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-info" />
                  <span>{t.text}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </motion.div>
  );
}

// DELETE FOR EVERYONE, SUPER ADMIN, GROUPS (founder, 5 Dec). Asked once, with the words; WhatsApp's answer is shown.
async function deleteForEveryone(chatId, m, reload) {
  const words = String(m.text || '').replace(/s+/g, ' ').slice(0, 120);
  if (!window.confirm(`Delete this message for everyone in the group?

${words || '(photo / file)'}

WhatsApp allows it only for about 2 days after sending.`)) return;
  const by = askAdminName();
  if (!by) return;
  try {
    await post('/api/chats/' + encodeURIComponent(chatId) + '/delete-message', { msgId: m.msgId, by });
    reload && reload();
  } catch (e) {
    window.alert(String((e && e.message) || e));
  }
}

function Bubble({ m, tail = true, onDelete = null }) {
  if (m.dir === 'note')
    return (
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="my-3 text-center">
        <span className="rounded-md bg-wait-bg px-3 py-1 text-[11.5px] text-wait shadow-[0_1px_0.5px_rgb(0_0_0/0.08)]">{m.text} · {clock(m.at)}</span>
      </motion.div>
    );
  const out = m.dir === 'out';
  const src = m.mediaUrl || '';
  const isVideo = m.kind === 'file' && (m.type === 'video' || /^video\//.test(String(m.mime || '')));
  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 520, damping: 40 }}
      className={cn('flex', out ? 'justify-end' : 'justify-start', tail ? 'mt-2.5' : 'mt-0.5')}
    >
      <div
        className={cn(
          'group/bubble relative max-w-[85%] rounded-lg px-2.5 pb-1.5 pt-1.5 text-[14px] leading-[1.4] text-foreground shadow-[0_1px_0.5px_rgb(11_20_26/0.13)] sm:max-w-[65%]',
          out ? cn('bg-bubble-out', tail && 'rounded-tr-none', m.sender === 'admin' && 'ring-1 ring-wait/60') : cn('bg-bubble-in', tail && 'rounded-tl-none'),
        )}
      >
        {tail ? (
          <svg viewBox="0 0 8 10" width="8" height="10" aria-hidden className={cn('absolute top-0', out ? '-right-2 text-bubble-out' : '-left-2 text-bubble-in')}>
            <path d={out ? 'M0 0H7.2a.8.8 0 0 1 .56 1.37L0 10z' : 'M8 0H.8a.8.8 0 0 0-.56 1.37L8 10z'} fill="currentColor" />
          </svg>
        ) : null}
        {!out && m.group ? <GroupSender m={m} /> : null}
        {src && m.kind === 'photo' ? (
          <a href={src} target="_blank" rel="noreferrer" className="-mx-1 -mt-0.5 mb-1 block"><img src={src} loading="lazy" alt="Photo" className="max-h-72 rounded-md" /></a>
        ) : src && m.kind === 'voice' ? (
          <audio controls preload="none" src={src} className="mb-1 w-64 max-w-full" />
        ) : src && isVideo ? (
          <video controls preload="none" src={src} className="-mx-1 mb-1 max-h-72 max-w-full rounded-md" />
        ) : src ? (
          <a href={src} target="_blank" rel="noreferrer" className="mb-1 flex items-center gap-2.5 rounded-md bg-black/[0.04] px-3 py-2.5 text-[13px] hover:bg-black/[0.07] dark:bg-white/[0.06]"><FileText className="h-5 w-5 text-primary" />Open the file</a>
        ) : ['photo', 'voice', 'file'].includes(m.kind) ? (
          <div className="mb-1 rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">File not saved — it came before all files were kept</div>
        ) : null}
        {m.deletedBy ? <div className="mb-0.5 text-[11.5px] italic text-muted-foreground">🚫 Deleted for everyone · {m.deletedBy}</div> : null}
        {m.text ? <span className={cn('whitespace-pre-wrap break-words', m.deletedBy && 'text-muted-foreground line-through')}>{m.text}</span> : null}
        {/* the time sits inside the last line, as on WhatsApp */}
        <span className="float-right ml-3 mt-1.5 flex translate-y-0.5 items-center gap-1 text-[10.5px] leading-none text-muted-foreground">
          {m.kind === 'photo' ? <ImageIcon className="h-3 w-3" /> : m.kind === 'voice' ? <Mic className="h-3 w-3" /> : null}
          <span className={cn(out && m.sender === 'admin' && 'font-medium text-wait')}>{out ? (m.sender === 'admin' ? 'Admin' + (m.admin ? ' · ' + m.admin : '') : 'Bot') : m.group ? '' : 'They'}</span>
          <span className="num" title={when(m.at)}>{clock(m.at)}</span>
          {onDelete && m.msgId && !m.deletedBy ? (
            <button type="button" onClick={onDelete} title="Delete for everyone (Super Admin)" aria-label="Delete for everyone" className="ml-0.5 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-black/10 hover:text-bad group-hover/bubble:opacity-100 focus:opacity-100 cursor-pointer">
              <Trash2 className="h-3 w-3" />
            </button>
          ) : null}
        </span>
      </div>
    </motion.div>
  );
}

// "TODAY", "YESTERDAY", "TUESDAY", "12 NOV 2026" — between the days, as WhatsApp does.
const dayOf = (iso) => (iso ? new Date(iso).toDateString() : '');
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '');
function dayName(iso) {
  const d = new Date(iso);
  const t = new Date();
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const ago = Math.round((start(t) - start(d)) / 86400000);
  if (ago === 0) return 'Today';
  if (ago === 1) return 'Yesterday';
  if (ago > 1 && ago < 7) return d.toLocaleDateString('en-IN', { weekday: 'long' });
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}
// The list's time: the clock today, "Yesterday", the weekday this week, else the date.
function listTime(iso) {
  if (!iso) return '';
  const n = dayName(iso);
  return n === 'Today' ? clock(iso) : n;
}
function DaySep({ at }) {
  return (
    <div className="sticky top-0 z-[1] my-3 flex justify-center">
      <span className="rounded-md bg-background/95 px-3 py-1 text-[11.5px] font-medium uppercase tracking-[0.03em] text-muted-foreground shadow-[0_1px_0.5px_rgb(11_20_26/0.13)] dark:bg-card">{dayName(at)}</span>
    </div>
  );
}

// WHO WROTE IT, IN A GROUP (founder, 28 Oct: "as it is in whatsapp chat with
// who send which msg"): their name and number on top, in a colour that stays
// theirs, and whether they are our staff or the customer.
const SENDER_COLOURS = ['text-[#1f7aec]', 'text-[#d6336c]', 'text-[#0ca678]', 'text-[#e8590c]', 'text-[#7048e8]', 'text-[#0b7285]', 'text-[#c2255c]', 'text-[#5c940d]'];
function GroupSender({ m }) {
  const phone = String(m.phone || '');
  const colour = SENDER_COLOURS[[...phone].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % SENDER_COLOURS.length];
  const staff = m.senderRole && m.senderRole !== 'customer';
  return (
    <div className="mb-0.5 flex flex-wrap items-center gap-x-1.5 text-xs">
      <span className={cn('font-semibold', colour)}>{m.senderName || m.sender || fmtPhone(phone)}</span>
      <span className="text-[10px] text-muted-foreground">{fmtPhone(phone)}</span>
      <span className={cn('rounded px-1 py-px text-[9px] font-medium', staff ? 'bg-info-bg text-info' : 'bg-muted text-muted-foreground')}>{staff ? m.senderRole : 'customer'}</span>
    </div>
  );
}

// ---------------------------------------------------------------- bots
function Bots() {
  const [st, setSt] = useState(null);
  const [msg, setMsg] = useState('');
  usePoll(async () => setSt(await api('/api/status')), 5000);
  const act = async (name, label) => {
    setMsg('');
    try { await post('/api/actions/' + name); setMsg(label + ' — done.'); } catch (e) { setMsg(label + ': ' + e.message); }
  };
  return (
    <div className="space-y-4">
      <Header title="Bots" sub={st ? (st.portalMock ? 'Dealer Portal: MOCK' : 'Dealer Portal: LIVE') + ' · TZ ' + st.tz : 'Loading…'} />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {st
          ? Object.entries(st.bots).map(([k, b], i) => (
              <motion.div key={k} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }}>
                <Card className="p-4">
                  <div className="flex items-center justify-between">
                    <div className="font-medium">{b.label}</div>
                    <Badge variant={b.mode === 'LIVE' ? 'ok' : 'wait'}>{b.mode}</Badge>
                  </div>
                  <div className="mt-1 text-sm text-muted-foreground">{b.state}{b.number ? ' · ' + b.number : ''}</div>
                  {b.roles && b.roles.length > 1 ? <div className="mt-2"><Badge variant="secondary">shared line: {b.roles.join(' + ')}</Badge></div> : null}
                  {b.qrDataUrl ? <img src={b.qrDataUrl} alt="QR" className="mt-3 w-44 rounded-md bg-white p-2" /> : null}
                </Card>
              </motion.div>
            ))
          : Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}
      </div>
      <Card className="p-4">
        <div className="mb-3 text-sm font-medium">Run now</div>
        <div className="flex flex-wrap gap-2">
          {[['broadcast', 'Stock broadcast'], ['ivr-followup', 'IVR follow-up'], ['invoice-chase', 'Invoice chase'], ['stock-highlights', 'Stock highlights']].map(([k, l]) => (
            <Button key={k} variant="outline" size="sm" onClick={() => act(k, l)}>{l}</Button>
          ))}
        </div>
        {msg ? <div className="mt-3 text-sm text-muted-foreground">{msg}</div> : null}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- simulator
function Simulator() {
  const [bot, setBot] = useState('customer');
  const [from, setFrom] = useState('919810000001');
  const [group, setGroup] = useState('');
  const [body, setBody] = useState('');
  const [media, setMedia] = useState(false);
  const [file, setFile] = useState(null);
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState('');
  const [outbox, setOutbox] = useState([]);
  usePoll(async () => setOutbox(((await api('/api/sim/' + bot + '/outbox')).outbox || []).slice(-40).reverse()), 3000);
  const send = async () => {
    setSending(true); setErr('');
    try {
      const payload = { from, body, isGroup: Boolean(group.trim()), chatName: group.trim(), hasMedia: media };
      if (file) {
        const dataUrl = await new Promise((ok, fail) => { const rd = new FileReader(); rd.onload = () => ok(rd.result); rd.onerror = fail; rd.readAsDataURL(file); });
        payload.mediaBase64 = String(dataUrl).split(',')[1];
        payload.mediaMime = (String(dataUrl).match(/^data:([^;]+);/) || [])[1] || 'image/jpeg';
      }
      await post('/api/sim/' + bot + '/message', payload);
      setBody(''); setMedia(false); setFile(null);
    } catch (e) { setErr(e.message); }
    setSending(false);
  };
  return (
    <div className="space-y-4">
      <Header title="Simulator" sub="Send a message to a bot as someone else. Works only while the bot runs in simulation, never on the live line." />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="space-y-3 p-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1"><Label>Bot</Label>
              <Select className="w-full" value={bot} onChange={(e) => setBot(e.target.value)}>
                <option value="customer">Customer bot</option><option value="purchase">Purchase bot</option><option value="warehouse">Warehouse bot</option><option value="finance">Finance bot</option><option value="helpdesk">Helpdesk bot</option>
              </Select>
            </div>
            <div className="space-y-1"><Label>From number</Label><Input value={from} onChange={(e) => setFrom(e.target.value)} /></div>
            <div className="space-y-1"><Label>Group (blank = direct)</Label><Input value={group} onChange={(e) => setGroup(e.target.value)} /></div>
          </div>
          <div className="space-y-1"><Label>Message</Label><Textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder={'Brake Pad - 5'} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send(); }} /></div>
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={media} onChange={(e) => setMedia(e.target.checked)} />carries an attachment</label>
            <input type="file" accept="image/*" onChange={(e) => setFile(e.target.files[0] || null)} className="text-xs" />
          </div>
          <div className="flex items-center gap-3">
            <Button onClick={send} disabled={sending || (!body.trim() && !file)}>{sending ? <Loader2 className="animate-spin" /> : <Send />}Send to bot</Button>
            <span className="text-xs text-muted-foreground">Ctrl+Enter</span>
            {err ? <span className="text-sm text-bad">{err}</span> : null}
          </div>
        </Card>
        <Card className="flex max-h-[520px] flex-col">
          <div className="border-b px-4 py-3 text-sm font-medium">Bot outbox</div>
          <div className="min-h-0 flex-1 overflow-y-auto scroll-thin p-2">
            <AnimatePresence initial={false}>
              {outbox.length ? outbox.map((m, i) => (
                <motion.div key={(m.id || m.ts) + '|' + i} layout initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} className="rounded-lg px-3 py-2 hover:bg-muted/50">
                  <div className="flex items-center gap-2 text-xs"><span className="font-medium text-info">→ {m.to}</span><span className="text-muted-foreground">{String(m.ts || '').slice(11, 19)}</span></div>
                  <div className="mt-0.5 whitespace-pre-wrap break-words text-sm">{m.text}</div>
                </motion.div>
              )) : <div className="p-6 text-center text-sm text-muted-foreground">Nothing sent yet.</div>}
            </AnimatePresence>
          </div>
        </Card>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- customers & offers
function Engage() {
  const [count, setCount] = useState(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [offer, setOffer] = useState('');
  const [cn, setCn] = useState({ phone: '', number: '', amount: '', reason: '' });
  const [cross, setCross] = useState('');
  const [msg, setMsg] = useState({});
  const say = (k, v) => setMsg((m) => ({ ...m, [k]: v }));
  const loadCount = async () => setCount((await api('/api/customers')).customers.length);
  useEffect(() => {
    loadCount().catch(() => {});
    api('/api/cross-sell').then((cs) => setCross(Object.entries(cs.crossSell || {}).map(([k, v]) => k + ': ' + v.join(', ')).join('\n'))).catch(() => {});
  }, []);
  const run = async (k, fn) => {
    say(k, '…');
    try { say(k, await fn()); } catch (e) { say(k, 'Error: ' + e.message); }
  };
  return (
    <div className="space-y-4">
      <Header title="Customers & offers" sub={count == null ? 'Loading…' : count + ' customer(s) registered for broadcasts'} />
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="space-y-3 p-4">
          <div className="font-medium">Add customer</div>
          <Input placeholder="Name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
          <Input placeholder="919899…" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <Button onClick={() => run('add', async () => { await post('/api/customers', { name: name.trim(), phone: phone.trim() }); setName(''); setPhone(''); await loadCount(); return 'Added.'; })}>Add customer</Button>
          {msg.add ? <div className="text-sm text-muted-foreground">{msg.add}</div> : null}
        </Card>
        <Card className="space-y-3 p-4">
          <div className="font-medium">Broadcast an offer</div>
          <Textarea placeholder="🎉 Special offer: 10% off on all Maruti Genuine Parts this week!" value={offer} onChange={(e) => setOffer(e.target.value)} />
          <Button
            variant="destructive"
            disabled={!offer.trim()}
            onClick={() => {
              if (!confirm(`Send this offer to ALL ${count || ''} customers on WhatsApp?`)) return;
              run('offer', async () => { const r = await post('/api/actions/broadcast-offer', { text: offer.trim() }); return 'Sent to ' + r.sentTo + ' customer(s).'; });
            }}
          >
            <Megaphone />Broadcast to all customers
          </Button>
          {msg.offer ? <div className="text-sm text-muted-foreground">{msg.offer}</div> : null}
        </Card>
        <Card className="space-y-3 p-4">
          <div className="font-medium">Issue & share a credit note</div>
          <Input placeholder="Customer phone" value={cn.phone} onChange={(e) => setCn({ ...cn, phone: e.target.value })} />
          <div className="flex gap-2">
            <Input placeholder="CN number (optional)" value={cn.number} onChange={(e) => setCn({ ...cn, number: e.target.value })} />
            <Input placeholder="Amount Rs." value={cn.amount} onChange={(e) => setCn({ ...cn, amount: e.target.value })} />
          </div>
          <Input placeholder="Reason (e.g. rate difference)" value={cn.reason} onChange={(e) => setCn({ ...cn, reason: e.target.value })} />
          <Button onClick={() => run('cn', async () => { const r = await post('/api/credit-notes', { customerPhone: cn.phone.trim(), cnNumber: cn.number.trim(), amount: parseFloat(cn.amount) || 0, reason: cn.reason.trim() }); setCn({ phone: '', number: '', amount: '', reason: '' }); return 'CN ' + r.creditNote.cnNumber + ' shared on WhatsApp.'; })}>Issue & send on WhatsApp</Button>
          {msg.cn ? <div className="text-sm text-muted-foreground">{msg.cn}</div> : null}
        </Card>
      </div>
      <Card className="space-y-3 p-4">
        <div className="font-medium">Cross-sell map</div>
        <div className="text-xs text-muted-foreground">One per line: Item: Related A, Related B</div>
        <Textarea className="min-h-[140px] font-mono text-xs" value={cross} onChange={(e) => setCross(e.target.value)} />
        <Button
          variant="outline"
          onClick={() =>
            run('cross', async () => {
              const map = {};
              for (const line of cross.split('\n')) {
                const [item, rel] = line.split(':');
                if (item && rel) map[item.trim()] = rel.split(',').map((x) => x.trim()).filter(Boolean);
              }
              await post('/api/cross-sell', { crossSell: map });
              return 'Saved.';
            })
          }
        >
          Save cross-sell map
        </Button>
        {msg.cross ? <span className="ml-3 text-sm text-muted-foreground">{msg.cross}</span> : null}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- orders
function Orders() {
  const [orders, setOrders] = useState(null);
  const [pos, setPos] = useState(null);
  usePoll(async () => {
    setOrders((await api('/api/orders')).orders || []);
    setPos(await api('/api/pos').then((r) => r.pos || []).catch(() => null));
  }, 10000);
  return (
    <div className="space-y-4">
      <Header title="Orders" sub="The bot's own order book (newest 50)." />
      <Card className="overflow-hidden">
        <div className="overflow-x-auto scroll-thin">
          <table className="w-full min-w-[700px] text-sm">
            <thead><tr className="border-b text-xs text-muted-foreground">{['Order', 'SO#', 'Status', 'Customer', 'Lines'].map((h) => <th key={h} className="h-10 px-3 text-left font-medium">{h}</th>)}</tr></thead>
            <tbody>
              {orders === null ? (
                <tr><td colSpan={5} className="p-4"><Skeleton className="h-20" /></td></tr>
              ) : orders.length ? orders.map((x) => (
                <tr key={x.id} className="border-b hover:bg-muted/40">
                  <td className="px-3 py-2.5 font-mono text-xs">{x.id}</td>
                  <td className="px-3 py-2.5">{x.soNumber || '—'}</td>
                  <td className="px-3 py-2.5"><Badge variant="secondary">{x.status}</Badge></td>
                  <td className="px-3 py-2.5">{x.customer}</td>
                  <td className="px-3 py-2.5 text-xs">{(x.lines || []).map((l, i) => <div key={i}>{l.item} × {l.qty} <span className="text-muted-foreground">({l.source})</span></div>)}</td>
                </tr>
              )) : <tr><td colSpan={5} className="p-8 text-center text-muted-foreground">No orders.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
      {pos && pos.length ? (
        <Card className="overflow-hidden">
          <div className="border-b px-4 py-3 text-sm font-medium">Purchase orders</div>
          <div className="overflow-x-auto scroll-thin">
            <table className="w-full min-w-[700px] text-sm">
              <tbody>
                {pos.map((x) => (
                  <tr key={x.id} className="border-b">
                    <td className="px-3 py-2.5 font-mono text-xs">{x.id}</td><td className="px-3 py-2.5">{x.poNumber || '—'}</td><td className="px-3 py-2.5">{x.vendorName}</td>
                    <td className="px-3 py-2.5"><Badge variant="secondary">{x.status}</Badge></td><td className="px-3 py-2.5 text-xs">{(x.lines || []).map((l) => l.item + ' × ' + l.qty).join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- log
function ActivityLog() {
  const [logs, setLogs] = useState(null);
  const [q, setQ] = useState('');
  const [live, setLive] = useState(true);
  usePoll(async () => setLogs((await api('/api/logs')).logs || []), 4000, live);
  const shown = (logs || []).filter((l) => !q || `${l.tag} ${l.msg}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-4">
      <Header title="Activity log" sub="The newest 120 lines of what the bot did." />
      <Card className="overflow-hidden">
        <div className="flex items-center gap-2 border-b p-3">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input className="pl-9" placeholder="Filter the log" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Button variant={live ? 'secondary' : 'outline'} size="sm" onClick={() => setLive((v) => !v)}>{live ? <><Radio className="text-ok" />Live</> : <><Pause />Paused</>}</Button>
        </div>
        <div className="max-h-[calc(100vh-15rem)] overflow-y-auto scroll-thin p-2 font-mono text-xs">
          {logs === null ? <Skeleton className="m-2 h-40" /> : shown.map((l, i) => (
            <div key={l.ts + '|' + i} className="flex gap-3 rounded px-2 py-1 hover:bg-muted/50">
              <span className="shrink-0 text-muted-foreground">{String(l.ts).slice(11, 19)}</span>
              <span className="shrink-0 text-info">[{l.tag}]</span>
              <span className="whitespace-pre-wrap break-words">{l.msg}</span>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

const Header = ({ title, sub }) => (
  <div>
    <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
    {sub ? <p className="text-sm text-muted-foreground">{sub}</p> : null}
  </div>
);
