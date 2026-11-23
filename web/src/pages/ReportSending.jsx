import { useEffect, useMemo, useState } from 'react';
import { FileText, Loader2, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { People } from '@/pages/Approvals.jsx';

// REPORT SENDING (founder, 19 Nov: on the Agent / customer report tab): who gets each report on WhatsApp and at what
// time. GET / PUT /api/report-recipients (core/reportRecipients), Super Admin only.
const clone = (x) => JSON.parse(JSON.stringify(x));

export default function ReportSending({ dashKey }) {
  const [saved, setSaved] = useState(null);
  const [reports, setReports] = useState(null);
  const [agents, setAgents] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const req = async (method, body) => {
    const r = await fetch('/api/report-recipients', { method, credentials: 'same-origin', headers: { ...(dashKey ? { 'x-dashboard-key': dashKey } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || j.why || 'HTTP ' + r.status);
    return j;
  };
  const take = (j) => { setSaved(j.reports || {}); setReports(clone(j.reports || {})); setAgents(j.agents || []); };
  useEffect(() => { req('GET').then(take).catch((e) => setErr(e.message)); }, []);
  const dirty = useMemo(() => saved && reports && JSON.stringify(saved) !== JSON.stringify(reports), [saved, reports]);
  const save = async () => {
    setBusy(true); setErr(''); setMsg('');
    try {
      take(await req('PUT', { reports: Object.fromEntries(Object.entries(reports).map(([k, r]) => [k, { to: r.to || {}, time: r.time }])) }));
      setMsg('Saved — the next report goes to these numbers at this time.');
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  if (err && !reports) return <Card className="p-4 text-sm text-bad">{err}</Card>;
  if (!reports) return null;
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b p-4">
        <div>
          <div className="flex items-center gap-2 text-base font-semibold"><FileText className="h-4 w-4" />Report sending</div>
          <div className="text-sm text-muted-foreground">The bot sends each report on WhatsApp to these numbers only. Add or remove a number, then Save.</div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setReports(clone(saved))} disabled={!dirty || busy}>Discard</Button>
          <Button size="sm" onClick={save} disabled={!dirty || busy}>{busy ? <Loader2 className="animate-spin" /> : <Save />}Save</Button>
        </div>
        {err ? <div className="w-full rounded-md bg-bad-bg px-3 py-2 text-sm text-bad">{err}</div> : null}
        {msg && !dirty ? <div className="w-full rounded-md bg-ok-bg px-3 py-2 text-sm text-ok">{msg}</div> : null}
        {dirty ? <div className="w-full text-xs text-wait">Not saved yet.</div> : null}
      </div>
      <div className="divide-y">
        {Object.entries(reports).map(([rk, r]) => (
          <div key={rk} className="p-4">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="font-medium">{r.name}</span>
              <span className="text-xs text-muted-foreground">{r.days} at</span>
              <Input type="time" className="h-8 w-28 text-xs" value={r.time || ''} onChange={(e) => { const v = e.target.value; setReports((x) => ({ ...x, [rk]: { ...x[rk], time: v } })); }} />
              <span className="text-xs text-muted-foreground">India time</span>
              {r.fromServer ? <Badge variant="wait" title="Not saved here yet — the server setting is used">server setting</Badge> : null}
            </div>
            <People tone="notify" value={r.to} agents={agents} empty="Nobody — this report is not sent" onChange={(v) => setReports((x) => ({ ...x, [rk]: { ...x[rk], to: v, fromServer: false } }))} />
          </div>
        ))}
      </div>
    </Card>
  );
}
