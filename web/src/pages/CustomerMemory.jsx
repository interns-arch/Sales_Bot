import { useEffect, useRef, useState } from 'react';
import { Search, Loader2, Brain, Save, Lock, Unlock, History, MessageSquare, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/table';
import { cn, fmtPhone } from '@/lib/utils';

// CUSTOMER MEMORY (founder, 17 Dec): what the bot remembers about a chat. The profile (semantic memory) is JSON the
// bot learns and a person can change — a field changed here is locked, the bot no longer changes it. The episodes
// (episodic memory) are each finished conversation, written down. Nothing is deleted; every profile version is kept.
const LABEL = {
  name: 'Name', shop: 'Shop / firm', city: 'City', language: 'Language', style: 'Reply style', cars: 'Cars', brandsPreferred: 'Brands preferred',
  brandsAvoided: 'Brands avoided', usualParts: 'Usual parts', orderingHabit: 'How they order', delivery: 'Delivery', contactPerson: 'Contact person', bestTime: 'Best time', notes: 'Notes',
};
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
const OUT = { ordered: 'bg-ok-bg text-ok', complaint: 'bg-bad-bg text-bad', payment: 'bg-wait-bg text-wait', enquiry: 'bg-muted text-muted-foreground' };

export default function CustomerMemory({ dashKey }) {
  const req = async (url, opts = {}) => {
    const r = await fetch(url, { ...opts, credentials: 'same-origin', headers: { ...(dashKey ? { 'x-dashboard-key': dashKey } : {}), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong. Try again.');
    return j;
  };
  const [q, setQ] = useState('');
  const [chats, setChats] = useState(null);
  const [key, setKey] = useState(null);
  const [d, setD] = useState(null);
  const [draft, setDraft] = useState({});
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [showHist, setShowHist] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    const n = ++seq.current;
    const h = setTimeout(() => req('/api/memory/chats?q=' + encodeURIComponent(q.trim())).then((j) => n === seq.current && setChats(j.rows)).catch((e) => setErr(e.message)), 250);
    return () => clearTimeout(h);
  }, [q]);
  const open = (k) => {
    setKey(k); setD(null); setErr(''); setMsg(''); setShowHist(false);
    req('/api/memory/chat?key=' + encodeURIComponent(k)).then((j) => { setD(j); setDraft(toDraft(j.profile, j.fields)); }).catch((e) => setErr(e.message));
  };
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(''), 3500); return () => clearTimeout(t); }, [msg]);
  const toDraft = (p, fields) => Object.fromEntries(Object.keys(fields || {}).map((k) => [k, Array.isArray(p[k]) ? p[k].join(', ') : p[k] || '']));
  const changed = d ? Object.keys(d.fields).filter((k) => (draft[k] || '') !== (Array.isArray(d.profile[k]) ? d.profile[k].join(', ') : d.profile[k] || '')) : [];
  const save = async (unlock = []) => {
    setBusy(true); setErr('');
    try {
      const patch = Object.fromEntries(changed.map((k) => [k, d.fields[k].list ? draft[k].split(',').map((x) => x.trim()).filter(Boolean) : draft[k].trim()]));
      await req('/api/memory/chat', { method: 'PUT', body: JSON.stringify({ key, patch, unlock }) });
      setMsg(unlock.length ? 'Handed back to the bot.' : 'Saved. Changed fields are locked — the bot will not change them.');
      open(key);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
      <Card className="h-fit overflow-hidden">
        <div className="border-b p-3">
          <div className="flex items-center gap-1.5 text-[14px] font-semibold"><Brain className="h-4 w-4" />Customer memory</div>
          <div className="text-[12px] text-muted-foreground">What the bot remembers about each chat.</div>
          <div className="relative mt-2">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or number" className="pl-8" aria-label="Search chats" />
          </div>
        </div>
        <div className="max-h-[640px] divide-y overflow-y-auto scroll-thin">
          {!chats ? <div className="space-y-2 p-3">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-9 w-full" />)}</div>
            : !chats.length ? <div className="p-4 text-[12.5px] text-muted-foreground">No chat matches.</div>
            : chats.map((c) => (
              <button key={c.key} onClick={() => open(c.key)} className={cn('flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted/60', key === c.key && 'bg-muted')}>
                {c.group ? <Users className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : <MessageSquare className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{c.name || (c.group ? 'Group' : fmtPhone(c.key))}</span>
                  <span className="block truncate text-[11.5px] text-muted-foreground">{c.group ? 'Group' : fmtPhone(c.key)} · last {when(c.at)}</span>
                </span>
              </button>
            ))}
        </div>
      </Card>

      <div className="space-y-4">
        {err ? <div className="rounded-md bg-bad-bg px-3 py-2 text-[12.5px] text-bad">{err}</div> : null}
        {msg ? <div className="rounded-md bg-ok-bg px-3 py-2 text-[12.5px]">{msg}</div> : null}
        {!key ? <Card className="p-10 text-center text-sm text-muted-foreground">Choose a chat to see what the bot remembers.</Card>
          : !d ? <Card className="p-4"><Skeleton className="h-64 w-full" /></Card>
          : (
            <>
              {!d.on.episodes || !d.on.recall ? <div className="rounded-md bg-muted px-3 py-2 text-[12px] text-muted-foreground">{!d.on.episodes ? 'Writing new memories is switched off. ' : ''}{!d.on.recall ? 'The bot is not using memory in replies right now.' : ''}</div> : null}
              <Card className="overflow-hidden">
                <div className="flex flex-wrap items-center gap-2 border-b p-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-semibold">Profile</div>
                    <div className="text-[12px] text-muted-foreground">{d.updatedAt ? `Last changed ${when(d.updatedAt)} by ${d.updatedBy === 'bot' ? 'the bot' : d.updatedBy}.` : 'Nothing learned yet — it fills in after their conversations.'} Prices, discounts, stock and credit terms are never kept here.</div>
                  </div>
                  <Button variant="ghost" size="sm" className="h-8" onClick={() => setShowHist((x) => !x)}><History />Versions ({d.history.length})</Button>
                  <Button size="sm" className="h-8" disabled={busy || !changed.length} onClick={() => save()}>{busy ? <Loader2 className="animate-spin" /> : <Save />}Save{changed.length ? ` (${changed.length})` : ''}</Button>
                </div>
                <div className="grid gap-x-4 gap-y-2.5 p-3 sm:grid-cols-2">
                  {Object.entries(d.fields).map(([k, f]) => {
                    const locked = d.locked.includes(k);
                    return (
                      <label key={k} className="block">
                        <span className="mb-0.5 flex items-center gap-1 text-[11.5px] font-medium text-muted-foreground">
                          {LABEL[k] || k}{f.list ? ' (comma separated)' : ''}
                          {locked ? <button type="button" title="Set by a person — the bot will not change it. Click to hand back to the bot." onClick={(e) => { e.preventDefault(); save([k]); }} className="ml-auto inline-flex items-center gap-0.5 text-[11px] text-wait hover:underline"><Lock className="h-3 w-3" />locked</button> : null}
                        </span>
                        <Input value={draft[k] || ''} onChange={(e) => setDraft((x) => ({ ...x, [k]: e.target.value }))} placeholder={f.about} className={cn('h-8 text-[13px]', changed.includes(k) && 'border-primary')} />
                      </label>
                    );
                  })}
                </div>
                {showHist ? (
                  <div className="max-h-72 divide-y overflow-y-auto border-t bg-muted/30 scroll-thin">
                    {!d.history.length ? <div className="p-3 text-[12px] text-muted-foreground">No versions yet.</div> : d.history.map((h, i) => (
                      <div key={i} className="p-3 text-[12px]">
                        <div className="font-medium">{when(h.at)} · {h.by === 'bot' ? 'the bot' : h.by}{h.why ? ' — ' + h.why : ''}</div>
                        <pre className="mt-1 whitespace-pre-wrap break-words text-[11.5px] text-muted-foreground">{JSON.stringify(h.profile, null, 1)}</pre>
                      </div>
                    ))}
                  </div>
                ) : null}
              </Card>

              <Card className="overflow-hidden">
                <div className="border-b p-3">
                  <div className="text-[14px] font-semibold">Past conversations <Badge variant="secondary" className="num ml-1">{d.episodeCount}</Badge></div>
                  <div className="text-[12px] text-muted-foreground">Each finished conversation, written down by the bot. Newest first.</div>
                </div>
                <div className="max-h-[560px] divide-y overflow-y-auto scroll-thin">
                  {!d.episodes.length ? <div className="p-4 text-[12.5px] text-muted-foreground">None yet. A conversation is written down once it has been quiet for a while, or when they say "hi" again.</div>
                    : d.episodes.map((e) => (
                      <div key={e.id || e.startedAt} className="p-3">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted-foreground">
                          <span className="font-medium text-foreground">{when(e.startedAt)}</span>
                          <span>· {e.messages} messages</span>
                          <span className={cn('rounded px-1.5 py-0.5 text-[10.5px] font-semibold uppercase', OUT[e.outcome] || 'bg-muted text-muted-foreground')}>{e.outcome}</span>
                        </div>
                        <div className="mt-1 text-[13px] leading-snug">{e.summary}</div>
                        {e.parts.length || e.cars.length || e.orders.length ? <div className="mt-1 text-[11.5px] text-muted-foreground">{[e.parts.length ? 'Parts: ' + e.parts.join(', ') : '', e.cars.length ? 'Cars: ' + e.cars.join(', ') : '', e.orders.length ? 'Orders: ' + e.orders.join(', ') : ''].filter(Boolean).join(' · ')}</div> : null}
                        {e.open ? <div className="mt-1 text-[11.5px] text-wait">Open then: {e.open}</div> : null}
                      </div>
                    ))}
                </div>
              </Card>
            </>
          )}
      </div>
    </div>
  );
}
