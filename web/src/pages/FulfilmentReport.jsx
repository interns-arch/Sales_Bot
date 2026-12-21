import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Download, Loader2, RefreshCw, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/table';
import { cn } from '@/lib/utils';

// ENQUIRY VS FULFILMENT, LIVE AND EARLIER DAYS (founder, 19 Dec: "i want on dashbaord to see live enq vs fullfilment
// report and i can see previous report also, make this in customer priority tab"). The 9 pm PDF's figures
// (core/fulfilmentView): today read again every 30 seconds, any earlier day from the list or the calendar.
const num = (v) => (Number(v) || 0).toLocaleString('en-IN');
const dayName = (ymd, o = { weekday: 'short', day: '2-digit', month: 'short' }) => new Date(ymd + 'T12:00:00').toLocaleDateString('en-IN', o);
const brandName = (b) => (b === 'OTHER' ? 'Other / brand not known' : b);
const STOCK = { available: ['In stock', 'bg-ok-bg text-ok'], partial: ['Part stock', 'bg-wait-bg text-wait'], na: ['Out of stock', 'bg-bad-bg text-bad'] };

// In stock, part stock and out of stock as one bar; the figures stand beside it.
function Split({ r, className }) {
  const n = r.enquiries || 0;
  return (
    <span className={cn('flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-muted', className)} aria-hidden>
      {n ? [['inStock', 'bg-ok'], ['partStock', 'bg-wait'], ['outOfStock', 'bg-bad']].map(([k, c]) => (r[k] ? <span key={k} className={c} style={{ width: (r[k] / n) * 100 + '%' }} /> : null)) : null}
    </span>
  );
}

export default function FulfilmentReport({ dashKey }) {
  const [day, setDay] = useState(''); // '' = today, live
  const [only, setOnly] = useState(false); // priority customers only
  const [r, setR] = useState(null);
  const [hist, setHist] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [open, setOpen] = useState({});
  const [q, setQ] = useState('');
  const [missed, setMissed] = useState(false);
  const seq = useRef(0);

  const call = async (url) => {
    const res = await fetch(url, { credentials: 'same-origin', headers: dashKey ? { 'x-dashboard-key': dashKey } : {} });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Something went wrong. Try again.');
    return res;
  };
  const query = (d = day) => '?' + new URLSearchParams({ ...(d ? { day: d } : {}), ...(only ? { priority: '1' } : {}) });
  const load = async (quiet = false) => {
    const n = ++seq.current;
    if (!quiet) setBusy(true);
    try {
      const [a, b] = await Promise.all([call('/api/fulfilment' + query()).then((x) => x.json()), call('/api/fulfilment/days' + query('')).then((x) => x.json())]);
      if (n !== seq.current) return;
      setR(a); setHist(b); setErr('');
    } catch (e) {
      if (n === seq.current) setErr(e.message === 'Failed to fetch' ? 'The server did not answer. Trying again shortly.' : e.message);
    } finally {
      if (n === seq.current) setBusy(false);
    }
  };
  useEffect(() => { setR(null); setOpen({}); load(); }, [day, only]);
  // Today is live: read again every 30 seconds while the page is in view, and at once when it comes back.
  useEffect(() => {
    if (day) return;
    const go = () => document.visibilityState === 'visible' && load(true);
    const t = setInterval(go, 30000);
    document.addEventListener('visibilitychange', go);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', go); };
  }, [day, only]);

  const pdf = async () => {
    setPdfBusy(true);
    try {
      const res = await call('/api/fulfilment/pdf' + query());
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await res.blob());
      a.download = ((res.headers.get('content-disposition') || '').match(/filename="([^"]+)"/) || [])[1] || 'Enquiry vs fulfilment.pdf';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) { setErr(e.message); } finally { setPdfBusy(false); }
  };

  // Search and "not fulfilled" pick the parts listed; the figures above stay the whole day's.
  const t = q.trim().toLowerCase();
  const brands = useMemo(() => ((r && r.brands) || [])
    .map((b) => ({ ...b, shown: b.parts.filter((p) => (!missed || p.out > 0) && (!t || [b.brand, p.part, p.name, ...p.asks.map((a) => a.who)].join(' ').toLowerCase().includes(t))) }))
    .filter((b) => b.shown.length), [r, t, missed]);
  const total = r && r.total;
  const today = hist && hist.today;
  const pick = (d) => setDay(!d || d === today ? '' : d);
  const oldest = hist && hist.days.length ? hist.days[hist.days.length - 1].ymd : undefined;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <Card className="min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          <div className="min-w-0 basis-full sm:flex-1 sm:basis-0">
            <div className="flex flex-wrap items-center gap-2 text-[14px] font-semibold">
              Enquiry vs fulfilment
              {!day ? <Badge variant="secondary" className="gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-ok" />Live today</Badge> : <Badge variant="secondary">{dayName(day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</Badge>}
            </div>
            <div className="text-[12px] text-muted-foreground">
              {!day ? `Updates every 30 seconds${r ? ' · last ' + new Date(r.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : ''}` : 'The whole day. The 9 pm PDF had enquiries up to 9 pm.'}
            </div>
          </div>
          {day ? <Button variant="outline" size="sm" className="h-8" onClick={() => setDay('')}>Back to today</Button> : null}
          <Input type="date" value={day || today || ''} min={oldest} max={today} onChange={(e) => e.target.value && pick(e.target.value)} className="h-8 w-auto" aria-label="Report day" />
          <Button variant="outline" size="sm" className="h-8" disabled={pdfBusy || !r} onClick={pdf}>{pdfBusy ? <Loader2 className="animate-spin" /> : <Download />}PDF</Button>
          <Button variant="ghost" size="sm" className="h-8" disabled={busy} onClick={() => load()}><RefreshCw className={busy ? 'animate-spin' : ''} />Refresh</Button>
        </div>
        {err ? <div role="alert" className="border-b bg-bad-bg px-3 py-2 text-[12.5px] text-bad">{err}</div> : null}
        {!r ? (err ? null : <div className="space-y-3 p-3">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>) : (
          <>
            <div className="grid grid-cols-2 gap-x-4 gap-y-3 border-b p-3 sm:grid-cols-5">
              {[['Fulfilled', total.pct + '%', ''], ['Enquiries', num(total.enquiries), ''], ['In stock', num(total.inStock), 'bg-ok'], ['Part stock', num(total.partStock), 'bg-wait'], ['Out of stock', num(total.outOfStock), 'bg-bad']].map(([k, v, c]) => (
                <div key={k}>
                  <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">{c ? <span className={cn('h-2 w-2 rounded-full', c)} /> : null}{k}</div>
                  <div className="num text-[22px] font-semibold leading-tight">{v}</div>
                </div>
              ))}
              <Split r={total} className="col-span-full" />
            </div>
            <div className="flex flex-wrap items-center gap-2 border-b p-3">
              <div className="relative min-w-[180px] flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Part number, name, brand or customer" className="h-8 pl-8" aria-label="Search the report" />
              </div>
              <label className="flex cursor-pointer items-center gap-1.5 text-[12.5px]"><input type="checkbox" checked={missed} onChange={(e) => setMissed(e.target.checked)} />Not fulfilled only</label>
              <label className="flex cursor-pointer items-center gap-1.5 text-[12.5px]"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />Priority customers only</label>
            </div>
            {!brands.length ? (
              <div className="p-10 text-center text-sm text-muted-foreground">
                {total.enquiries ? 'No part matches.' : only ? 'No enquiries from priority customers on this day. Add customers under Priority list.' : day ? 'No part enquiries on this day.' : 'No part enquiries yet today.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-[13px]">
                  <thead className="text-[12px] text-muted-foreground">
                    <tr className="border-b">
                      <th className="px-3 py-2 text-left font-medium">Brand</th>
                      {['Enquiries', 'In stock', 'Part stock', 'Out of stock', 'Fulfilled'].map((h) => <th key={h} className="px-3 py-2 text-right font-medium">{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {brands.map((b) => {
                      const on = open[b.brand] || Boolean(t);
                      return (
                        <Fragment key={b.brand}>
                          <tr className="border-b">
                            <td className="p-0">
                              <button type="button" aria-expanded={on} onClick={() => setOpen((o) => ({ ...o, [b.brand]: !o[b.brand] }))} className="flex w-full items-center gap-1.5 px-3 py-2.5 text-left font-medium hover:text-primary">
                                {on ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                                <span>{brandName(b.brand)}<span className="ml-1.5 font-normal text-muted-foreground">{num(b.shown.length)} part{b.shown.length === 1 ? '' : 's'}</span></span>
                              </button>
                            </td>
                            {[b.enquiries, b.inStock, b.partStock, b.outOfStock].map((v, i) => <td key={i} className="num px-3 py-2.5 text-right">{num(v)}</td>)}
                            <td className="num px-3 py-2.5 text-right font-semibold">{b.pct}%</td>
                          </tr>
                          {on ? (
                            <tr className="border-b bg-muted/30">
                              <td colSpan={6} className="p-0">
                                <div className="divide-y divide-border/70">
                                  {b.shown.map((p) => (
                                    <div key={p.part} className="grid gap-x-4 gap-y-1 py-2 pl-9 pr-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                                      <div className="min-w-0">
                                        <div className="num break-words font-medium">{p.part}</div>
                                        <div className="break-words text-[12px] text-muted-foreground">{(p.name || 'No name kept').replace(/\s*\|\s*$/, '')}</div>
                                      </div>
                                      <div className="space-y-1">
                                        {p.asks.map((a, i) => (
                                          <div key={i} className="flex items-center gap-2 text-[12.5px]">
                                            <span className="min-w-0 flex-1 break-words">{a.who}</span>
                                            <span className="num shrink-0 text-muted-foreground">Qty {num(a.qty)}</span>
                                            <span className={cn('w-[84px] shrink-0 rounded px-1.5 py-0.5 text-center text-[11.5px] font-medium', STOCK[a.outcome][1])}>{STOCK[a.outcome][0]}</span>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <div className="border-t px-3 py-2 text-[12px] text-muted-foreground">
              Fulfilled = full quantity in stock ÷ enquiries. The same customer asking the same part again that day counts once ({num(r.repeats)} left out). {num(r.notIdentified)} not matched to a part, not counted.
            </div>
          </>
        )}
      </Card>

      <Card className="h-fit overflow-hidden">
        <div className="border-b p-3">
          <div className="text-[14px] font-semibold">Previous reports</div>
          <div className="text-[12px] text-muted-foreground">{only ? 'Priority customers only. ' : ''}Pick a day to open it.</div>
        </div>
        <div className="max-h-[640px] divide-y overflow-y-auto scroll-thin">
          {!hist ? <div className="space-y-3 p-3">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-9 w-full" />)}</div>
            : hist.days.map((d) => {
              const on = d.ymd === (day || today);
              return (
                <button key={d.ymd} type="button" onClick={() => pick(d.ymd)} aria-current={on ? 'date' : undefined} className={cn('block w-full px-3 py-2 text-left transition-colors hover:bg-muted/60', on && 'bg-primary-soft')}>
                  <span className="flex items-baseline justify-between gap-2 text-[13px]">
                    <span className="font-medium">{d.ymd === today ? 'Today' : dayName(d.ymd)}</span>
                    <span className="num text-[12px] text-muted-foreground">{num(d.inStock)} of {num(d.enquiries)} · <b className="font-semibold text-foreground">{d.enquiries ? d.pct + '%' : '—'}</b></span>
                  </span>
                  <Split r={d} className="mt-1.5" />
                </button>
              );
            })}
        </div>
      </Card>
    </div>
  );
}
