import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Download, Loader2, Plus, Save, Send, Upload, X, Clock, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input, Select } from '@/components/ui/input';
import { fmtPhone } from '@/lib/utils';

// BEAT ROUTES (founder, 19 Nov): choose the agent; upload the CSV / Excel (Customer Name, Phone Number, Agent Name, Days,
// Full Address) or add customers one by one from the Dealer Portal; every customer is matched to its portal account;
// one mapped to another agent is highlighted, with a button to ask the Super Admin to map it to this agent; Save. And
// the time the beat route goes each morning. Super Admin only (core/beatStore, /api/beats).
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ORDER = [1, 2, 3, 4, 5, 6, 0];

export default function Beats({ dashKey }) {
  const [agents, setAgents] = useState([]);
  const [agent, setAgent] = useState('');
  const [time, setTime] = useState('');
  const [savedTime, setSavedTime] = useState('');
  const [rows, setRows] = useState(null);
  const [info, setInfo] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [q, setQ] = useState('');
  const [found, setFound] = useState([]);
  const [addDay, setAddDay] = useState('1');
  const [reason, setReason] = useState('');
  const [sentReq, setSentReq] = useState({});
  const fileRef = useRef(null);
  const headers = (json) => ({ ...(dashKey ? { 'x-dashboard-key': dashKey } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}) });
  const req = async (url, opts = {}) => {
    const r = await fetch(url, { ...opts, credentials: 'same-origin', headers: headers(Boolean(opts.body)) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || j.why || 'HTTP ' + r.status);
    return j;
  };
  const loadAgent = async (a) => {
    setErr(''); setMsg(''); setDirty(false); setSentReq({});
    try {
      const j = await req('/api/beats' + (a ? '?agent=' + encodeURIComponent(a) : ''));
      setAgents(j.agents || []); setTime(j.time || ''); setSavedTime(j.time || '');
      setRows(a ? (j.beat && j.beat.customers) || [] : null);
      setInfo(a ? j.beat : null);
    } catch (e) { setErr(e.message); }
  };
  useEffect(() => { loadAgent(''); }, []);
  useEffect(() => {
    if (!agent || q.trim().length < 2) { setFound([]); return; }
    const t = setTimeout(() => req('/api/beats/customers?q=' + encodeURIComponent(q.trim())).then((j) => setFound(j.customers || [])).catch(() => setFound([])), 250);
    return () => clearTimeout(t);
  }, [q, agent]);
  const me = agents.find((a) => a.phone === agent) || null;
  useEffect(() => { if (me && !reason) setReason(`In ${me.name}'s beat route`); }, [agent]);

  const others = useMemo(() => (rows || []).filter((r) => r.otherAgent && r.accountId), [rows]);
  const counts = useMemo(() => {
    const c = {};
    for (const r of rows || []) if (r.day != null) c[r.day] = (c[r.day] || 0) + 1;
    return c;
  }, [rows]);

  const upload = async (f) => {
    if (!f || !agent) return;
    setBusy('upload'); setErr(''); setMsg('');
    try {
      const b64 = await new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
        fr.onerror = () => reject(new Error('the file could not be read'));
        fr.readAsDataURL(f);
      });
      const j = await req('/api/beats/parse', { method: 'POST', body: JSON.stringify({ agent, filename: f.name, file: b64 }) });
      setRows(j.rows || []); setDirty(true); setInfo({ source: f.name });
      const miss = (j.rows || []).filter((r) => !r.accountId).length;
      setMsg(`${(j.rows || []).length} customer(s) read from ${f.name}${miss ? ` — ${miss} not found on the portal` : ''}. Check, then Save.`);
    } catch (e) { setErr(e.message); }
    setBusy('');
    if (fileRef.current) fileRef.current.value = '';
  };
  const template = async () => {
    const r = await fetch('/api/beats/template', { credentials: 'same-origin', headers: headers(false) });
    const blob = await r.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'Beat route template.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  const addOne = (c) => {
    const mapped = c.agent || null;
    const other = Boolean(mapped && me && mapped.toLowerCase() !== String(me.name).toLowerCase());
    setRows((x) => [...(x || []), { name: c.name, phones: c.phone ? [c.phone] : [], day: Number(addDay), address: c.city || '', accountId: c.id, portalName: c.name, portalPhone: c.phone, mappedAgent: mapped, match: 'chosen', otherAgent: other, warn: other ? `Mapped to ${mapped} on the portal, not ${me.name}` : !mapped ? 'No agent on the portal' : null }]);
    setDirty(true); setQ(''); setFound([]);
  };
  const save = async () => {
    setBusy('save'); setErr(''); setMsg('');
    try {
      const j = await req('/api/beats', { method: 'PUT', body: JSON.stringify({ agent, source: (info && info.source) || 'dashboard', rows: (rows || []).map((r) => ({ name: r.portalName || r.name, phones: r.phones, day: r.day, address: r.address, area: r.area, accountId: r.accountId })) }) });
      setMsg(`Saved — ${j.count} customer(s) in ${me ? me.name : 'the agent'}'s beat route.`);
      await loadAgent(agent);
    } catch (e) { setErr(e.message); }
    setBusy('');
  };
  const saveTime = async () => {
    setBusy('time'); setErr('');
    try { const j = await req('/api/beats/time', { method: 'PUT', body: JSON.stringify({ time }) }); setSavedTime(j.time); setTime(j.time); setMsg(`The beat route now goes every morning at ${j.time}.`); } catch (e) { setErr(e.message); }
    setBusy('');
  };
  const askMapping = async () => {
    if (!others.length || !me || reason.trim().length < 3) return;
    setBusy('map'); setErr('');
    const out = { ...sentReq };
    for (const r of others) {
      if (out[r.accountId]) continue;
      try {
        const j = await req('/api/agent-change', { method: 'POST', body: JSON.stringify({ accountId: r.accountId, agentPhone: me.phone, reason: reason.trim() }) });
        out[r.accountId] = { ok: true, id: j.request && j.request.id };
      } catch (e) { out[r.accountId] = { ok: false, why: e.message }; }
    }
    setSentReq(out);
    const ok = Object.values(out).filter((x) => x.ok).length;
    setMsg(`${ok} mapping request(s) sent to the Super Admin — see Sales agents › Change a customer's agent.`);
    setBusy('');
  };

  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-end gap-3 p-4">
        <div>
          <div className="mb-1 text-xs font-medium text-muted-foreground">Sales agent</div>
          <Select className="h-9 min-w-[14rem]" value={agent} onChange={(e) => { setAgent(e.target.value); setReason(''); loadAgent(e.target.value); }}>
            <option value="">Choose an agent…</option>
            {agents.map((a) => <option key={a.phone} value={a.phone}>{a.name}</option>)}
          </Select>
        </div>
        <span className="mx-1 h-9 w-px bg-border" />
        <div>
          <div className="mb-1 flex items-center gap-1 text-xs font-medium text-muted-foreground"><Clock className="h-3.5 w-3.5" />Beat route goes every morning at (India time)</div>
          <div className="flex items-center gap-2">
            <Input type="time" className="h-9 w-32" value={time} onChange={(e) => setTime(e.target.value)} />
            <Button size="sm" variant="outline" onClick={saveTime} disabled={!time || time === savedTime || busy === 'time'}>{busy === 'time' ? <Loader2 className="animate-spin" /> : <Save />}Save time</Button>
          </div>
        </div>
        <div className="ml-auto">
          <Button size="sm" variant="ghost" onClick={template}><Download />Empty template</Button>
        </div>
        {err ? <div className="w-full rounded-md bg-bad-bg px-3 py-2 text-sm text-bad">{err}</div> : null}
        {msg ? <div className="w-full rounded-md bg-ok-bg px-3 py-2 text-sm text-ok">{msg}</div> : null}
      </Card>

      {!agent ? <Card className="p-10 text-center text-sm text-muted-foreground">Choose a sales agent to see or set his beat route.</Card> : (
        <>
          <Card className="grid gap-4 p-4 md:grid-cols-2">
            <div>
              <div className="mb-1 font-medium">1. Upload the beat file</div>
              <div className="mb-2 text-xs text-muted-foreground">CSV or Excel with the columns Customer Name, Phone Number, Agent Name, Days, Full Address (the empty template above). It replaces the list below until you Save.</div>
              <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={(e) => upload(e.target.files && e.target.files[0])} />
              <Button variant="outline" onClick={() => fileRef.current && fileRef.current.click()} disabled={busy === 'upload'}>{busy === 'upload' ? <Loader2 className="animate-spin" /> : <Upload />}Upload file</Button>
            </div>
            <div className="relative">
              <div className="mb-1 font-medium">2. Add a customer from the Dealer Portal</div>
              <div className="flex gap-2">
                <Input placeholder="Customer name, mobile or account id" value={q} onChange={(e) => setQ(e.target.value)} />
                <Select className="w-24" value={addDay} onChange={(e) => setAddDay(e.target.value)}>
                  {ORDER.map((d) => <option key={d} value={d}>{DAYS[d]}</option>)}
                </Select>
              </div>
              {found.length ? (
                <div className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-md border bg-background shadow">
                  {found.map((c) => (
                    <button key={c.id} type="button" className="block w-full px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => addOne(c)}>
                      <Plus className="mr-1 inline h-3.5 w-3.5" /><b>{c.name}</b> <span className="text-muted-foreground">#{c.id}{c.phone ? ' · ' + fmtPhone(c.phone) : ''}{c.city ? ' · ' + c.city : ''} · agent: {c.agent || 'none'}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </Card>

          {others.length ? (
            <Card className="border-wait p-4">
              <div className="flex items-center gap-2 font-medium text-wait"><AlertTriangle className="h-4 w-4" />{others.length} customer(s) in this beat are mapped to another agent on the Dealer Portal</div>
              <div className="mt-1 text-sm text-muted-foreground">Their payments, approvals and enquiries follow the portal mapping. Send a request to the Super Admin to map them to {me ? me.name : 'this agent'}?</div>
              {/* WHICH ONES, AND WHOSE THEY ARE NOW (founder, 19 Nov: "here also give drop down to see customer name and current agent mapped on portal"). */}
              <details className="mt-2 rounded-md border bg-background">
                <summary className="cursor-pointer select-none px-3 py-2 text-sm font-medium">
                  See the {others.length} customer(s) and their agent on the portal
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    {Object.entries(others.reduce((m, r) => ({ ...m, [r.mappedAgent]: (m[r.mappedAgent] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1]).map(([a, n]) => `${a} ${n}`).join(' · ')}
                  </span>
                </summary>
                <div className="max-h-80 overflow-auto border-t">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-muted text-left text-xs text-muted-foreground">
                      <tr><th className="px-3 py-1.5">Customer</th><th className="px-2 py-1.5">Day</th><th className="px-2 py-1.5">Agent on the portal now</th><th className="px-2 py-1.5">Request</th></tr>
                    </thead>
                    <tbody>
                      {[...others].sort((a, b) => String(a.mappedAgent).localeCompare(String(b.mappedAgent)) || String(a.portalName || a.name).localeCompare(String(b.portalName || b.name))).map((r) => (
                        <tr key={r.accountId} className="border-t">
                          <td className="px-3 py-1.5">{r.portalName || r.name} <span className="text-xs text-muted-foreground">#{r.accountId}</span></td>
                          <td className="px-2 py-1.5">{r.day == null ? '—' : DAYS[r.day]}</td>
                          <td className="px-2 py-1.5"><b>{r.mappedAgent}</b> → {me ? me.name : ''}</td>
                          <td className="px-2 py-1.5 text-xs">{sentReq[r.accountId] ? (sentReq[r.accountId].ok ? <span className="text-ok">sent{sentReq[r.accountId].id ? ' · ' + sentReq[r.accountId].id : ''}</span> : <span className="text-bad">{sentReq[r.accountId].why}</span>) : <span className="text-muted-foreground">not sent</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Input className="h-9 max-w-md" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (the Super Admin sees it)" />
                <Button onClick={askMapping} disabled={busy === 'map' || reason.trim().length < 3}>{busy === 'map' ? <Loader2 className="animate-spin" /> : <Send />}Send {others.length} mapping request(s)</Button>
              </div>
            </Card>
          ) : null}

          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b p-4">
              <div>
                <div className="font-semibold">{me ? me.name : ''}'s beat route — {(rows || []).length} customer(s)</div>
                <div className="text-xs text-muted-foreground">
                  {ORDER.map((d) => `${DAYS[d]} ${counts[d] || 0}`).join(' · ')}
                  {info && info.source ? ` · from ${info.source}${info.importedAt ? ' (' + info.importedAt + ')' : ''}` : ''}
                  {info && info.fromDashboard === false && (rows || []).length ? ' · built-in file' : ''}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {dirty ? <span className="text-xs text-wait">Not saved yet.</span> : null}
                <Button variant="outline" size="sm" onClick={() => loadAgent(agent)} disabled={!dirty}>Discard</Button>
                <Button size="sm" onClick={save} disabled={!dirty || busy === 'save' || !(rows || []).length}>{busy === 'save' ? <Loader2 className="animate-spin" /> : <Save />}Save beat route</Button>
              </div>
            </div>
            {!(rows || []).length ? <div className="p-8 text-center text-sm text-muted-foreground">No beat route yet — upload the file or add customers.</div> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                    <tr><th className="px-3 py-2">Day</th><th className="px-2 py-2">Customer</th><th className="px-2 py-2">Phone</th><th className="px-2 py-2">On the Dealer Portal</th><th className="px-2 py-2">Portal agent</th><th className="px-2 py-2" /></tr>
                  </thead>
                  <tbody>
                    {[...(rows || [])].map((r, i) => ({ r, i })).sort((a, b) => ORDER.indexOf(a.r.day) - ORDER.indexOf(b.r.day)).map(({ r, i }) => (
                      <tr key={i} className={'border-t align-top ' + (r.otherAgent ? 'bg-wait-bg/40' : !r.accountId ? 'bg-bad-bg/30' : '')}>
                        <td className="px-3 py-2">
                          <Select className="h-8 w-20 text-xs" value={r.day == null ? '' : String(r.day)} onChange={(e) => { const v = e.target.value; setRows((x) => x.map((y, j) => (j === i ? { ...y, day: v === '' ? null : Number(v), warn: v === '' ? y.warn : y.warn && /No visit day/.test(y.warn) ? null : y.warn } : y))); setDirty(true); }}>
                            <option value="">—</option>
                            {ORDER.map((d) => <option key={d} value={d}>{DAYS[d]}</option>)}
                          </Select>
                        </td>
                        <td className="px-2 py-2">{r.name}{r.address ? <div className="max-w-xs truncate text-xs text-muted-foreground" title={r.address}>{r.address}</div> : null}</td>
                        <td className="px-2 py-2 whitespace-nowrap">{(r.phones || []).map(fmtPhone).join(', ')}</td>
                        <td className="px-2 py-2">{r.accountId ? <span>{r.portalName} <span className="text-xs text-muted-foreground">#{r.accountId}{r.match === 'name' ? ' · by name' : ''}</span></span> : <Badge variant="bad">not found</Badge>}</td>
                        <td className="px-2 py-2">
                          {r.mappedAgent || <span className="text-muted-foreground">none</span>}
                          {r.otherAgent ? <div className="text-xs text-wait"><AlertTriangle className="mr-1 inline h-3 w-3" />not {me ? me.name : 'this agent'}{sentReq[r.accountId] ? (sentReq[r.accountId].ok ? ' · request sent' : ' · ' + sentReq[r.accountId].why) : ''}</div> : null}
                          {r.warn && !r.otherAgent && r.accountId ? <div className="text-xs text-muted-foreground">{r.warn}</div> : null}
                        </td>
                        <td className="px-2 py-2"><button type="button" className="opacity-60 hover:opacity-100" title="Remove from the beat" onClick={() => { setRows((x) => x.filter((_, j) => j !== i)); setDirty(true); }}><X className="h-4 w-4" /></button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
