import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  MessagesSquare, Bot, FlaskConical, Megaphone, ScrollText, Package, Search, ArrowDown, Radio, Pause, ArrowLeft,
  FileText, Image as ImageIcon, Mic, Send, Loader2, Users, X, Sparkles, Hand, UserRound, MessageSquarePlus,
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
];

export default function Console() {
  const [section, setSection] = useState(() => (location.hash || '').slice(1) || 'chats');
  useEffect(() => { history.replaceState(null, '', '#' + section); }, [section]);
  return (
    <div className="mx-auto flex max-w-[1500px] flex-col gap-4 p-4 sm:p-6 lg:flex-row">
      <aside className="lg:w-52 lg:shrink-0">
        <nav className="flex gap-1 overflow-x-auto scroll-thin lg:sticky lg:top-20 lg:flex-col">
          {SECTIONS.map(([k, label, Icon]) => (
            <button
              key={k}
              onClick={() => setSection(k)}
              className={cn(
                'relative flex items-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium transition-colors cursor-pointer',
                section === k ? 'text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              {section === k && <motion.span layoutId="side-pill" className="absolute inset-0 rounded-md bg-card shadow-sm ring-1 ring-border" transition={{ type: 'spring', bounce: 0.15, duration: 0.35 }} />}
              <Icon className="relative h-4 w-4" />
              <span className="relative">{label}</span>
            </button>
          ))}
        </nav>
      </aside>
      <section className="min-w-0 flex-1">
        <motion.div key={section} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.16 }}>
            {section === 'chats' && <Chats />}
            {section === 'bots' && <Bots />}
            {section === 'sim' && <Simulator />}
            {section === 'engage' && <Engage />}
            {section === 'orders' && <Orders />}
            {section === 'log' && <ActivityLog />}
        </motion.div>
      </section>
    </div>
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
  const listSig = useRef('');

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
    <Card className="grid h-[calc(100dvh-7.5rem)] min-h-[520px] grid-cols-1 overflow-hidden lg:grid-cols-[340px_minmax(0,1fr)]">
      {/* list */}
      <div className={cn('flex min-h-0 min-w-0 flex-col lg:border-r', openId && 'hidden lg:flex')}>
        <div className="space-y-2 border-b p-3">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input className="pl-9" placeholder="Search number, name, word" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <Button variant={starting ? 'secondary' : 'outline'} size="icon" onClick={() => setStarting((v) => !v)} title="New chat — message a customer first (you reply by hand; hand it to the bot later)">
              <MessageSquarePlus />
            </Button>
            <Button variant={live ? 'secondary' : 'outline'} size="icon" onClick={() => setLive((v) => !v)} title={live ? 'Live — click to pause' : 'Paused — click to go live'}>
              {live ? <Radio className="text-ok" /> : <Pause />}
            </Button>
          </div>
          {starting ? <NewChat onStarted={(key) => { setStarting(false); setOpenId(key); }} onClose={() => setStarting(false)} /> : null}
          <div className="flex gap-1">
            {[['all', 'All'], ['customers', 'Customers'], ['staff', 'Staff'], ['customerGroups', 'Customer groups']].map(([k, l]) => (
              <button key={k} onClick={() => setWho(k)} className={cn('rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors', who === k ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent')}>{l}</button>
            ))}
            <span className="ml-auto self-center text-xs text-muted-foreground">{shown.length}</span>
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
                className={cn('flex w-full gap-3 border-b border-border/60 px-3 py-2.5 text-left transition-colors cursor-pointer hover:bg-muted/60', openId === c.key && 'bg-muted')}
              >
                <div className={cn('grid h-10 w-10 shrink-0 place-items-center rounded-full text-xs font-semibold', c.role && c.role !== 'customer' ? 'bg-info-bg text-info' : 'bg-muted text-muted-foreground')}>
                  {c.group ? <Users className="h-4 w-4" /> : initials(c.name || c.phone)}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-sm font-medium">{c.name || fmtPhone(c.phone) || c.chatId}</span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">{when(c.at)}</span>
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {c.lastDir === 'out' ? <span className="text-ok">Bot: </span> : null}
                    {c.last || ''}
                  </div>
                  <div className="mt-1 flex items-center gap-1.5">
                    {c.role ? <Badge variant={roleVariant(c.role)} className="px-1.5 py-0 text-[10px]">{c.role}</Badge> : null}
                    {c.groupCustomer ? <span className="truncate text-[10px] text-muted-foreground">{c.groupCustomer}</span> : null}
                    <span className="text-[10px] text-muted-foreground">{c.count} msg</span>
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
          <div className="grid flex-1 place-items-center text-center text-sm text-muted-foreground">
            <div>
              <MessagesSquare className="mx-auto mb-2 h-8 w-8 opacity-40" />
              Pick a chat to read it.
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
      <div className="flex items-center gap-3 border-b px-4 py-3">
        <Button variant="ghost" size="icon" className="lg:hidden" onClick={onBack}><ArrowLeft /></Button>
        <div className={cn('grid h-9 w-9 place-items-center rounded-full text-xs font-semibold', role && role !== 'customer' ? 'bg-info-bg text-info' : 'bg-muted text-muted-foreground')}>{initials(name)}</div>
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{name}</div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            {/* A group has no phone: its id is not a number to show (founder, 7 Nov). */}
            {(chat && chat.group) || /^wag-|@g\.us$/.test(String(id)) ? null : <span>{fmtPhone(chat ? chat.phone : id)}</span>}
            {role ? <Badge variant={roleVariant(role)} className="px-1.5 py-0 text-[10px]">{role}</Badge> : null}
          </div>
        </div>
        {group ? <GroupTakeover id={id} tk={tk} onState={setTk} superAdmin={superAdmin} /> : <TakeoverToggle id={id} tk={tk} onState={setTk} />}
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
          className="absolute inset-0 overflow-y-auto scroll-thin bg-[radial-gradient(var(--border)_1px,transparent_1px)] [background-size:18px_18px] px-3 py-4 sm:px-6"
        >
          {msgs === null ? (
            <div className="space-y-3">{[60, 40, 70, 30, 55].map((w, i) => <Skeleton key={i} className={cn('h-12 rounded-2xl', i % 2 ? 'ml-auto' : '')} style={{ width: w + '%' }} />)}</div>
          ) : msgs.length ? (
            <AnimatePresence initial={false}>
              {msgs.map((m, i) => <Bubble key={msgKey(m, i)} m={m} />)}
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
function TakeoverToggle({ id, tk, onState }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const on = Boolean(tk && tk.on);
  const flip = async () => {
    const by = askAdminName();
    if (!by) return;
    setBusy(true);
    setMsg('');
    try {
      const r = await post('/api/chats/' + encodeURIComponent(id) + '/takeover', { on: !on, by, version: tk ? tk.version : 0 });
      if (r.state) onState(r.state);
      setMsg(on ? HANDOVER_SAYS[r.result] || 'Back with the bot.' : 'You have this chat — the bot is paused.');
    } catch (e) {
      setMsg(/409|conflict/i.test(e.message) ? 'Someone else changed it just now — refreshed.' : e.message);
      api('/api/chats/' + encodeURIComponent(id) + '?limit=1').then((r) => r.takeover && onState(r.takeover)).catch(() => {});
    } finally {
      setBusy(false);
      setTimeout(() => setMsg(''), 6000);
    }
  };
  return (
    <div className="flex items-center gap-2">
      {msg ? <span className="hidden max-w-[260px] truncate text-xs text-muted-foreground md:inline" title={msg}>{msg}</span> : null}
      <Button variant={on ? 'secondary' : 'outline'} size="sm" onClick={flip} disabled={busy || !tk} title={on ? 'Hand this chat back to the bot' : 'Take this chat over — the bot stops replying to it'}>
        {busy ? <Loader2 className="animate-spin" /> : on ? <Bot /> : <Hand />}
        {on ? 'Hand back to bot' : 'Take over'}
      </Button>
    </div>
  );
}
// A GROUP IS THE SUPER ADMIN'S (founder, 2 Nov): AI off for 24 hours, or permanently
// until handed back. A normal admin sees the state and no control.
function GroupTakeover({ id, tk, onState, superAdmin }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  if (!superAdmin) return <span className="hidden text-xs text-muted-foreground md:inline" title="Sign in as Super Admin on the Dashboard to control AI in this group">AI control: Super Admin only</span>;
  const on = Boolean(tk && tk.on);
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
  const forever = (said) => {
    if (window.confirm('Turn the AI off in this group permanently? It stays off until the Super Admin hands it back.')) send({ on: true, duration: 'permanent' }, said);
  };
  const day = (said) => send({ on: true, duration: '24h' }, said);
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {msg ? <span className="hidden max-w-[220px] truncate text-xs text-muted-foreground md:inline" title={msg}>{msg}</span> : null}
      {on ? (
        <>
          <Button variant="outline" size="sm" disabled={busy || !tk} onClick={() => (tk.until ? forever('AI is off permanently in this group.') : day('AI is off for the next 24 hours.'))}>
            {tk.until ? 'Make permanent' : 'Change to 24 hours'}
          </Button>
          <Button variant="secondary" size="sm" disabled={busy || !tk} onClick={() => send({ on: false })}>
            {busy ? <Loader2 className="animate-spin" /> : <Bot />}Hand back to bot
          </Button>
        </>
      ) : (
        <>
          <Button variant="outline" size="sm" disabled={busy || !tk} onClick={() => day('AI is off for 24 hours in this group.')}>
            {busy ? <Loader2 className="animate-spin" /> : <Hand />}AI off 24 hours
          </Button>
          <Button variant="outline" size="sm" disabled={busy || !tk} onClick={() => forever('AI is off permanently in this group.')}>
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
        <span>· {tk.by || 'admin'} since {when(tk.since || tk.at)}{tk.group ? (tk.until ? ` · back to the bot ${when(tk.until)}` : ' · permanent, until handed back') : ' — you reply to this customer'}</span>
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
function AdminComposer({ id, onSent }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const send = async () => {
    const t = text.trim();
    if (!t || busy) return;
    const by = askAdminName();
    if (!by) return;
    setBusy(true);
    setErr('');
    setOk('');
    try {
      const r = await post('/api/chats/' + encodeURIComponent(id) + '/send', { text: t, by });
      setText('');
      setOk('Sent ✓');
      setTimeout(() => setOk(''), 3000);
      onSent(r.state);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="border-t bg-card px-3 py-2.5">
      {err ? <div className="mb-1.5 text-xs text-bad">Not sent — {err}</div> : null}
      <div className="flex items-end gap-2">
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          rows={2}
          placeholder="Reply as Cartrends (sent from the bot’s WhatsApp number)…"
          className="min-h-[44px] flex-1 resize-none"
        />
        <Button onClick={send} disabled={busy || !text.trim()}>{busy ? <Loader2 className="animate-spin" /> : <Send />}Send</Button>
      </div>
      <div className="mt-1 text-[10px] text-muted-foreground">{ok || `Enter to send · Shift+Enter for a new line · as ${adminName() || 'you'}`}</div>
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

function Bubble({ m }) {
  if (m.dir === 'note')
    return (
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="my-3 text-center">
        <span className="rounded-full bg-wait-bg px-3 py-1 text-[11px] text-wait">{m.text} · {when(m.at)}</span>
      </motion.div>
    );
  const out = m.dir === 'out';
  const src = m.mediaUrl || '';
  const isVideo = m.kind === 'file' && (m.type === 'video' || /^video\//.test(String(m.mime || '')));
  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, y: 8, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.2 }}
      className={cn('my-1.5 flex', out ? 'justify-end' : 'justify-start')}
    >
      <div
        className={cn(
          'max-w-[85%] rounded-2xl px-3.5 py-2 text-sm shadow-sm sm:max-w-[70%]',
          out ? cn('rounded-br-md bg-bubble-out', m.sender === 'admin' && 'ring-1 ring-wait/60') : 'rounded-bl-md border bg-bubble-in',
        )}
      >
        {!out && m.group ? <GroupSender m={m} /> : null}
        {src && m.kind === 'photo' ? (
          <a href={src} target="_blank" rel="noreferrer"><img src={src} loading="lazy" alt="" className="mb-1.5 max-h-72 rounded-lg" /></a>
        ) : src && m.kind === 'voice' ? (
          <audio controls preload="none" src={src} className="mb-1.5 w-60 max-w-full" />
        ) : src && isVideo ? (
          <video controls preload="none" src={src} className="mb-1.5 max-h-72 max-w-full rounded-lg" />
        ) : src ? (
          <a href={src} target="_blank" rel="noreferrer" className="mb-1.5 flex items-center gap-2 rounded-lg border bg-background/60 px-3 py-2 text-xs hover:bg-background"><FileText className="h-4 w-4" />Open the file</a>
        ) : ['photo', 'voice', 'file'].includes(m.kind) ? (
          <div className="mb-1.5 rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">File not saved — it came before all files were kept</div>
        ) : null}
        {m.text ? <div className="whitespace-pre-wrap break-words">{m.text}</div> : null}
        <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-muted-foreground">
          {m.kind === 'photo' ? <ImageIcon className="h-3 w-3" /> : m.kind === 'voice' ? <Mic className="h-3 w-3" /> : null}
          {out ? (m.sender === 'admin' ? 'Admin' + (m.admin ? ' · ' + m.admin : '') : 'Bot') : 'They'} · {when(m.at)}
        </div>
      </div>
    </motion.div>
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
