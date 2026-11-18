import { useEffect, useState } from 'react';
import { Loader2, Send, UserCog, X, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Select } from '@/components/ui/input';
import { fmtPhone } from '@/lib/utils';
import { isSuperAdmin } from '@/lib/dashboard.jsx';

// CHANGE A CUSTOMER'S AGENT — ASKED OF THE SUPER ADMIN, WITH A REASON (founder, 19 Nov: "it also ask reason on dashboard
// and then send request"). The portal's data change request (core/agentChange); the Super Admin approves it on the
// Dealer Portal. Super Admin only here too.
const STATUS = { waiting: ['wait', 'Waiting for Super Admin'], sent: ['wait', 'Sent'], approved: ['ok', 'Approved'], rejected: ['bad', 'Rejected'], failed: ['bad', 'Not sent'] };
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '');

export default function AgentChange({ dashKey }) {
  const [list, setList] = useState(null);
  const [agents, setAgents] = useState([]);
  const [q, setQ] = useState('');
  const [found, setFound] = useState([]);
  const [cust, setCust] = useState(null);
  const [agent, setAgent] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const req = async (url, opts = {}) => {
    const r = await fetch(url, { ...opts, credentials: 'same-origin', headers: { ...(dashKey ? { 'x-dashboard-key': dashKey } : {}), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || j.why || 'HTTP ' + r.status);
    return j;
  };
  const load = async () => {
    try { const j = await req('/api/agent-change'); setList(j.requests || []); setAgents(j.agents || []); } catch (e) { setErr(e.message); setList([]); }
  };
  useEffect(() => { if (isSuperAdmin()) load(); }, []);
  useEffect(() => {
    if (cust || q.trim().length < 2) { setFound([]); return; }
    const t = setTimeout(() => req('/api/agent-change/customers?q=' + encodeURIComponent(q.trim())).then((j) => setFound(j.customers || [])).catch(() => setFound([])), 250);
    return () => clearTimeout(t);
  }, [q, cust]);
  if (!isSuperAdmin()) return null;

  const send = async () => {
    setErr(''); setMsg('');
    if (!cust) return setErr('Choose the customer.');
    if (!agent) return setErr('Choose the new agent.');
    if (reason.trim().length < 3) return setErr('Write the reason for the change.');
    setBusy(true);
    try {
      const j = await req('/api/agent-change', { method: 'POST', body: JSON.stringify({ accountId: cust.id, agentPhone: agent, reason: reason.trim() }) });
      setMsg(`${j.request.customer || cust.name} → ${j.request.agent}: sent to the Super Admin for approval (${j.request.id}).`);
      setCust(null); setQ(''); setAgent(''); setReason('');
      load();
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  return (
    <Card className="mt-4 overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b p-4">
        <div>
          <div className="flex items-center gap-2 text-base font-semibold"><UserCog className="h-4 w-4" />Change a customer's agent</div>
          <div className="text-sm text-muted-foreground">Goes to the Super Admin as a request on the Dealer Portal, with your reason. The agent changes once it is approved there.</div>
        </div>
        <Button variant="ghost" size="sm" onClick={load}><RefreshCw />Refresh</Button>
      </div>
      <div className="grid gap-3 p-4 md:grid-cols-[1.4fr_1fr]">
        <div className="relative">
          <div className="mb-1 text-xs font-medium text-muted-foreground">Customer</div>
          {cust ? (
            <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
              <span><b>{cust.name}</b> <span className="text-muted-foreground">#{cust.id}{cust.phone ? ' · ' + fmtPhone(cust.phone) : ''}{cust.city ? ' · ' + cust.city : ''}</span><br /><span className="text-xs text-muted-foreground">Agent now: {cust.agent || 'none'}</span></span>
              <button type="button" className="opacity-60 hover:opacity-100" onClick={() => setCust(null)} title="Choose another"><X className="h-4 w-4" /></button>
            </div>
          ) : (
            <Input placeholder="Customer name, mobile or account id" value={q} onChange={(e) => setQ(e.target.value)} />
          )}
          {!cust && found.length ? (
            <div className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-md border bg-background shadow">
              {found.map((c) => (
                <button key={c.id} type="button" className="block w-full px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => { setCust(c); setFound([]); }}>
                  <b>{c.name}</b> <span className="text-muted-foreground">#{c.id}{c.phone ? ' · ' + fmtPhone(c.phone) : ''}{c.city ? ' · ' + c.city : ''} · agent: {c.agent || 'none'}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <div>
          <div className="mb-1 text-xs font-medium text-muted-foreground">New agent</div>
          <Select value={agent} onChange={(e) => setAgent(e.target.value)}>
            <option value="">Choose an agent…</option>
            {agents.map((a) => <option key={a.phone} value={a.phone}>{a.name} ({a.login})</option>)}
          </Select>
        </div>
        <div className="md:col-span-2">
          <div className="mb-1 text-xs font-medium text-muted-foreground">Reason (required — the Super Admin sees it)</div>
          <Input placeholder="e.g. customer is in Ronak's beat now" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
        </div>
        <div className="flex flex-wrap items-center gap-2 md:col-span-2">
          <Button onClick={send} disabled={busy || !cust || !agent || reason.trim().length < 3}>{busy ? <Loader2 className="animate-spin" /> : <Send />}Send for approval</Button>
          {err ? <span className="text-sm text-bad">{err}</span> : null}
          {msg ? <span className="text-sm text-ok">{msg}</span> : null}
        </div>
      </div>
      {list && list.length ? (
        <div className="border-t">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr><th className="px-4 py-2">Sent</th><th className="px-2 py-2">Customer</th><th className="px-2 py-2">From → to</th><th className="px-2 py-2">Reason</th><th className="px-2 py-2">Status</th></tr>
            </thead>
            <tbody>
              {list.map((r) => {
                const [v, label] = STATUS[r.status] || ['secondary', r.status];
                return (
                  <tr key={r.id} className="border-t align-top">
                    <td className="px-4 py-2 whitespace-nowrap">{when(r.at)}<div className="text-xs text-muted-foreground">{r.id}</div></td>
                    <td className="px-2 py-2">{r.customer || '#' + r.accountId}<div className="text-xs text-muted-foreground">#{r.accountId}</div></td>
                    <td className="px-2 py-2">{r.from || 'none'} → <b>{r.agent}</b></td>
                    <td className="px-2 py-2">{r.reason}</td>
                    <td className="px-2 py-2"><Badge variant={v}>{label}</Badge>{r.decidedAt ? <div className="text-xs text-muted-foreground">{when(r.decidedAt)}{r.decidedBy ? ' · ' + r.decidedBy : ''}</div> : null}{r.note ? <div className="text-xs text-muted-foreground">{r.note}</div> : null}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </Card>
  );
}
