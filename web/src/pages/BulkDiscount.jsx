import { useEffect, useState } from 'react';
import { Loader2, Percent, RefreshCw, Save, Search, X, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';

// BULK DISCOUNT (founder, 19 Nov): a part's discount for EVERY customer — the Dealer Portal's discount rule with no
// customer. Search the part, set the discount and every other field, Save. Save sends BLK-… on WhatsApp to the Universal
// discount approvers (Approval categories); their OK puts it on the portal for its Super Admin's final approval. A part
// that already has an all-customer rule has that one changed. Super Admin only (core/bulkRules).
const blank = { value: '', minQty: '1', maxQty: '', minAmount: '', maxAmount: '', validFrom: '', validTo: '', priority: '100', ruleName: '', active: true };
const statusVariant = (s) => (/APPROVED/i.test(s || '') ? 'ok' : /REJECT/i.test(s || '') ? 'bad' : 'wait');
const day = (s) => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '—');
const rs = (v) => (v == null || v === '' ? '' : '₹' + Number(v).toLocaleString('en-IN'));

function Field({ label, hint, children }) {
  return (
    <label className="block">
      <div className="mb-1 text-xs font-medium text-muted-foreground">{label}{hint ? <span className="font-normal"> — {hint}</span> : null}</div>
      {children}
    </label>
  );
}

export default function BulkDiscount({ dashKey }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState([]);
  const [searching, setSearching] = useState(false);
  const [part, setPart] = useState(null);
  const [rules, setRules] = useState(null);
  const [f, setF] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [mine, setMine] = useState(null);
  const req = async (url, opts = {}) => {
    const r = await fetch(url, { ...opts, credentials: 'same-origin', headers: { ...(dashKey ? { 'x-dashboard-key': dashKey } : {}), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || j.why || 'HTTP ' + r.status);
    return j;
  };
  const loadMine = () => req('/api/bulk-discount').then((j) => setMine(j.rules || [])).catch(() => setMine([]));
  useEffect(() => { loadMine(); }, []);
  useEffect(() => {
    if (part || q.trim().length < 3) { setFound([]); return; }
    setSearching(true);
    const t = setTimeout(() => req('/api/bulk-discount/parts?q=' + encodeURIComponent(q.trim())).then((j) => setFound(j.parts || [])).catch(() => setFound([])).finally(() => setSearching(false)), 400);
    return () => { clearTimeout(t); setSearching(false); };
  }, [q, part]);
  const choose = async (p) => {
    setPart(p); setFound([]); setErr(''); setMsg(''); setRules(null);
    try {
      const r = await req('/api/bulk-discount/rules?part=' + encodeURIComponent(p.partNo));
      setRules(r);
      const live = (r.all || []).find((x) => x.active && x.status !== 'REJECTED');
      setF(live ? { value: String(live.value), minQty: String(live.minQty || 1), maxQty: live.maxQty == null ? '' : String(live.maxQty), minAmount: live.minAmount == null ? '' : String(live.minAmount), maxAmount: live.maxAmount == null ? '' : String(live.maxAmount), validFrom: live.from ? String(live.from).slice(0, 10) : '', validTo: live.to ? String(live.to).slice(0, 10) : '', priority: String(live.priority == null ? 100 : live.priority), ruleName: live.name || '', active: live.active } : { ...blank });
    } catch (e) { setErr(e.message); }
  };
  const live = rules ? (rules.all || []).find((x) => x.active && x.status !== 'REJECTED') : null;
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const save = async () => {
    setErr(''); setMsg('');
    const v = Number(f.value);
    if (!(v > 0 && v < 100)) return setErr('The discount is a percentage above 0 and below 100.');
    setBusy(true);
    try {
      const j = await req('/api/bulk-discount', { method: 'POST', body: JSON.stringify({ partNo: part.partNo, partName: part.name, ...f, value: v, replaceRuleId: live ? live.ruleId : null }) });
      const to = j.sent && j.sent.approvers && j.sent.approvers.length ? j.sent.approvers.join(', ') : null;
      if (to) setMsg(`${j.rule.id}: ${part.partNo} ${v}% for every customer — sent on WhatsApp to ${to} for approval. Their OK puts it on the Dealer Portal for the Super Admin's final approval.`);
      else setErr(`${j.rule.id} is filed, but it did not reach an approver: ${(j.sent && j.sent.why) || 'no approver'}. Set them in Approval categories › Universal discount.`);
      choose(part); loadMine();
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="mb-1 flex items-center gap-2 font-semibold"><Percent className="h-4 w-4" />Bulk discount — one part, every customer</div>
        <div className="mb-3 text-sm text-muted-foreground">Search the part, set the discount and the other fields, then Save. It goes on WhatsApp to the Universal discount approvers (Approval categories); once one sends OK, it goes on the Dealer Portal as a rule for all customers, for the Super Admin's final approval. A customer's own rule on the same part may still apply to that customer.</div>
        <div className="relative max-w-2xl">
          {part ? (
            <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
              <span><b>{part.partNo}</b> <span className="text-muted-foreground">{part.name}{part.price ? ' · ' + rs(part.price) : ''} · stock {part.available || 0}</span></span>
              <button type="button" className="opacity-60 hover:opacity-100" title="Choose another part" onClick={() => { setPart(null); setRules(null); setQ(''); setMsg(''); setErr(''); }}><X className="h-4 w-4" /></button>
            </div>
          ) : (
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input className="pl-8" placeholder="Part number or name (3+ letters)" value={q} onChange={(e) => setQ(e.target.value)} />
              {searching ? <Loader2 className="absolute right-2.5 top-2.5 h-4 w-4 animate-spin text-muted-foreground" /> : null}
            </div>
          )}
          {!part && found.length ? (
            <div className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-md border bg-background shadow">
              {found.map((p) => (
                <button key={p.partNo} type="button" className="block w-full px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => choose(p)}>
                  <b>{p.partNo}</b> <span className="text-muted-foreground">{p.name}{p.price ? ' · ' + rs(p.price) : ''} · stock {p.available || 0}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </Card>

      {part ? (
        <Card className="p-4">
          {rules ? (
            <div className="mb-4 space-y-2 text-sm">
              {live ? <div className="rounded-md bg-wait-bg px-3 py-2 text-wait"><AlertTriangle className="mr-1 inline h-4 w-4" />This part already has an all-customer rule: <b>#{live.ruleId} {live.value}%</b> ({live.status}{live.to ? ', till ' + day(live.to) : ''}). Once approved, that rule is changed — and goes back to the portal's Super Admin.</div> : <div className="text-muted-foreground">No all-customer rule on this part yet — Save creates one.</div>}
              {rules.customers && rules.customers.length ? <div className="text-muted-foreground">{rules.customers.length} customer rule(s) on this part too ({[...new Set(rules.customers.map((c) => c.value + '%'))].slice(0, 6).join(', ')}).</div> : null}
            </div>
          ) : <div className="mb-4 text-sm text-muted-foreground"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Reading this part's rules…</div>}
          <div className="grid gap-3 md:grid-cols-4">
            <Field label="Discount %" hint="required"><Input type="number" step="0.01" min="0" max="99.99" value={f.value} onChange={set('value')} placeholder="e.g. 12" /></Field>
            <Field label="Min quantity"><Input type="number" min="1" value={f.minQty} onChange={set('minQty')} /></Field>
            <Field label="Max quantity" hint="blank = no limit"><Input type="number" min="1" value={f.maxQty} onChange={set('maxQty')} /></Field>
            <Field label="Priority" hint="portal default 100"><Input type="number" value={f.priority} onChange={set('priority')} /></Field>
            <Field label="Min order amount (₹)"><Input type="number" min="0" value={f.minAmount} onChange={set('minAmount')} /></Field>
            <Field label="Max order amount (₹)"><Input type="number" min="0" value={f.maxAmount} onChange={set('maxAmount')} /></Field>
            <Field label="Valid from" hint="blank = from today"><Input type="date" value={f.validFrom} onChange={set('validFrom')} /></Field>
            <Field label="Valid to" hint="blank = no end"><Input type="date" value={f.validTo} onChange={set('validTo')} /></Field>
            <div className="md:col-span-3"><Field label="Rule name" hint="blank = made from the part and %"><Input value={f.ruleName} onChange={set('ruleName')} placeholder={`All customers ${part.partNo} ${f.value || '…'}%`} maxLength={120} /></Field></div>
            <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={f.active} onChange={set('active')} /> Active</label>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button onClick={save} disabled={busy || !f.value}>{busy ? <Loader2 className="animate-spin" /> : <Save />}{live ? `Send for approval — change rule #${live.ruleId}` : 'Send for approval — all customers'}</Button>
            {err ? <span className="text-sm text-bad">{err}</span> : null}
            {msg ? <span className="text-sm text-ok">{msg}</span> : null}
          </div>
          {rules && rules.all && rules.all.length > (live ? 1 : 0) ? (
            <details className="mt-4 text-sm">
              <summary className="cursor-pointer text-muted-foreground">Older all-customer rules on this part ({rules.all.length})</summary>
              <div className="mt-2 space-y-1">{rules.all.map((r) => <div key={r.ruleId}>#{r.ruleId} · {r.value}% · <Badge variant={statusVariant(r.status)}>{r.status}</Badge> {r.active ? '' : '(off)'} · {day(r.from)} → {day(r.to)} · {r.name}</div>)}</div>
            </details>
          ) : null}
        </Card>
      ) : null}

      <Card className="overflow-hidden">
        <div className="flex items-center justify-between border-b p-4">
          <div className="font-semibold">Made from here</div>
          <Button variant="ghost" size="sm" onClick={loadMine}><RefreshCw />Refresh</Button>
        </div>
        {!mine ? <div className="p-6 text-sm text-muted-foreground"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Loading…</div> : !mine.length ? <div className="p-6 text-center text-sm text-muted-foreground">No bulk discount yet.</div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                <tr><th className="px-4 py-2">When</th><th className="px-2 py-2">Part</th><th className="px-2 py-2">Discount</th><th className="px-2 py-2">Qty / amount</th><th className="px-2 py-2">Valid</th><th className="px-2 py-2">Approval</th><th className="px-2 py-2">Rule</th><th className="px-2 py-2">On the portal</th></tr>
              </thead>
              <tbody>
                {mine.map((r) => (
                  <tr key={r.id} className="border-t align-top">
                    <td className="px-4 py-2 whitespace-nowrap">{new Date(r.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}<div className="text-xs text-muted-foreground">{r.id} · {r.action}{r.was ? ' (now ' + r.was + ')' : ''}</div></td>
                    <td className="px-2 py-2"><b>{r.partNo}</b>{r.partName ? <div className="max-w-xs truncate text-xs text-muted-foreground">{r.partName}</div> : null}</td>
                    <td className="px-2 py-2">{r.value}%{r.liveValue != null && r.liveValue !== r.value ? <div className="text-xs text-wait">portal now {r.liveValue}%</div> : null}</td>
                    <td className="px-2 py-2 text-xs">{r.minQty || 1}{r.maxQty ? '–' + r.maxQty : '+'} pcs{r.minAmount || r.maxAmount ? <div>{rs(r.minAmount) || '₹0'}–{rs(r.maxAmount) || '∞'}</div> : null}</td>
                    <td className="px-2 py-2 text-xs whitespace-nowrap">{day(r.validFrom)} → {day(r.validTo)}</td>
                    <td className="px-2 py-2 text-xs">{r.step === 'waiting for approval' ? <><Badge variant="wait">waiting for approval</Badge>{r.sentTo && r.sentTo.length ? <div className="text-muted-foreground">sent to {r.sentTo.join(', ')}</div> : <div className="text-bad">reached nobody</div>}</> : r.step === 'rejected' ? <><Badge variant="bad">rejected</Badge><div className="text-muted-foreground">{r.rejectedBy}{r.note ? ' — ' + r.note : ''}</div></> : <><Badge variant="ok">approved</Badge>{r.approvedBy ? <div className="text-muted-foreground">{r.approvedBy}</div> : null}</>}{r.portalError ? <div className="text-bad">portal: {r.portalError}</div> : null}</td>
                    <td className="px-2 py-2 text-xs">{r.ruleId ? '#' + r.ruleId : '—'}<div className="max-w-xs truncate text-muted-foreground">{r.ruleName}</div></td>
                    <td className="px-2 py-2">{r.status ? <Badge variant={statusVariant(r.status)}>{r.status}</Badge> : '—'}{r.liveActive === false ? <div className="text-xs text-muted-foreground">switched off</div> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
