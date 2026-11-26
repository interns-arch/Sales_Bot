import { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, X, Save, RotateCcw, ShieldCheck, Bell, Users, Loader2, Building2, Tag } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/table';
import { cn, fmtPhone } from '@/lib/utils';

// APPROVAL CATEGORIES (founder, 17 Nov): which approval goes to whom, who is only told when it is approved or
// rejected, and new categories / sub-categories. Saved with PUT /api/approval-routes (core/approvalRoutes).
const clone = (x) => JSON.parse(JSON.stringify(x));
const keyOf = (name, taken) => {
  let k = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'new';
  let n = k, i = 2;
  while (taken.includes(n)) n = k + '_' + i++;
  return n;
};
const count = (o) => Object.keys(o || {}).length;

// A list of people: chips, and a row to add one (a sales agent from the list, or any mobile and name).
export function People({ value, onChange, agents, empty, tone, single }) {
  // single: one person only — adding someone replaces who is there.
  const base = single ? {} : value || {};
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const add = () => {
    const d = phone.replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(d)) return setErr('10-digit mobile');
    onChange({ ...base, ['91' + d]: name.trim() || (agents.find((a) => a.phone.endsWith(d)) || {}).name || '+91' + d });
    setPhone(''); setName(''); setErr('');
  };
  const pick = (e) => {
    const a = agents.find((x) => x.phone === e.target.value);
    if (a) onChange({ ...base, [a.phone]: a.name });
    e.target.value = '';
  };
  const drop = (p) => { const v = { ...(value || {}) }; delete v[p]; onChange(v); };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {count(value) ? Object.entries(value).map(([p, n]) => (
          <span key={p} className={cn('inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs', tone === 'notify' ? 'bg-muted' : 'bg-ok-bg text-ok')}>
            <b className="font-medium">{n}</b><span className="opacity-70">{fmtPhone(p)}</span>
            <button type="button" className="ml-0.5 opacity-60 hover:opacity-100" onClick={() => drop(p)} title="Remove"><X className="h-3 w-3" /></button>
          </span>
        )) : <span className="text-xs text-muted-foreground">{empty}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Input className="h-8 w-36 text-xs" placeholder="Mobile" value={phone} onChange={(e) => setPhone(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <Input className="h-8 w-32 text-xs" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <Button size="sm" variant="outline" className="h-8" onClick={add}><Plus />Add</Button>
        {agents.length ? (
          <Select className="h-8 w-40 text-xs" defaultValue="" onChange={pick}>
            <option value="" disabled>or a sales agent…</option>
            {agents.map((a) => <option key={a.phone} value={a.phone}>{a.name}</option>)}
          </Select>
        ) : null}
        {err ? <span className="text-xs text-bad">{err}</span> : null}
      </div>
    </div>
  );
}

function Block({ icon: Icon, title, hint, children }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><Icon className="h-3.5 w-3.5" />{title}{hint ? <span className="font-normal normal-case tracking-normal">— {hint}</span> : null}</div>
      {children}
    </div>
  );
}

export default function Approvals({ dashKey }) {
  const [saved, setSaved] = useState(null);
  const [tree, setTree] = useState(null);

  const [agents, setAgents] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [newCat, setNewCat] = useState('');
  const [pick, setPick] = useState('');
  const req = async (method, body) => {
    const r = await fetch('/api/approval-routes', { method, credentials: 'same-origin', headers: { ...(dashKey ? { 'x-dashboard-key': dashKey } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || j.why || 'HTTP ' + r.status);
    return j;
  };
  const take = (j) => { setSaved(j.categories); setTree(clone(j.categories)); setAgents(j.agents || []); };
  useEffect(() => { req('GET').then(take).catch((e) => { setErr(e.message); setTree({}); }); }, []);
  const dirty = useMemo(() => saved && tree && JSON.stringify(saved) !== JSON.stringify(tree), [saved, tree]);

  const edit = (fn) => setTree((t) => { const n = clone(t); fn(n); return n; });
  const save = async () => {
    setBusy(true); setErr(''); setMsg('');
    try { take(await req('PUT', { categories: tree })); setMsg('Saved — the bot uses this from the next request.'); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const reset = async () => {
    if (!confirm('Put every approval back to the server settings? Your categories and changes here are removed.')) return;
    setBusy(true); setErr(''); setMsg('');
    try { take(await req('DELETE')); setMsg('Back to the server settings.'); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const addCat = () => {
    const name = newCat.trim();
    if (!name) return;
    const k = keyOf(name, Object.keys(tree));
    edit((t) => { t[k] = { name, builtIn: false, wired: false, approvers: {}, notify: {}, subs: {} }; });
    setPick(k);
    setNewCat('');
  };

  if (!tree) return <div className="space-y-3"><Skeleton className="h-40 w-full" /><Skeleton className="h-40 w-full" /></div>;
  // One category at a time, chosen from the dropdown (founder, 17 Nov: "make a drop down to choose category not show one by one").
  const current = tree[pick] ? pick : Object.keys(tree)[0];
  const changed = (k) => saved && JSON.stringify(saved[k]) !== JSON.stringify(tree[k]);
  return (
    <div className="space-y-4">
      <Card className="sticky top-2 z-10 flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <div className="font-semibold">Approval categories</div>
          <div className="text-sm text-muted-foreground">Who approves each kind of request, and who only gets told when it is approved or rejected. A sub-category with nobody set uses its category's people.</div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={reset} disabled={busy}><RotateCcw />Server settings</Button>
          <Button variant="outline" size="sm" onClick={() => setTree(clone(saved))} disabled={!dirty || busy}>Discard</Button>
          <Button size="sm" onClick={save} disabled={!dirty || busy}>{busy ? <Loader2 className="animate-spin" /> : <Save />}Save</Button>
        </div>
        {err ? <div className="w-full rounded-md bg-bad-bg px-3 py-2 text-sm text-bad">{err}</div> : null}
        {msg && !dirty ? <div className="w-full rounded-md bg-ok-bg px-3 py-2 text-sm text-ok">{msg}</div> : null}
        {dirty ? <div className="w-full text-xs text-wait">Not saved yet.</div> : null}
      </Card>

      <Card className="flex flex-wrap items-center gap-2 p-4">
        <span className="text-sm font-medium">Category</span>
        <Select className="h-9 min-w-[16rem]" value={current || ''} onChange={(e) => setPick(e.target.value)}>
          {Object.entries(tree).map(([k, c]) => <option key={k} value={k}>{c.name || k}{c.builtIn ? '' : ' (new)'}{changed(k) ? ' • not saved' : ''}</option>)}
        </Select>
        <span className="mx-1 h-6 w-px bg-border" />
        <Input className="h-9 w-56" placeholder="New category name" value={newCat} onChange={(e) => setNewCat(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addCat()} />
        <Button variant="outline" size="sm" onClick={addCat} disabled={!newCat.trim()}><Plus />New category</Button>
      </Card>

      {Object.entries(tree).filter(([ck]) => ck === current).map(([ck, c]) => (
        <Card key={ck} className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b p-4">
            <div className="flex min-w-0 items-center gap-2">
              {c.builtIn ? <div className="text-base font-semibold">{c.name}</div> : <Input className="h-9 w-64 font-semibold" value={c.name} onChange={(e) => edit((t) => { t[ck].name = e.target.value; })} />}
              {c.builtIn ? <Badge variant="secondary">Built in</Badge> : <Badge variant="wait" title="Kept here; nothing in the bot sends this kind of request yet">Not used by the bot yet</Badge>}
            </div>
            {!c.builtIn ? <Button variant="ghost" size="sm" className="text-bad hover:text-bad" onClick={() => confirm('Remove ' + c.name + '?') && edit((t) => { delete t[ck]; })}><Trash2 />Remove</Button> : null}
          </div>
          {c.handlerOnly ? (
            <div className="grid gap-4 p-4 md:grid-cols-2">
              <Block icon={Users} title="Handled by" hint="one person — used where a sub-category has nobody"><People single value={c.approvers} agents={agents} empty="Nobody yet" onChange={(v) => edit((t) => { t[ck].approvers = v; })} /></Block>
              <div className="text-xs text-muted-foreground">Who the bot sends a customer's enquiry to. A customer with an agent mapped on the portal still goes to that agent; the people below get the rest. One person each — the bot reads their answers from that one number. Adding someone replaces who is there.</div>
            </div>
          ) : c.notifyOnly ? (
            <div className="grid gap-4 p-4 md:grid-cols-2">
              <Block icon={Bell} title="Told of every return" hint="notification only — nothing to approve"><People tone="notify" value={c.notify} agents={agents} empty="Nobody — add people here or in a sub-category" onChange={(v) => edit((t) => { t[ck].notify = v; })} /></Block>
              <div className="text-xs text-muted-foreground">The bot reads every signed bill the portal uploads. When a part is marked as returned on it ("return", "R/T", "wapas"…), the people here get the part list and the signed bill. A sub-category below sends a brand's returns, or one agent's customers' returns, to its own people as well.</div>
            </div>
          ) : (
          <div className="grid gap-4 p-4 md:grid-cols-2">
            <Block icon={ShieldCheck} title="Approvers" hint="may say OK / NO"><People value={c.approvers} agents={agents} empty={count(c.subs) ? 'None here — each sub-category has its own' : 'Nobody yet'} onChange={(v) => edit((t) => { t[ck].approvers = v; })} /></Block>
            <Block icon={Bell} title="Told of the decision" hint="notification only"><People tone="notify" value={c.notify} agents={agents} empty="Nobody" onChange={(v) => edit((t) => { t[ck].notify = v; })} /></Block>
          </div>
          )}
          {ck === 'customer_creation' ? (
            <div className="border-t p-4">
              <Block icon={Building2} title="Tez ERP creation" hint="get the new customer once approved; reply OK WA-… (made on Tez ERP) or NO WA-… reason — the Customers tab shows it">
                <People tone="notify" value={c.tez} agents={agents} empty="Nobody — no one is asked to make new customers on Tez ERP" onChange={(v) => edit((t) => { t[ck].tez = v; })} />
              </Block>
            </div>
          ) : null}
          <div className="border-t bg-muted/40">
            {Object.entries(c.subs || {}).map(([sk, s]) => (
              <div key={sk} className="border-b p-4 last:border-b-0">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">Sub-category</span>
                    {s.builtIn ? <span className="font-medium">{s.name}</span> : <Input className="h-8 w-56" value={s.name} onChange={(e) => edit((t) => { t[ck].subs[sk].name = e.target.value; })} />}
                  </div>
                  {!s.builtIn ? <Button variant="ghost" size="sm" className="text-bad hover:text-bad" onClick={() => edit((t) => { delete t[ck].subs[sk]; })}><Trash2 />Remove</Button> : null}
                </div>
                {c.notifyOnly ? (
                  <div className="mb-3">
                    <Block icon={Tag} title="For returns of these brands" hint="as the product master writes the brand, e.g. MAHINDRA">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(s.brands || []).map((b) => (
                          <span key={b} className="inline-flex items-center gap-1 rounded-full border bg-background px-2.5 py-1 text-xs">
                            {b}
                            <button type="button" className="opacity-60 hover:opacity-100" onClick={() => edit((t) => { t[ck].subs[sk].brands = (t[ck].subs[sk].brands || []).filter((x) => x !== b); })}><X className="h-3 w-3" /></button>
                          </span>
                        ))}
                        <Input className="h-8 w-44 text-xs" placeholder="Add a brand, press Enter" onKeyDown={(e) => { if (e.key !== 'Enter') return; const v = e.target.value.trim().toUpperCase(); e.target.value = ''; if (v) edit((t) => { t[ck].subs[sk].brands = [...new Set([...(t[ck].subs[sk].brands || []), v])]; }); }} />
                      </div>
                    </Block>
                  </div>
                ) : null}
                {!s.builtIn && c.builtIn ? (
                  <div className="mb-3">
                    <Block icon={Users} title="For these agents' requests">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(s.agents || []).map((a) => (
                          <span key={a} className="inline-flex items-center gap-1 rounded-full border bg-background px-2.5 py-1 text-xs">
                            {(agents.find((x) => x.phone.slice(-10) === a.slice(-10)) || {}).name || fmtPhone(a)}
                            <button type="button" className="opacity-60 hover:opacity-100" onClick={() => edit((t) => { t[ck].subs[sk].agents = t[ck].subs[sk].agents.filter((x) => x !== a); })}><X className="h-3 w-3" /></button>
                          </span>
                        ))}
                        <Select className="h-8 w-44 text-xs" defaultValue="" onChange={(e) => { const v = e.target.value; e.target.value = ''; if (v) edit((t) => { t[ck].subs[sk].agents = [...new Set([...(t[ck].subs[sk].agents || []), v])]; }); }}>
                          <option value="" disabled>Add an agent…</option>
                          {agents.map((a) => <option key={a.phone} value={a.phone}>{a.name}</option>)}
                        </Select>
                        {!(s.agents || []).length ? <span className="text-xs text-wait">{c.notifyOnly ? ((s.brands || []).length ? 'Any agent — every customer’s returns of these brands.' : 'No brand or agent — this sub-category is not used until one is added.') : 'No agent — this sub-category is not used until one is added.'}</span> : null}
                      </div>
                    </Block>
                  </div>
                ) : null}
                {c.handlerOnly ? (
                  <Block icon={Users} title="Handled by"><People single value={s.approvers} agents={agents} empty={count(c.approvers) ? 'The category\'s person' : 'Nobody yet'} onChange={(v) => edit((t) => { t[ck].subs[sk].approvers = v; })} /></Block>
                ) : c.notifyOnly ? (
                  <Block icon={Bell} title="Told of these returns"><People tone="notify" value={s.notify} agents={agents} empty="Nobody yet" onChange={(v) => edit((t) => { t[ck].subs[sk].notify = v; })} /></Block>
                ) : (
                <div className="grid gap-4 md:grid-cols-2">
                  <Block icon={ShieldCheck} title="Approvers"><People value={s.approvers} agents={agents} empty={count(c.approvers) ? "The category's approvers" : 'Nobody yet'} onChange={(v) => edit((t) => { t[ck].subs[sk].approvers = v; })} /></Block>
                  <Block icon={Bell} title="Told of the decision"><People tone="notify" value={s.notify} agents={agents} empty={count(c.notify) ? "The category's list" : 'Nobody'} onChange={(v) => edit((t) => { t[ck].subs[sk].notify = v; })} /></Block>
                </div>
                )}
              </div>
            ))}
            {c.handlerOnly ? null : <div className="p-3">
              <Button variant="ghost" size="sm" onClick={() => edit((t) => { const name = 'New sub-category'; t[ck].subs = t[ck].subs || {}; t[ck].subs[keyOf(name, Object.keys(t[ck].subs))] = { name, builtIn: false, approvers: {}, notify: {}, agents: [] }; })}>
                <Plus />{c.notifyOnly ? 'Sub-category (e.g. one brand\'s returns)' : c.builtIn ? 'Sub-category (e.g. one agent\'s requests)' : 'Sub-category'}
              </Button>
            </div>}
          </div>
        </Card>
      ))}

      <div className="text-xs text-muted-foreground">A new category is kept here; the bot sends requests only for the built-in ones until it is wired to one.</div>
    </div>
  );
}
