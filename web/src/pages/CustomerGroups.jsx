import { useEffect, useMemo, useState } from 'react';
import { Plus, X, Save, Search, Loader2, UserMinus, Users, RefreshCw, Crown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/table';
import { cn, fmtPhone } from '@/lib/utils';

// CUSTOMER GROUPS (founder, 19 Nov): who joins every new customer's group, and people added to or removed from any
// group the group number is in (core/groupMembers).
export default function CustomerGroups({ dashKey }) {
  const req = async (url, opts = {}) => {
    const r = await fetch(url, { ...opts, credentials: 'same-origin', headers: { ...(dashKey ? { 'x-dashboard-key': dashKey } : {}), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || j.why || 'HTTP ' + r.status);
    return j;
  };
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      <Defaults req={req} />
      <Groups req={req} />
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
  const dirty = useMemo(() => saved && d && JSON.stringify({ m: saved.members, a: saved.addAgent }) !== JSON.stringify({ m: d.members, a: d.addAgent }), [saved, d]);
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
      const j = await req('/api/customer-groups/defaults', { method: 'PUT', body: JSON.stringify({ members: d.members, addAgent: d.addAgent }) });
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

function Groups({ req }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState(null);
  const [total, setTotal] = useState(0);
  const [today, setToday] = useState(0);
  const [when, setWhen] = useState('all');
  const [open, setOpen] = useState(null);
  const [g, setG] = useState(null);
  const [phone, setPhone] = useState('');
  const [acc, setAcc] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const load = async (fresh) => {
    setErr('');
    try { const j = await req('/api/customer-groups?q=' + encodeURIComponent(q) + (when === 'today' ? '&when=today' : '') + (fresh ? '&fresh=1' : '')); setList(j.groups); setTotal(j.total); setToday(j.today || 0); } catch (e) { setErr(e.message); setList([]); }
  };
  useEffect(() => { const t = setTimeout(() => load(false), 300); return () => clearTimeout(t); }, [q, when]);
  const openGroup = async (id) => {
    setOpen(id); setG(null); setErr(''); setMsg('');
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
    try { const j = await req(`/api/customer-groups/${open}/customer`, { method: 'POST', body: JSON.stringify({ accountId: acc }) }); setG(j); setMsg(`Linked to ${j.customer.name} (account ${j.customer.accountId}).`); setAcc(''); load(false); } catch (e) { setErr(e.message); }
    setBusy('');
  };
  const removeOne = async (m) => {
    if (!confirm(`Remove ${m.name} (${fmtPhone(m.phone)}) from ${g.name}?`)) return;
    setBusy(m.phone); setErr(''); setMsg('');
    try { const j = await req(`/api/customer-groups/${open}/members/${m.phone}`, { method: 'DELETE' }); setG(j); setMsg(m.name + ' removed.'); } catch (e) { setErr(e.message); }
    setBusy('');
  };
  return (
    <Card className="overflow-hidden">
      <div className="border-b p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="font-semibold">Add or remove people in a group</div>
          <Button variant="ghost" size="sm" onClick={() => load(true)} title="Read the groups again"><RefreshCw />Refresh</Button>
        </div>
        {/* STATS (founder, 3 Dec): all groups and the ones made today; a click lists them. */}
        <div className="mt-3 grid grid-cols-2 gap-2">
          {[['all', 'Customer groups', total], ['today', 'Made today', today]].map(([k, l, n]) => (
            <button key={k} type="button" aria-pressed={when === k} onClick={() => { setWhen(k); setOpen(null); setG(null); }} className={cn('rounded-md border px-3 py-2 text-left transition-colors hover:bg-muted', when === k && 'border-primary bg-primary-soft')}>
              <span className="num block text-2xl font-semibold leading-tight">{list === null && !total ? '…' : n}</span>
              <span className="block text-xs text-muted-foreground">{l}</span>
            </button>
          ))}
        </div>
        <div className="relative mt-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-9" placeholder="Search a group or customer…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      {err ? <div className="border-b bg-bad-bg px-4 py-2.5 text-sm text-bad">{err}</div> : null}
      {msg ? <div className="border-b bg-ok-bg px-4 py-2.5 text-sm text-ok">{msg}</div> : null}
      <div className="grid md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div className="max-h-[560px] overflow-auto border-b scroll-thin md:border-b-0 md:border-r">
          {list === null ? <div className="space-y-2 p-4"><Skeleton className="h-8 w-full" /><Skeleton className="h-8 w-full" /></div>
            : list.length ? list.map((x) => (
              <button key={x.id} type="button" onClick={() => openGroup(x.id)} className={cn('flex w-full items-center justify-between gap-2 border-b px-4 py-2.5 text-left hover:bg-muted', open === x.id && 'bg-muted')}>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{x.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{x.customer ? x.customer + ' · ' : ''}{x.members} members{when === 'today' && x.createdAt ? ' · made ' + new Date(x.createdAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : ''}</span>
                </span>
                {!/admin|creator/i.test(x.botRank || '') ? <Badge variant="secondary" title="The group number is not an admin here">view only</Badge> : null}
              </button>
            )) : <div className="p-8 text-center text-sm text-muted-foreground">{when === 'today' && !q ? 'No group made today yet.' : 'No group matches.'}</div>}
        </div>
        <div className="p-4">
          {!open ? <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 text-sm text-muted-foreground"><Users className="h-6 w-6" />Pick a group to see its members.</div>
            : !g ? <Skeleton className="h-40 w-full" />
            : (
              <div className="space-y-3">
                <div>
                  <div className="font-semibold">{g.name}</div>
                  <div className="text-xs text-muted-foreground">{g.members.length} members{g.botAdmin ? '' : ' · the group number is not an admin here, so nobody can be added or removed'}</div>
                </div>
                <div className="rounded-md border bg-muted/40 p-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Customer</div>
                  <div className="mt-1 text-sm">{g.customer ? <><b>{g.customer.name}</b> <span className="text-muted-foreground">· account {g.customer.accountId}</span></> : <span className="text-wait">Not linked — the bot does not know which customer this group is.</span>}</div>
                  <div className="mt-2 flex items-center gap-1.5">
                    <Input className="h-8 w-40 text-xs" placeholder="Account no." value={acc} onChange={(e) => setAcc(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && acc && linkTo()} />
                    <Button size="sm" variant="outline" className="h-8" disabled={!acc || busy === 'link'} onClick={linkTo}>{busy === 'link' ? <Loader2 className="animate-spin" /> : null}{g.customer ? 'Change customer' : 'Link to customer'}</Button>
                  </div>
                </div>
                {g.botAdmin ? (
                  <div className="flex items-center gap-1.5">
                    <Input className="h-8 w-40 text-xs" placeholder="Mobile to add" value={phone} onChange={(e) => setPhone(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && phone && addOne()} />
                    <Button size="sm" className="h-8" disabled={!phone || busy === 'add'} onClick={addOne}>{busy === 'add' ? <Loader2 className="animate-spin" /> : <Plus />}Add to group</Button>
                  </div>
                ) : null}
                <div className="divide-y rounded-md border">
                  {g.members.map((m) => (
                    <div key={m.phone} className="flex items-center justify-between gap-2 px-3 py-2">
                      <span className="min-w-0">
                        <span className="block truncate text-sm">{m.name}{m.self ? ' (bot)' : ''}</span>
                        <span className="block text-xs text-muted-foreground">{fmtPhone(m.phone)}</span>
                      </span>
                      <span className="flex items-center gap-1.5">
                        {/admin|creator/i.test(m.rank) ? <Badge variant="info"><Crown className="h-3 w-3" />{m.rank}</Badge> : null}
                        {g.botAdmin && !m.self ? <Button variant="ghost" size="sm" className="h-7 text-bad hover:text-bad" disabled={busy === m.phone} onClick={() => removeOne(m)}>{busy === m.phone ? <Loader2 className="animate-spin" /> : <UserMinus />}Remove</Button> : null}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
        </div>
      </div>
    </Card>
  );
}
