import { useEffect, useRef, useState } from 'react';
import { Search, Loader2, Plus, X, Star, GripVertical, ChevronsUp, RefreshCw, BellRing, BellOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/table';
import { cn, fmtPhone } from '@/lib/utils';
import FulfilmentReport from '@/pages/FulfilmentReport.jsx';

// PRIORITY CUSTOMERS (founder, 17 Dec: "i want a tab on dashbaord where i can set customer priority i want top 100
// list"). Starts empty; customers are added by search, dragged into order, removed. The admins are told when one of
// them has an order punched or is passed to a person for money, a return or a complaint (core/priorityCustomers).
export default function PriorityCustomers({ dashKey }) {
  const [view, setView] = useState('report');
  return (
    <div className="space-y-3">
      <div role="group" aria-label="Priority customers view" className="inline-flex rounded-md border bg-card p-0.5">
        {[['report', 'Enquiry vs fulfilment'], ['list', 'Priority list']].map(([k, l]) => (
          <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)} className={cn('rounded px-3 py-1.5 text-[13px] font-medium transition-colors', view === k ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground')}>{l}</button>
        ))}
      </div>
      {view === 'report' ? <FulfilmentReport dashKey={dashKey} /> : <PriorityList dashKey={dashKey} />}
    </div>
  );
}

function PriorityList({ dashKey }) {
  const req = async (url, opts = {}) => {
    const r = await fetch(url, { ...opts, credentials: 'same-origin', headers: { ...(dashKey ? { 'x-dashboard-key': dashKey } : {}), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong. Try again.');
    return j;
  };
  const [d, setD] = useState(null);
  const [list, setList] = useState([]);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null);
  const [searching, setSearching] = useState(false);
  const seq = useRef(0);

  const take = (j) => { setList(j.list || []); setD((x) => ({ ...(x || {}), ...j })); };
  const load = () => req('/api/priority-customers').then(take).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(''), 3500); return () => clearTimeout(t); }, [msg]);

  // Search as they type, the latest answer only.
  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) { setFound(null); return; }
    const n = ++seq.current;
    setSearching(true);
    const h = setTimeout(() => {
      req('/api/priority-customers/search?q=' + encodeURIComponent(t))
        .then((j) => { if (n === seq.current) setFound(j); })
        .catch((e) => n === seq.current && setErr(e.message))
        .finally(() => n === seq.current && setSearching(false));
    }, 250);
    return () => clearTimeout(h);
  }, [q]);

  const max = (d && d.max) || 100;
  const onList = (r) => list.some((x) => (r.accountId && String(x.accountId) === String(r.accountId)) || (r.phone && x.phone === r.phone));
  const add = async (r) => {
    setErr(''); setBusy(true);
    try { take(await req('/api/priority-customers', { method: 'POST', body: JSON.stringify(r) })); setMsg(`${r.name || r.phone} added at #${list.length + 1}.`); }
    catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const remove = async (x) => {
    if (!confirm(`Remove ${x.name} from the priority list?`)) return;
    setErr(''); setBusy(true);
    try { take(await req('/api/priority-customers/' + encodeURIComponent(x.key), { method: 'DELETE' })); setMsg(`${x.name} removed.`); }
    catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const move = async (from, to, note) => {
    if (from == null || to == null || from === to) return;
    const next = list.slice();
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    const before = list;
    setList(next.map((e, i) => ({ ...e, rank: i + 1 })));
    setBusy(true); setErr('');
    try { take(await req('/api/priority-customers', { method: 'PUT', body: JSON.stringify({ order: next.map((e) => e.key) }) })); setMsg(note || 'Order saved.'); }
    catch (e) { setList(before); setErr(e.message); } finally { setBusy(false); }
  };
  const phoneOnly = (() => { const t = q.replace(/\D/g, '').slice(-10); return /^[6-9]\d{9}$/.test(t) ? t : null; })();

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-[14px] font-semibold"><Star className="h-4 w-4 text-wait" />Priority customers</div>
            <div className="text-[12px] text-muted-foreground">Your top {max}, in order. Drag a row or use To top to change the order.</div>
          </div>
          <Badge variant="secondary" className="num">{list.length} / {max}</Badge>
          <Button variant="ghost" size="sm" className="h-8" onClick={load} title="Read the list again"><RefreshCw />Refresh</Button>
        </div>
        {d ? (
          <div className={cn('flex items-center gap-2 border-b px-3 py-2 text-[12px]', d.alerts ? 'bg-ok-bg/50 text-foreground' : 'bg-muted/60 text-muted-foreground')}>
            {d.alerts ? <BellRing className="h-3.5 w-3.5 shrink-0 text-ok" /> : <BellOff className="h-3.5 w-3.5 shrink-0" />}
            {d.alerts ? 'Admins get a WhatsApp message when one of these customers has an order punched, or writes about money, a return or a complaint.' : 'Admin messages for these customers are switched off.'}
          </div>
        ) : null}
        {err ? <div className="border-b bg-bad-bg px-3 py-2 text-[12.5px] text-bad">{err}</div> : null}
        {msg ? <div className="border-b bg-ok-bg px-3 py-2 text-[12.5px]">{msg}</div> : null}
        <div className="h-[calc(100vh-320px)] min-h-[320px] max-h-[720px] overflow-y-auto scroll-list" aria-label="Priority list">
          {!d ? <div className="space-y-3 p-3">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
            : !list.length ? <div className="p-10 text-center text-sm text-muted-foreground">No priority customers yet. Search on the right and add them.</div>
            : list.map((x, i) => (
              <div
                key={x.key}
                draggable={!busy}
                onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = 'move'; }}
                onDragOver={(e) => { if (drag == null) return; e.preventDefault(); setOver(i); }}
                onDragLeave={() => setOver((o) => (o === i ? null : o))}
                onDrop={(e) => { e.preventDefault(); const f = drag; setDrag(null); setOver(null); move(f, i); }}
                onDragEnd={() => { setDrag(null); setOver(null); }}
                className={cn('group flex items-center gap-2 border-b border-border/70 px-2 py-2 transition-colors duration-100', drag === i && 'opacity-40', over === i && drag != null && drag !== i && (drag > i ? 'border-t-2 border-t-primary' : 'border-b-2 border-b-primary'), i < 10 ? 'bg-wait-bg/30' : '')}
              >
                <span className={cn('grid h-7 w-6 shrink-0 place-items-center text-muted-foreground', busy ? 'opacity-30' : 'cursor-grab active:cursor-grabbing')} aria-hidden><GripVertical className="h-4 w-4" /></span>
                <span className={cn('num grid h-6 min-w-7 shrink-0 place-items-center rounded-full px-1.5 text-[11px] font-semibold', i < 10 ? 'bg-wait text-white' : 'bg-muted text-muted-foreground')}>{i + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-medium" title={x.name}>{x.name}</span>
                  <span className="block truncate text-[11.5px] text-muted-foreground">{x.accountId ? 'Account ' + x.accountId : 'No portal account'}{x.phone ? ' · ' + fmtPhone(x.phone) : ''}{x.city ? ' · ' + x.city : ''}</span>
                </span>
                {i > 0 ? <Button variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-[11.5px] opacity-70 group-hover:opacity-100" disabled={busy} onClick={() => move(i, 0, `${x.name} is #1 now.`)} title="Move to #1"><ChevronsUp />To top</Button> : null}
                <Button variant="ghost" size="sm" className="h-7 w-7 shrink-0 p-0 text-muted-foreground hover:text-bad" disabled={busy} onClick={() => remove(x)} title="Remove from the list" aria-label={'Remove ' + x.name}><X /></Button>
              </div>
            ))}
        </div>
      </Card>

      <Card className="h-fit overflow-hidden">
        <div className="border-b p-3">
          <div className="text-[14px] font-semibold">Add a customer</div>
          <div className="text-[12px] text-muted-foreground">Search by name, account, mobile or city.</div>
          <div className="relative mt-2">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. D.C International" className="pl-8" aria-label="Search customers" />
            {searching ? <Loader2 className="absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" /> : null}
          </div>
        </div>
        <div className="max-h-[560px] divide-y overflow-y-auto scroll-thin">
          {list.length >= max ? <div className="p-4 text-[12.5px] text-muted-foreground">The list is full ({max}). Remove one to add another.</div>
            : !found ? <div className="p-4 text-[12.5px] text-faint">Type at least 2 letters.</div>
            : found.loading ? <div className="p-4 text-[12.5px] text-muted-foreground">The customer list is loading. Try again in a minute.</div>
            : !found.rows.length ? (
              <div className="space-y-2 p-4 text-[12.5px] text-muted-foreground">
                <div>No customer matches.</div>
                {phoneOnly ? <Button size="sm" variant="outline" disabled={busy} onClick={() => add({ phone: phoneOnly })}><Plus />Add +91 {phoneOnly} by number</Button> : null}
              </div>
            )
            : found.rows.map((r) => {
              const there = onList(r);
              return (
                <div key={r.accountId} className="flex items-center gap-2 px-3 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium" title={r.name}>{r.name || 'Account ' + r.accountId}</span>
                    <span className="block truncate text-[11.5px] text-muted-foreground">Account {r.accountId}{r.phone ? ' · ' + fmtPhone(r.phone) : ''}{r.city ? ' · ' + r.city : ''}</span>
                  </span>
                  {there ? <Badge variant="secondary">On list</Badge>
                    : <Button size="sm" variant="outline" className="h-7 shrink-0 px-2 text-[11.5px]" disabled={busy} onClick={() => add(r)}><Plus />Add</Button>}
                </div>
              );
            })}
        </div>
      </Card>
    </div>
  );
}
