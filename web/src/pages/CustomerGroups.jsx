import { useEffect, useMemo, useState } from 'react';
import { Plus, X, Save, Search, Loader2, UserMinus, Users, RefreshCw, Crown, MessageCircle, CalendarPlus, Activity, Moon, Link2, Unlink, ArrowUpRight, Settings2, LayoutList, ListOrdered, GripVertical, ChevronsUp, CheckCircle2, Clock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/table';
import { cn, fmtPhone, ymd } from '@/lib/utils';
import { isSuperAdmin } from '@/lib/dashboard.jsx';

// CUSTOMER GROUPS (founder, 19 Nov): who joins every new customer's group, and people added to or removed from any
// group the group number is in (core/groupMembers).
// REDESIGN (founder, 3 Dec): live numbers on top — every group, groups made in a chosen stretch (today, 7 days, this
// month, or from a date to now), and groups where someone wrote or no one wrote today / this week / this month. A
// number lists its groups; a group opens with its activity, customer and members. The new-group settings sit on
// their own tab.
export default function CustomerGroups({ dashKey }) {
  const [tab, setTab] = useState('groups');
  const req = async (url, opts = {}) => {
    const r = await fetch(url, { ...opts, credentials: 'same-origin', headers: { ...(dashKey ? { 'x-dashboard-key': dashKey } : {}), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || j.why || 'HTTP ' + r.status);
    return j;
  };
  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-md border bg-background p-0.5" role="tablist" aria-label="Customer groups">
        {/* The Queue tab is gone (founder, 17 Dec: 'delete all the queue tab on dashboard for group'; automatic groups are off). */}
        {[['groups', 'Groups', LayoutList], ['defaults', 'New group settings', Settings2]].map(([k, l, I]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cn('inline-flex items-center gap-1.5 rounded-[4px] px-3 py-1 text-xs font-medium transition-colors duration-150 cursor-pointer', tab === k ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground')}>
            <I className="h-3.5 w-3.5" />{l}
          </button>
        ))}
      </div>
      {tab === 'groups' ? <Groups req={req} /> : <div className="max-w-2xl"><Defaults req={req} /></div>}
    </div>
  );
}

function Defaults({ req }) {
  const [saved, setSaved] = useState(null);
  const [d, setD] = useState(null);
  const [agents, setAgents] = useState([]);
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => { req('/api/customer-groups/defaults').then((j) => { setSaved(j.defaults); setD(JSON.parse(JSON.stringify(j.defaults))); setAgents(j.agents || []); }).catch((e) => setErr(e.message)); }, []);
  const [pick, setPick] = useState('');
  const dirty = useMemo(() => saved && d && JSON.stringify({ m: saved.members, a: saved.addAgent, s: saved.byState || {} }) !== JSON.stringify({ m: d.members, a: d.addAgent, s: d.byState || {} }), [saved, d]);
  // People added only for a customer in that state (founder, 4 Dec).
  const addTo = (st, p, n) => {
    const t = String(p).replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(t)) return setErr('Enter a 10-digit mobile number.');
    setErr('');
    setD((x) => ({ ...x, byState: { ...(x.byState || {}), [st]: { ...((x.byState || {})[st] || {}), ['91' + t]: n || (agents.find((a) => a.phone.endsWith(t)) || {}).name || '+91' + t } } }));
  };
  const dropFrom = (st, p) => setD((x) => { const s = { ...(x.byState || {}) }; const m = { ...(s[st] || {}) }; delete m[p]; if (Object.keys(m).length) s[st] = m; else delete s[st]; return { ...x, byState: s }; });
  const add = (p, n) => {
    const t = String(p).replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(t)) return setErr('Enter a 10-digit mobile number.');
    setErr('');
    setD((x) => ({ ...x, members: { ...x.members, ['91' + t]: n || (agents.find((a) => a.phone.endsWith(t)) || {}).name || '+91' + t } }));
    setPhone(''); setName('');
  };
  const save = async () => {
    setBusy(true); setErr(''); setMsg('');
    try {
      const j = await req('/api/customer-groups/defaults', { method: 'PUT', body: JSON.stringify({ members: d.members, addAgent: d.addAgent, byState: d.byState || {} }) });
      setSaved(j.defaults); setD(JSON.parse(JSON.stringify(j.defaults)));
      setMsg('Saved — every new customer group gets these people from now.' + (j.leftOut ? ' Left out (never in groups): ' + j.leftOut.map(fmtPhone).join(', ') : ''));
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  return (
    <Card className="h-fit overflow-hidden">
      <div className="border-b p-4">
        <div className="font-semibold">Who joins a new customer's group</div>
        <div className="mt-1 text-sm text-muted-foreground">When a customer's account is opened, the bot makes "Firm X Cartrends" with these people. The customer and their contact numbers always join.</div>
      </div>
      {!d ? <div className="p-4"><Skeleton className="h-24 w-full" /></div> : (
        <div className="space-y-4 p-4">
          <div className="flex flex-wrap gap-1.5">
            {Object.keys(d.members).length ? Object.entries(d.members).map(([p, n]) => (
              <span key={p} className="inline-flex items-center gap-1 rounded-full border bg-ok-bg px-2.5 py-1 text-xs text-ok">
                <b className="font-medium">{n}</b><span className="opacity-70">{fmtPhone(p)}</span>
                <button type="button" className="ml-0.5 opacity-60 hover:opacity-100" title="Remove" onClick={() => setD((x) => { const m = { ...x.members }; delete m[p]; return { ...x, members: m }; })}><X className="h-3 w-3" /></button>
              </span>
            )) : <span className="text-xs text-muted-foreground">Nobody — only the customer (and their agent, if ticked).</span>}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Input className="h-8 w-36 text-xs" placeholder="Mobile" value={phone} onChange={(e) => setPhone(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add(phone, name)} />
            <Input className="h-8 w-32 text-xs" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add(phone, name)} />
            <Button size="sm" variant="outline" className="h-8" onClick={() => add(phone, name)}><Plus />Add</Button>
            {agents.length ? (
              <Select className="h-8 w-40 text-xs" defaultValue="" onChange={(e) => { const a = agents.find((x) => x.phone === e.target.value); if (a) add(a.phone, a.name); e.target.value = ''; }}>
                <option value="" disabled>or a sales agent…</option>
                {agents.map((a) => <option key={a.phone} value={a.phone}>{a.name}</option>)}
              </Select>
            ) : null}
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={d.addAgent} onChange={(e) => setD((x) => ({ ...x, addAgent: e.target.checked }))} />
            Also add the customer's own sales agent (as the portal maps them)
          </label>
          <div className="space-y-2 border-t pt-3">
            <div className="text-sm font-medium">By state <span className="font-normal text-muted-foreground">— also added when the customer is in that state</span></div>
            {Object.entries(d.byState || {}).map(([st, m]) => <StateRow key={st} st={st} m={m} agents={agents} addTo={addTo} dropFrom={dropFrom} />)}
            {pick && !(d.byState || {})[pick] ? <StateRow st={pick} m={{}} agents={agents} addTo={(s, p, n) => { addTo(s, p, n); setPick(''); }} dropFrom={dropFrom} onCancel={() => setPick('')} /> : null}
            <Select className="h-8 w-52 text-xs" value="" onChange={(e) => setPick(e.target.value)}>
              <option value="" disabled>+ Add people for a state…</option>
              {(d.states || []).filter((s) => !(d.byState || {})[s]).map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </div>
          {d.fromEnv && !dirty ? <div className="text-xs text-muted-foreground">Now from the server settings — saving here takes over.</div> : null}
          {err ? <div className="rounded-md bg-bad-bg px-3 py-2 text-sm text-bad">{err}</div> : null}
          {msg && !dirty ? <div className="rounded-md bg-ok-bg px-3 py-2 text-sm text-ok">{msg}</div> : null}
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" disabled={!dirty || busy} onClick={() => setD(JSON.parse(JSON.stringify(saved)))}>Discard</Button>
            <Button size="sm" disabled={!dirty || busy} onClick={save}>{busy ? <Loader2 className="animate-spin" /> : <Save />}Save</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function StateRow({ st, m, agents, addTo, dropFrom, onCancel }) {
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const go = (p, n) => { addTo(st, p, n); setPhone(''); setName(''); };
  return (
    <div className="rounded-md border p-2.5">
      <div className="mb-1.5 flex items-center justify-between">
        <b className="text-xs font-semibold">{st}</b>
        {onCancel ? <button type="button" className="text-xs text-muted-foreground hover:underline" onClick={onCancel}>Cancel</button> : null}
      </div>
      <div className="mb-1.5 flex flex-wrap gap-1.5">
        {Object.keys(m).length ? Object.entries(m).map(([p, n]) => (
          <span key={p} className="inline-flex items-center gap-1 rounded-full border bg-ok-bg px-2.5 py-1 text-xs text-ok">
            <b className="font-medium">{n}</b><span className="opacity-70">{fmtPhone(p)}</span>
            <button type="button" className="ml-0.5 opacity-60 hover:opacity-100" title="Remove" onClick={() => dropFrom(st, p)}><X className="h-3 w-3" /></button>
          </span>
        )) : <span className="text-xs text-muted-foreground">Nobody yet — add someone below.</span>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Input className="h-8 w-36 text-xs" placeholder="Mobile" value={phone} onChange={(e) => setPhone(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go(phone, name)} />
        <Input className="h-8 w-32 text-xs" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go(phone, name)} />
        <Button size="sm" variant="outline" className="h-8" onClick={() => go(phone, name)}><Plus />Add</Button>
        {agents.length ? (
          <Select className="h-8 w-40 text-xs" defaultValue="" onChange={(e) => { const a = agents.find((x) => x.phone === e.target.value); if (a) go(a.phone, a.name); e.target.value = ''; }}>
            <option value="" disabled>or a sales agent…</option>
            {agents.map((a) => <option key={a.phone} value={a.phone}>{a.name}</option>)}
          </Select>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- the groups, live
const DAY = 86400000;
const midnight = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const MADE = [['today', 'Today'], ['7d', '7 days'], ['month', 'This month'], ['custom', 'From date']];
const ACT = [['today', 'Today'], ['week', 'This week'], ['month', 'This month']];
const madeStart = (k, from) => {
  const t = midnight();
  if (k === '7d') return new Date(+t - 6 * DAY);
  if (k === 'month') return new Date(t.getFullYear(), t.getMonth(), 1);
  if (k === 'custom') return from ? new Date(from + 'T00:00:00') : t;
  return t;
};
// The week starts on Monday.
const actStart = (k) => {
  const t = midnight();
  if (k === 'week') return new Date(+t - ((t.getDay() + 6) % 7) * DAY);
  if (k === 'month') return new Date(t.getFullYear(), t.getMonth(), 1);
  return t;
};
const shortDate = (d) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const clock = (d) => new Date(d).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
const ago = (ms) => {
  if (!ms) return '';
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (ms >= +midnight()) return Math.floor(s / 3600) + ' h ago';
  if (ms >= +midnight() - DAY) return 'yesterday';
  if (s < 7 * 86400) return Math.ceil(s / 86400) + ' days ago';
  return shortDate(ms);
};
const msgsSince = (days, from) => {
  const f = ymd(from);
  let n = 0;
  for (const [d, c] of Object.entries(days || {})) if (d >= f) n += c;
  return n;
};

function Segmented({ label, value, options, onChange, children }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-faint">{label}</span>
      <div className="inline-flex rounded-md border bg-background p-0.5" role="radiogroup" aria-label={label}>
        {options.map(([k, l]) => (
          <button key={k} type="button" role="radio" aria-checked={value === k} onClick={() => onChange(k)} className={cn('rounded-[4px] px-2.5 py-1 text-xs font-medium transition-colors duration-150 cursor-pointer', value === k ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground')}>{l}</button>
        ))}
      </div>
      {children}
    </div>
  );
}

// One live number. A click lists its groups.
function Stat({ label, n, sub, Icon, tone, on, onClick }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className={cn('group relative min-w-0 rounded-lg border bg-card p-4 text-left transition-colors duration-200 cursor-pointer hover:border-input focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', on && 'border-primary ring-1 ring-primary')}>
      <span className={cn('absolute inset-x-0 top-0 h-[2px] origin-left rounded-t-lg bg-primary transition-transform duration-200', on ? 'scale-x-100' : 'scale-x-0 group-hover:scale-x-100')} aria-hidden />
      <span className="flex items-start justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-charcoal group-hover:text-foreground">
          <span className={cn('grid h-6 w-6 shrink-0 place-items-center rounded-md', tone)}><Icon className="h-3.5 w-3.5" /></span>
          <span className="truncate">{label}</span>
        </span>
        <ArrowUpRight className={cn('h-3.5 w-3.5 shrink-0 text-faint transition-all duration-200', on ? 'text-primary opacity-100' : 'opacity-0 group-hover:opacity-100 group-hover:text-primary')} />
      </span>
      <span className="num mt-3 block text-[28px] font-semibold leading-none tracking-[-0.02em]">{n == null ? '…' : n.toLocaleString('en-IN')}</span>
      <span className="mt-2 block truncate text-[12px] text-muted-foreground">{sub}</span>
    </button>
  );
}

// The last 14 days, a bar a day: how many messages people wrote.
function Bars({ days }) {
  const list = Array.from({ length: 14 }, (_, i) => { const d = new Date(+midnight() - (13 - i) * DAY); return [d, (days || {})[ymd(d)] || 0]; });
  const max = Math.max(1, ...list.map((x) => x[1]));
  return (
    <div>
      <div className="flex h-14 items-end gap-[3px]">
        {list.map(([d, n]) => (
          <div key={+d} className="group/b relative flex-1" title={`${shortDate(d)}: ${n} message${n === 1 ? '' : 's'}`}>
            <div className={cn('w-full rounded-[2px]', n ? 'bg-primary' : 'bg-muted')} style={{ height: n ? Math.max(4, Math.round((n / max) * 56)) : 4 }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10.5px] text-faint"><span>{shortDate(list[0][0])}</span><span>Today</span></div>
    </div>
  );
}

function Groups({ req }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [busyLoad, setBusyLoad] = useState(false);
  const [made, setMade] = useState('today');
  const [from, setFrom] = useState(() => ymd(new Date(+midnight() - 6 * DAY)));
  const [act, setAct] = useState('today');
  const [view, setView] = useState('all');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('recent');
  const [open, setOpen] = useState(null);
  const [g, setG] = useState(null);
  const [phone, setPhone] = useState('');
  const [acc, setAcc] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [, tick] = useState(0);

  const load = async (fresh) => {
    if (fresh) setBusyLoad(true);
    try { setData(await req('/api/customer-groups' + (fresh ? '?fresh=1' : ''))); setErr(''); } catch (e) { setErr(e.message); }
    setBusyLoad(false);
  };
  // Live: read again every minute (the server reads WhatsApp at most once a minute); the "ago" times move every 20 s.
  useEffect(() => {
    load(false);
    const t = setInterval(() => load(false), 60000);
    const t2 = setInterval(() => tick((x) => x + 1), 20000);
    return () => { clearInterval(t); clearInterval(t2); };
  }, []);

  const all = (data && data.groups) || [];
  const mFrom = madeStart(made, from);
  const aFrom = actStart(act);
  const madeLabel = made === 'custom' ? 'since ' + shortDate(mFrom) : MADE.find((x) => x[0] === made)[1].toLowerCase();
  const actLabel = ACT.find((x) => x[0] === act)[1].toLowerCase();
  const isMade = (x) => x.createdAt && x.createdAt >= +mFrom;
  const isActive = (x) => x.personAt && x.personAt >= +aFrom;
  const counts = useMemo(() => ({
    all: all.length,
    made: all.filter(isMade).length,
    active: all.filter(isActive).length,
    quiet: all.filter((x) => !isActive(x)).length,
    linked: all.filter((x) => x.customer).length,
  }), [data, made, from, act]);

  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    let r = all.filter((x) => (view === 'made' ? isMade(x) : view === 'active' ? isActive(x) : view === 'quiet' ? !isActive(x) : view === 'unlinked' ? !x.customer : true));
    if (t) r = r.filter((x) => [x.name, x.customer, x.id].join(' ').toLowerCase().includes(t));
    const by = sort === 'name' ? (a, b) => String(a.name).localeCompare(String(b.name))
      : sort === 'new' ? (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
      : sort === 'msgs' ? (a, b) => msgsSince(b.days, aFrom) - msgsSince(a.days, aFrom) || (b.personAt || 0) - (a.personAt || 0)
      : view === 'made' ? (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
      : view === 'quiet' ? (a, b) => (a.personAt || 0) - (b.personAt || 0)
      : (a, b) => (b.personAt || 0) - (a.personAt || 0);
    return [...r].sort(by);
  }, [data, view, q, sort, made, from, act]);

  const sup = isSuperAdmin();
  const row = open ? all.find((x) => x.id === open) : null;
  const openGroup = async (id) => {
    setOpen(id); setG(null); setErr(''); setMsg(''); setPhone(''); setAcc('');
    try { setG(await req(`/api/customer-groups/${id}/members`)); } catch (e) { setErr(e.message); }
  };
  const addOne = async () => {
    setBusy('add'); setErr(''); setMsg('');
    try { const j = await req(`/api/customer-groups/${open}/members`, { method: 'POST', body: JSON.stringify({ phone }) }); setG(j); setMsg(fmtPhone(phone) + ' added.'); setPhone(''); } catch (e) { setErr(e.message); }
    setBusy('');
  };
  // This group is that customer (founder, 24 Nov).
  const linkTo = async () => {
    setBusy('link'); setErr(''); setMsg('');
    try { const j = await req(`/api/customer-groups/${open}/customer`, { method: 'POST', body: JSON.stringify({ accountId: acc }) }); setG(j); setMsg(`Linked to ${j.customer.name} (account ${j.customer.accountId}).`); setAcc(''); load(true); } catch (e) { setErr(e.message); }
    setBusy('');
  };
  const removeOne = async (m) => {
    if (!confirm(`Remove ${m.name} (${fmtPhone(m.phone)}) from ${g.name}?`)) return;
    setBusy(m.phone); setErr(''); setMsg('');
    try { const j = await req(`/api/customer-groups/${open}/members/${m.phone}`, { method: 'DELETE' }); setG(j); setMsg(m.name + ' removed.'); } catch (e) { setErr(e.message); }
    setBusy('');
  };
  const pick = (v) => { setView((x) => (x === v && v !== 'all' ? 'all' : v)); };
  const logSince = data && data.logSince;
  const partial = logSince && +aFrom < logSince;
  const CHIPS = [['all', 'All', counts.all], ['made', 'Made ' + madeLabel, counts.made], ['active', 'Active ' + actLabel, counts.active], ['quiet', 'Quiet ' + actLabel, counts.quiet], ['unlinked', 'Not linked', counts.all - counts.linked]];

  return (
    <div className="space-y-4">
      {/* live bar + the two stretches */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg border bg-muted/40 px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <Segmented label="Made" value={made} options={MADE} onChange={(k) => { setMade(k); setView('made'); }}>
            {made === 'custom' ? <Input type="date" className="h-8 w-[150px] text-xs" value={from} max={ymd(new Date())} onChange={(e) => e.target.value && setFrom(e.target.value)} aria-label="From date" /> : null}
          </Segmented>
          <Segmented label="Activity" value={act} options={ACT} onChange={(k) => { setAct(k); if (view !== 'active' && view !== 'quiet') setView('active'); }} />
        </div>
        <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
          <span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-50" /><span className="relative inline-flex h-2 w-2 rounded-full bg-primary" /></span>
          <span>Live{data ? ' · updated ' + clock(data.at) : ''}</span>
          <Button variant="ghost" size="sm" className="h-7" onClick={() => { load(true); if (open) openGroup(open); }} title="Read WhatsApp again now">{busyLoad ? <Loader2 className="animate-spin" /> : <RefreshCw />}Refresh</Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="All groups" n={data ? counts.all : null} sub={data ? `${counts.linked.toLocaleString('en-IN')} linked to a customer` : 'Reading WhatsApp…'} Icon={Users} tone="bg-muted text-charcoal" on={view === 'all'} onClick={() => pick('all')} />
        <Stat label="Made" n={data ? counts.made : null} sub={madeLabel === 'today' ? 'today, since midnight' : madeLabel === '7 days' ? 'in the last 7 days' : madeLabel} Icon={CalendarPlus} tone="bg-info-bg text-info" on={view === 'made'} onClick={() => pick('made')} />
        <Stat label="Active" n={data ? counts.active : null} sub={`someone wrote · ${actLabel}`} Icon={Activity} tone="bg-ok-bg text-ok" on={view === 'active'} onClick={() => pick('active')} />
        <Stat label="Quiet" n={data ? counts.quiet : null} sub={`no one wrote · ${actLabel}`} Icon={Moon} tone="bg-wait-bg text-wait" on={view === 'quiet'} onClick={() => pick('quiet')} />
      </div>
      {partial ? <div className="-mt-1 text-[11.5px] text-faint">Messages in groups are counted from {shortDate(logSince)}; before that only each group's last WhatsApp message is known.</div> : null}

      {err && !open ? <div className="rounded-md bg-bad-bg px-3 py-2 text-sm text-bad">{err}</div> : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        {/* the list */}
        <Card className="flex min-h-0 flex-col overflow-hidden">
          <div className="space-y-2.5 border-b p-3">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input className="pl-9 pr-8" placeholder="Search group, customer or number…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search groups" />
                {q ? <button type="button" aria-label="Clear search" onClick={() => setQ('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-muted-foreground hover:text-foreground cursor-pointer"><X className="h-3.5 w-3.5" /></button> : null}
              </div>
              <Select className="h-9 w-[150px] text-xs" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
                <option value="recent">{view === 'quiet' ? 'Longest quiet' : view === 'made' ? 'Just made' : 'Latest message'}</option>
                <option value="msgs">Most messages</option>
                <option value="new">Newest made</option>
                <option value="name">Name A–Z</option>
              </Select>
            </div>
            <div className="flex items-center gap-1.5 overflow-x-auto scroll-thin">
              {CHIPS.map(([k, l, n]) => (
                <button key={k} type="button" onClick={() => setView(k)} aria-pressed={view === k} className={cn('shrink-0 rounded-full px-3 py-1 text-[12px] font-medium transition-colors duration-150 cursor-pointer', view === k ? 'bg-primary-soft text-primary' : 'bg-muted text-muted-foreground hover:text-foreground')}>
                  {l} <span className="num opacity-70">{data ? n : ''}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="h-[calc(100vh-220px)] min-h-[320px] max-h-[760px] overflow-y-auto scroll-list" tabIndex={0} aria-label="Groups list">
            {!data ? <div className="space-y-3 p-3">{Array.from({ length: 7 }).map((_, i) => <div key={i} className="flex gap-3"><Skeleton className="h-9 w-9 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className="h-3 w-2/3" /><Skeleton className="h-3 w-1/2" /></div></div>)}</div>
              : rows.length ? rows.map((x) => {
                const on = isActive(x);
                const n = msgsSince(x.days, aFrom);
                return (
                  <button key={x.id} type="button" onClick={() => openGroup(x.id)} aria-current={open === x.id ? 'true' : undefined} className={cn('group flex w-full items-center gap-3 border-b border-border/70 px-3 py-2.5 text-left transition-colors duration-150 cursor-pointer hover:bg-accent', open === x.id && 'bg-accent')}>
                    <span className={cn('relative grid h-9 w-9 shrink-0 place-items-center rounded-full', on ? 'bg-ok-bg text-ok' : 'bg-muted text-muted-foreground')}>
                      <Users className="h-4 w-4" />
                      {isMade(x) ? <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-card bg-info" title="Made in the chosen stretch" /> : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-[13.5px] font-medium">{x.name}</span>
                        <span className={cn('num shrink-0 text-[11.5px]', on ? 'text-ok' : 'text-muted-foreground')}>{view === 'made' || sort === 'new' ? (x.createdAt ? 'made ' + ago(x.createdAt) : '') : x.personAt ? ago(x.personAt) : 'no message'}</span>
                      </span>
                      <span className="mt-0.5 flex items-center gap-1.5 text-[12px] text-muted-foreground">
                        {x.customer ? <span className="truncate">{x.customer}</span> : <span className="shrink-0 text-wait">Not linked</span>}
                        <span className="shrink-0 text-faint">· {x.members}</span>
                        {n ? <span className="num ml-auto shrink-0 text-[11px] text-faint">{n} msg{n === 1 ? '' : 's'} {act === 'today' ? 'today' : act === 'week' ? 'this week' : 'this month'}</span> : null}
                        {!/admin|creator/i.test(x.botRank || '') ? <Badge variant="secondary" className={cn('shrink-0 px-1.5 py-0 text-[10px]', !n && 'ml-auto')} title="The group number is not an admin here">view only</Badge> : null}
                      </span>
                    </span>
                  </button>
                );
              }) : <div className="p-10 text-center text-sm text-muted-foreground">{q ? 'No group matches.' : view === 'made' ? 'No group made ' + madeLabel + '.' : view === 'active' ? 'No one wrote in any group ' + actLabel + '.' : 'Nothing here.'}</div>}
          </div>
          {data ? <div className="border-t px-3 py-2 text-[11.5px] text-faint">{rows.length.toLocaleString('en-IN')} of {counts.all.toLocaleString('en-IN')} groups{rows.length > 12 ? ' · scroll the list for more' : ''}</div> : null}
        </Card>

        {/* one group */}
        <Card className="h-fit overflow-hidden">
          {!open ? (
            <div className="flex min-h-[360px] flex-col items-center justify-center gap-2 p-8 text-center text-sm text-muted-foreground">
              <span className="grid h-12 w-12 place-items-center rounded-full bg-primary-soft text-primary"><Users className="h-5 w-5" /></span>
              <span className="font-medium text-foreground">Pick a group</span>
              <span className="max-w-xs text-[12.5px]">See who writes there, which customer it is, and add or remove people.</span>
            </div>
          ) : (
            <div>
              <div className="flex items-start justify-between gap-3 border-b p-4">
                <div className="min-w-0">
                  <div className="truncate text-[15px] font-semibold">{(g && g.name) || (row && row.name)}</div>
                  <div className="mt-0.5 truncate text-[12.5px] text-muted-foreground">{row && row.customer ? row.customer : 'Not linked to a customer'}{g ? ' · ' + g.members.length + ' members' : ''}</div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button size="sm" variant="outline" className="h-8" onClick={() => { window.location.href = '/?chat=' + encodeURIComponent(`wag-${open}@whapi`); }} title="Read this group's chat in the console"><MessageCircle />Open chat</Button>
                  <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => { setOpen(null); setG(null); setMsg(''); }} aria-label="Close"><X /></Button>
                </div>
              </div>
              {msg ? <div className="border-b bg-ok-bg px-4 py-2 text-sm text-ok">{msg}</div> : null}
              {err ? <div className="border-b bg-bad-bg px-4 py-2 text-sm text-bad">{err}</div> : null}
              {row ? (
                <div className="grid grid-cols-3 divide-x border-b">
                  {[
                    ['Last message', row.personAt ? ago(row.personAt) : '—', row.personAt ? (row.personBy ? 'by ' + row.personBy : shortDate(row.personAt) + ', ' + clock(row.personAt)) : 'no one has written'],
                    ['Messages', String(msgsSince(row.days, aFrom)), actLabel],
                    ['Made', row.createdAt ? shortDate(row.createdAt) : '—', row.createdAt ? new Date(row.createdAt).getFullYear() + ', ' + clock(row.createdAt) : ''],
                  ].map(([l, v, s]) => (
                    <div key={l} className="min-w-0 px-4 py-3">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">{l}</div>
                      <div className="num mt-1 truncate text-[17px] font-semibold leading-tight">{v}</div>
                      <div className="truncate text-[11.5px] text-muted-foreground">{s}</div>
                    </div>
                  ))}
                </div>
              ) : null}
              {row ? <div className="border-b px-4 py-3"><div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-faint">Messages by people, last 14 days</div><Bars days={row.days} /></div> : null}
              {!g ? <div className="p-4"><Skeleton className="h-40 w-full" /></div> : (
                <div className="space-y-4 p-4">
                  <div className="rounded-md border bg-muted/40 p-3">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-faint">{g.customer ? <Link2 className="h-3.5 w-3.5" /> : <Unlink className="h-3.5 w-3.5" />}Customer</div>
                    <div className="mt-1 text-sm">{g.customer ? <><b>{g.customer.name}</b> <span className="text-muted-foreground">· account {g.customer.accountId}</span></> : <span className="text-wait">Not linked — the bot does not know which customer this group is.</span>}</div>
                    <div className="mt-2 flex items-center gap-1.5">
                      <Input className="h-8 w-40 text-xs" placeholder="Account no." value={acc} onChange={(e) => setAcc(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && acc && linkTo()} />
                      <Button size="sm" variant="outline" className="h-8" disabled={!acc || busy === 'link'} onClick={linkTo}>{busy === 'link' ? <Loader2 className="animate-spin" /> : null}{g.customer ? 'Change customer' : 'Link to customer'}</Button>
                    </div>
                  </div>
                  <div>
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Members · {g.members.length}</div>
                    </div>
                    {/* ADD AND REMOVE (founder, 3 Dec): the Super Admin only. Tried in every group, as the bot always did —
                        WhatsApp says yes or no (a group can let any member add; removing needs admin), and its answer shows here. */}
                    {/* Adding: every admin (founder, 15 Dec: "make admin also able to add number in any group"). Removing stays Super Admin. */}
                    {(
                      <>
                        {!sup ? <div className="mb-2 text-[11.5px] text-muted-foreground">Removing people is for the Super Admin.</div> : null}
                        {!g.botAdmin ? <div className="mb-2 text-[11.5px] text-muted-foreground">The bot's number is not an admin here: adding works if the group lets members add people; removing needs admin.</div> : null}
                        <div className="mb-2 flex items-center gap-1.5">
                          <Input className="h-8 w-44 text-xs" placeholder="Mobile to add" value={phone} onChange={(e) => setPhone(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && phone && addOne()} />
                          <Button size="sm" className="h-8" disabled={!phone || busy === 'add'} onClick={addOne}>{busy === 'add' ? <Loader2 className="animate-spin" /> : <Plus />}Add to group</Button>
                        </div>
                      </>
                    )}
                    <div className="max-h-[320px] divide-y overflow-y-auto rounded-md border scroll-thin">
                      {g.members.map((m) => (
                        <div key={m.phone} className="flex items-center justify-between gap-2 px-3 py-2">
                          <span className="min-w-0">
                            <span className="block truncate text-sm">{m.name}{m.self ? ' (bot)' : ''}</span>
                            <span className="block text-xs text-muted-foreground">{fmtPhone(m.phone)}</span>
                          </span>
                          <span className="flex items-center gap-1.5">
                            {/admin|creator/i.test(m.rank) ? <Badge variant="info"><Crown className="h-3 w-3" />{m.rank}</Badge> : null}
                            {sup && !m.self ? <Button variant="ghost" size="sm" className="h-7 text-bad hover:text-bad" disabled={busy === m.phone} onClick={() => removeOne(m)}>{busy === m.phone ? <Loader2 className="animate-spin" /> : <UserMinus />}Remove</Button> : null}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

// THE QUEUE (founder, 17 Dec: "i want to see how much group are till in queue and who made it … where i can priortize
// queue customer who made on next 15 batch by drag and drop to top"). The bot makes at most N groups a day, 9 am – 9 pm;
// the rest wait here in order. Drag a customer up (or press "To top") and the order is saved at once.
function Queue({ req }) {
  const [d, setD] = useState(null);
  const [list, setList] = useState([]);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [saving, setSaving] = useState(false);
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);
  const [q, setQ] = useState('');
  const load = async () => {
    try { const j = await req('/api/customer-groups/queue'); setD(j); if (!saving) setList(j.queue); setErr(''); } catch (e) { setErr(e.message); }
  };
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, []);
  const save = async (next, what) => {
    setList(next); setSaving(true); setErr(''); setMsg('');
    try { const j = await req('/api/customer-groups/queue', { method: 'PUT', body: JSON.stringify({ order: next.map((x) => x.accountId) }) }); setD(j); setList(j.queue); setMsg(what); }
    catch (e) { setErr(e.message); load(); }
    setSaving(false);
  };
  const move = (from, to, what) => {
    if (from === to || from == null || to == null) return;
    const next = [...list];
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    save(next, what || `${x.name || x.accountId} moved to number ${to + 1}.`);
  };
  const batch = d ? (d.batchToday ? d.leftToday : d.perDay) : 15;
  const stuckN = list.filter((x) => x.stuck).length;
  const [making, setMaking] = useState(null);
  const makeNow = async (x) => {
    if (!confirm(`Make the WhatsApp group for ${x.name || 'account ' + x.accountId} now?`)) return;
    setMaking(x.accountId); setErr(''); setMsg('');
    try {
      const j = await req(`/api/customer-groups/queue/${x.accountId}/make`, { method: 'POST' });
      setD(j); setList(j.queue);
      if (j.made) setMsg(`Group made for ${j.name}. The invite link has been sent.`);
      else setErr(`${j.name}: not made — ${j.why}.`.replace(/\.\.$/, '.'));
    } catch (e) { setErr(e.message); }
    setMaking(null);
  };
  const tryNow = async () => {
    if (!confirm('Try making the next group now? If WhatsApp still says no, the bot waits another 24 hours.')) return;
    setSaving(true); setErr(''); setMsg('');
    try { const j = await req('/api/customer-groups/queue/try-now', { method: 'POST' }); setD(j); setList(j.queue); setMsg('Trying now — the first customer in the queue is being made. Refresh in a minute.'); }
    catch (e) { setErr(e.message); }
    setSaving(false);
  };
  const t = q.trim().toLowerCase();
  const shown = list.map((x, i) => [x, i]).filter(([x]) => !t || [x.name, x.accountId, x.phone].join(' ').toLowerCase().includes(t));
  const when = !d ? '' : !d.on ? 'Auto groups are switched off' : d.pausedUntil ? 'paused — WhatsApp limit' : d.batchToday ? `next ${d.leftToday} are made today, before 9 pm` : `next ${d.perDay} are made from 9 am${d.working ? ' tomorrow' : ''}`;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Waiting in queue" n={d ? list.length : null} sub={when || 'Reading…'} Icon={Clock} tone="bg-wait-bg text-wait" on={false} onClick={() => {}} />
        <Stat label="Made today" n={d ? d.madeToday : null} sub={d ? `of ${d.perDay} a day` : ''} Icon={CheckCircle2} tone="bg-ok-bg text-ok" on={false} onClick={() => {}} />
        <Stat label="Left today" n={d ? d.leftToday : null} sub={d ? (d.pausedUntil ? 'paused until ' + shortDate(d.pausedUntil) + ', ' + clock(d.pausedUntil) : d.working ? 'made between 9 am and 9 pm' : 'nothing is made before 9 am or after 9 pm') : ''} Icon={CalendarPlus} tone="bg-info-bg text-info" on={false} onClick={() => {}} />
        <Stat label="Made, last 7 days" n={d ? d.made.length : null} sub="by the bot, from the queue" Icon={Users} tone="bg-muted text-charcoal" on={false} onClick={() => {}} />
      </div>
      {d && d.pausedUntil ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-wait/40 bg-wait-bg px-4 py-3 text-sm">
          <div className="min-w-0">
            <div className="font-semibold text-wait">New groups paused — WhatsApp limit</div>
            <div className="text-[12.5px] text-charcoal">WhatsApp said "too many new groups" for the group number. The bot waits until {shortDate(d.pausedUntil)}, {clock(d.pausedUntil)}, then makes one; if that works, the rest follow, {d.perDay} a day, in this order.{stuckN ? ` ${stuckN} customer${stuckN === 1 ? '' : 's'} below could not be made because of it.` : ''}</div>
          </div>
          <Button size="sm" variant="outline" className="h-8 shrink-0" disabled={saving} onClick={tryNow}>{saving ? <Loader2 className="animate-spin" /> : <RefreshCw />}Try now</Button>
        </div>
      ) : null}
      {err ? <div className="rounded-md bg-bad-bg px-3 py-2 text-sm text-bad">{err}</div> : null}
      {msg ? <div className="rounded-md bg-ok-bg px-3 py-2 text-sm text-ok">{msg}</div> : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <Card className="flex min-h-0 flex-col overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b p-3">
            <div>
              <div className="text-[14px] font-semibold">Queue</div>
              <div className="text-[12px] text-muted-foreground">Drag a customer up to have their group made sooner. The first {batch} are the next batch.</div>
            </div>
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input className="h-8 w-48 pl-8 text-xs" placeholder="Find customer…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find customer in queue" />
              </div>
              {saving ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : null}
              <Button variant="ghost" size="sm" className="h-8" onClick={load} title="Read the queue again"><RefreshCw />Refresh</Button>
            </div>
          </div>
          <div className="h-[calc(100vh-300px)] min-h-[320px] max-h-[720px] overflow-y-auto scroll-list" aria-label="Queue">
            {!d ? <div className="space-y-3 p-3">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
              : !list.length ? <div className="p-10 text-center text-sm text-muted-foreground">Nobody is waiting. New customers get their group the same day.</div>
              : !shown.length ? <div className="p-10 text-center text-sm text-muted-foreground">No customer in the queue matches.</div>
              : shown.map(([x, i]) => {
                const first = i < batch;
                const cut = i === batch - 1 && list.length > batch && !t;
                return (
                  <div key={x.accountId}>
                    <div
                      draggable={!saving && !t}
                      onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = 'move'; }}
                      onDragOver={(e) => { if (drag == null) return; e.preventDefault(); setOver(i); }}
                      onDragLeave={() => setOver((o) => (o === i ? null : o))}
                      onDrop={(e) => { e.preventDefault(); const f = drag; setDrag(null); setOver(null); move(f, i); }}
                      onDragEnd={() => { setDrag(null); setOver(null); }}
                      className={cn('group flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-border/70 px-2 py-2 transition-colors duration-100', drag === i && 'opacity-40', over === i && drag != null && drag !== i && (drag > i ? 'border-t-2 border-t-primary' : 'border-b-2 border-b-primary'), first ? 'bg-ok-bg/40' : '')}
                    >
                      <span className={cn('grid h-7 w-6 shrink-0 place-items-center text-muted-foreground', !t && !saving ? 'cursor-grab active:cursor-grabbing' : 'opacity-30')} aria-hidden><GripVertical className="h-4 w-4" /></span>
                      <span className={cn('num grid h-6 min-w-6 shrink-0 place-items-center rounded-full px-1.5 text-[11px] font-semibold', first ? 'bg-ok text-white' : 'bg-muted text-muted-foreground')}>{i + 1}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-medium" title={x.name}>{x.name || 'Account ' + x.accountId}</span>
                        <span className="block truncate text-[11.5px] text-muted-foreground">Account {x.accountId}{x.phone ? ' · ' + fmtPhone(x.phone) : ''}{x.from && !x.stuck ? ' · ' + x.from : ''}{x.at ? ' · waiting since ' + ago(x.at) : ''}</span>
                      </span>
                      <Button variant="outline" size="sm" className="h-7 shrink-0 px-2 text-[11.5px]" disabled={saving || making != null} onClick={() => makeNow(x)} title="Try to make this customer's group now">{making === x.accountId ? <Loader2 className="animate-spin" /> : <Plus />}Make group</Button>
                      {i > 0 ? <Button variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-[11.5px] opacity-70 group-hover:opacity-100" disabled={saving} onClick={() => move(i, 0, `${x.name || x.accountId} is first now.`)} title="Make this group next"><ChevronsUp />To top</Button> : <Badge variant="secondary" className="shrink-0 text-[10px]">next</Badge>}
                      {x.why ? <span className={cn('basis-full pl-[62px] pr-2 text-[11.5px] leading-snug', x.stuck ? 'text-wait' : 'text-faint')}>{x.why}</span> : null}
                    </div>
                    {cut ? <div className="flex items-center gap-2 bg-muted/60 px-3 py-1 text-[11px] font-medium text-muted-foreground"><span className="h-px flex-1 bg-border" />above: {d.batchToday ? 'made today' : d.pausedUntil ? 'first batch after the pause' : 'next batch'} · below: later<span className="h-px flex-1 bg-border" /></div> : null}
                  </div>
                );
              })}
          </div>
          {d && list.length ? <div className="border-t px-3 py-2 text-[11.5px] text-faint">{t ? 'Clear the search to drag. ' : ''}{list.length.toLocaleString('en-IN')} waiting · {batch} in the next batch{list.length > batch ? ` · the rest after ${Math.ceil((list.length - batch) / (d.perDay || 15))} more day(s)` : ''}</div> : null}
        </Card>

        <Card className="h-fit overflow-hidden">
          <div className="border-b p-3">
            <div className="text-[14px] font-semibold">Made by the bot</div>
            <div className="text-[12px] text-muted-foreground">Groups made from the queue, last 7 days, newest first.</div>
          </div>
          <div className="max-h-[720px] divide-y overflow-y-auto scroll-thin">
            {!d ? <div className="p-3"><Skeleton className="h-32 w-full" /></div>
              : !d.made.length ? <div className="p-8 text-center text-sm text-muted-foreground">No group made from the queue in the last 7 days.</div>
              : d.made.map((x) => (
                <div key={x.accountId + '-' + x.at} className="flex items-center gap-3 px-3 py-2">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-ok-bg text-ok"><Users className="h-4 w-4" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{x.name || 'Account ' + x.accountId}</span>
                    <span className="block truncate text-[11.5px] text-muted-foreground">Account {x.accountId}{x.from ? ' · ' + x.from : ''}</span>
                  </span>
                  <span className="shrink-0 text-right text-[11.5px] text-muted-foreground"><span className="block">{shortDate(x.at)}, {clock(x.at)}</span>{x.groupId ? <a className="text-primary hover:underline" href={'/?chat=' + encodeURIComponent(`wag-${x.groupId}@whapi`)}>Open chat</a> : null}</span>
                </div>
              ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
