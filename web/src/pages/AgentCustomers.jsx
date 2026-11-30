import { useEffect, useRef, useState } from 'react';
import { Search, RefreshCw, Download, ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/table';
import { cn, when, fmtPhone } from '@/lib/utils';

// EVERY CUSTOMER AND THEIR AGENT (founder, 30 Nov: "in same sales agent tab bot show which customer has not mapped or
// mapped all on dashbaord it also has filter to see customer with gst, and not agent mapped or no phone number, also
// has option to select customer with no GST"). From the Dealer Portal's agent mapping (read once a night at 2 AM IST, or now).
const PAGE = 100;
const MAPPING = [
  ['all', 'All customers'],
  ['agent', 'Mapped to a sales agent'],
  ['unmapped', 'Not mapped to a sales agent'],
  ['none', 'Not mapped (no agent, or Instagram Agent)'],
  ['other', 'Agent not on our sales team'],
];

export default function AgentCustomers({ dashKey, agents }) {
  const [f, setF] = useState({ q: '', mapping: 'all', gst: 'all', phone: 'all', agent: '' });
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const seq = useRef(0);
  const headers = dashKey ? { 'x-dashboard-key': dashKey } : {};
  const qs = (extra = {}) => new URLSearchParams(Object.entries({ ...f, offset, limit: PAGE, ...extra }).filter(([, v]) => v !== '' && v != null)).toString();

  const load = async () => {
    const n = ++seq.current;
    setErr('');
    try {
      const r = await fetch('/api/agents/customers?' + qs(), { credentials: 'same-origin', headers });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
      if (n === seq.current) setData(j);
    } catch (e) {
      if (n === seq.current) setErr(e.message);
    }
  };
  useEffect(() => {
    const t = setTimeout(load, f.q ? 300 : 0);
    return () => clearTimeout(t);
  }, [f, offset]);
  // Still reading the portal: look again in a few seconds.
  useEffect(() => {
    if (!data || !data.loading) return;
    const t = setTimeout(load, 8000);
    return () => clearTimeout(t);
  }, [data]);

  const set = (k) => (e) => { setOffset(0); setF((x) => ({ ...x, [k]: e.target.value })); };
  const pick = (patch) => { setOffset(0); setF((x) => ({ ...x, ...patch })); };
  const refresh = async () => {
    setRefreshing(true);
    try {
      await fetch('/api/agents/customers/refresh', { method: 'POST', credentials: 'same-origin', headers });
      setTimeout(() => { load(); setRefreshing(false); }, 60000);
    } catch (e) { setErr(e.message); setRefreshing(false); }
  };
  const csv = () => {
    const a = document.createElement('a');
    a.href = '/api/agents/customers?' + qs({ format: 'csv', offset: 0 });
    a.click();
  };

  const c = data && data.counts;
  const rows = data ? data.rows : null;
  const tile = (label, n, patch, active, tone) => (
    <button type="button" onClick={() => pick(patch)} className={cn('rounded-lg border px-3 py-2 text-left transition-colors hover:bg-muted', active && 'border-primary bg-muted')}>
      <div className={cn('text-lg font-semibold tabular-nums', tone)}>{n == null ? '—' : n.toLocaleString('en-IN')}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </button>
  );

  return (
    <Card className="overflow-hidden">
      <div className="border-b p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="font-semibold">All customers and their agent</div>
            <div className="mt-1 text-sm text-muted-foreground">From the Dealer Portal's agent mapping. Archived accounts are left out.</div>
          </div>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="sm" onClick={refresh} disabled={refreshing} title="Read the agent mapping from the Dealer Portal again (about a minute)"><RefreshCw className={cn(refreshing && 'animate-spin')} />{refreshing ? 'Reading portal…' : 'Read from portal'}</Button>
            <Button variant="outline" size="sm" onClick={csv} disabled={!data || !data.matched} title="Download this filtered list"><Download />CSV</Button>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          {tile('All customers', c && c.total, { mapping: 'all', gst: 'all', phone: 'all', agent: '' }, f.mapping === 'all' && f.gst === 'all' && f.phone === 'all' && !f.agent)}
          {tile('Mapped to sales agent', c && c.agent, { mapping: 'agent' }, f.mapping === 'agent', 'text-ok')}
          {tile('Not mapped', c && c.none, { mapping: 'none' }, f.mapping === 'none', 'text-bad')}
          {tile('Agent not on our team', c && c.other, { mapping: 'other' }, f.mapping === 'other', 'text-wait')}
          {tile('With GST', c && c.gst, { gst: 'yes' }, f.gst === 'yes')}
          {tile('No GST', c && c.noGst, { gst: 'no' }, f.gst === 'no')}
          {tile('No phone', c && c.noPhone, { phone: 'no' }, f.phone === 'no')}
        </div>

        <div className="mt-3 grid gap-2 md:grid-cols-[minmax(0,1.4fr)_repeat(4,minmax(0,1fr))]">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input className="pl-9" placeholder="Search name, mobile, GST, city…" value={f.q} onChange={set('q')} />
          </div>
          <Select value={f.mapping} onChange={set('mapping')} aria-label="Agent mapping">
            {MAPPING.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
          <Select value={f.gst} onChange={set('gst')} aria-label="GST">
            <option value="all">GST: any</option>
            <option value="yes">With GST</option>
            <option value="no">No GST</option>
          </Select>
          <Select value={f.phone} onChange={set('phone')} aria-label="Phone">
            <option value="all">Phone: any</option>
            <option value="yes">With phone</option>
            <option value="no">No phone</option>
          </Select>
          <Select value={f.agent} onChange={set('agent')} aria-label="Sales agent">
            <option value="">Agent: any</option>
            {(agents || []).filter((a) => a.salesTeam).sort((x, y) => String(x.name || '').localeCompare(String(y.name || ''))).map((a) => <option key={a.phone} value={a.phone}>{a.name || fmtPhone(a.phone)}</option>)}
          </Select>
        </div>
        <div className="mt-2 text-xs text-muted-foreground">
          {data && data.at ? <>Portal mapping read {when(data.at)}{data.loading ? ' · reading again…' : ''}</> : data && data.loading ? 'Reading the portal mapping… (about a minute)' : ''}
        </div>
      </div>

      {err ? <div className="border-b bg-bad-bg px-4 py-2.5 text-sm text-bad">{err}</div> : null}

      {rows === null ? (
        <div className="space-y-2 p-4"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /></div>
      ) : rows.length ? (
        <div className="max-h-[640px] overflow-auto scroll-thin">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-muted text-left text-xs text-muted-foreground">
              <tr><th className="px-4 py-2">Customer</th><th className="px-4 py-2">Mobile</th><th className="px-4 py-2">GST</th><th className="px-4 py-2">City</th><th className="px-4 py-2">Agent</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b align-top">
                  <td className="px-4 py-2.5">
                    <div className="font-medium">{r.name || <span className="text-muted-foreground">No name</span>}</div>
                    <div className="text-xs text-muted-foreground">account {r.id}</div>
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap">{r.phone ? fmtPhone(r.phone) : <Badge variant="wait">No phone</Badge>}</td>
                  <td className="px-4 py-2.5 font-mono text-xs">{r.gst || <Badge variant="secondary">No GST</Badge>}</td>
                  <td className="px-4 py-2.5 text-xs">{[r.city, r.state].filter(Boolean).join(', ') || '—'}</td>
                  <td className="px-4 py-2.5">
                    {r.mapping === 'agent' ? <Badge variant="ok">{r.agent}</Badge>
                      : r.mapping === 'other' ? <Badge variant="wait" title="The portal names an agent who is not on our sales team">{r.portalAgentName || r.portalAgent}</Badge>
                      : <Badge variant="bad" title={r.placeholder ? 'The portal says ' + (r.portalAgentName || r.portalAgent) + ', which is not a person' : 'No agent on the portal'}>{r.placeholder ? 'Not mapped · ' + (r.portalAgentName || r.portalAgent) : 'Not mapped'}</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="p-10 text-center text-sm text-muted-foreground">{data && data.loading ? 'Reading the portal mapping…' : 'No customer matches these filters.'}</div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2 text-xs text-muted-foreground">
        <span>{data ? (data.matched ? `${(offset + 1).toLocaleString('en-IN')}–${Math.min(offset + PAGE, data.matched).toLocaleString('en-IN')} of ${data.matched.toLocaleString('en-IN')} customers` : '0 customers') : ''}</span>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" onClick={() => setOffset((o) => Math.max(0, o - PAGE))} disabled={!offset}><ChevronLeft />Prev</Button>
          <Button variant="ghost" size="sm" onClick={() => setOffset((o) => o + PAGE)} disabled={!data || offset + PAGE >= data.matched}>Next<ChevronRight /></Button>
        </div>
      </div>
    </Card>
  );
}
