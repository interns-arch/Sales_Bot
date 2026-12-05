import { useEffect, useMemo, useState } from 'react';
import { Download, FileText, FileSpreadsheet, Search, Loader2, RefreshCw, Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/table';

// TODAY'S STOCK (founder, 28 Nov): the warehouse report's complete file and each brand's PDF, to download
// (core/stockLists). Yesterday's goes at 10:29; from 10:30 the bot looks every 5 minutes until today's is in.
const dmy = (iso) => {
  const [y, m, d] = String(iso || '').slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : '';
};
const time = (iso) => {
  try { return new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }); } catch { return ''; }
};

export default function StockLists({ dashKey }) {
  const [s, setS] = useState(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');
  const headers = dashKey ? { 'x-dashboard-key': dashKey } : {};
  const load = () => {
    setErr('');
    fetch('/api/stock-lists', { credentials: 'same-origin', headers })
      .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status); setS(j); })
      .catch((e) => { setErr(e.message); setS({ date: null, brands: [] }); });
  };
  useEffect(load, []);
  const download = async (url, name, id) => {
    setBusy(id);
    try {
      const r = await fetch(url, { credentials: 'same-origin', headers });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || 'HTTP ' + r.status); }
      const cd = r.headers.get('Content-Disposition') || '';
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (cd.match(/filename="([^"]+)"/) || [])[1] || name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) {
      alert(e.message);
    }
    setBusy('');
  };
  const shown = useMemo(() => (s ? s.brands.filter((b) => !q.trim() || b.brand.includes(q.trim().toUpperCase())) : []), [s, q]);

  if (!s) return <div className="space-y-3"><Skeleton className="h-28 w-full" /><Skeleton className="h-64 w-full" /></div>;
  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 font-semibold">
            Today's stock
            {s.date ? <Badge variant="ok">{dmy(s.date)}</Badge> : <Badge variant="wait">Not in yet</Badge>}
          </div>
          <div className="text-sm text-muted-foreground">
            {s.date
              ? `${(s.warehouse || '').replace(/\b\w+/g, (x) => x[0] + x.slice(1).toLowerCase())} · ${s.source || ''} · ${Number(s.rows || 0).toLocaleString('en-IN')} parts in stock · ${s.brands.length} brands · made ${time(s.builtAt)}`
              : "Yesterday's list is deleted at 10:29. From 10:30 the bot checks the stock mail every 5 minutes until today's report is in."}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={load}><RefreshCw />Refresh</Button>
          {s.full ? (
            <Button size="sm" onClick={() => download('/api/stock-lists/full', s.full.name, 'full')} disabled={busy === 'full'}>
              {busy === 'full' ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />}Complete stock file
            </Button>
          ) : null}
        </div>
        {s.date ? (
          <div className="w-full rounded-md border px-3 py-2 text-xs">
            <div className="font-semibold uppercase tracking-wide text-muted-foreground">Made from</div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
              <FileSpreadsheet className="h-3.5 w-3.5 text-primary" />
              <b className="break-all">{s.full ? s.full.name : 'the stock file'}</b>
              <span className="text-muted-foreground">— the {(s.warehouse || '').replace(/\b\w+/g, (x) => x[0] + x.slice(1).toLowerCase())} / {s.source} row of the mail “{s.subject || 'Warehouse-wise Stock Report'}”{s.mailAt ? `, received ${time(s.mailAt)}` : ''}</span>
            </div>
          </div>
        ) : null}
        {err ? <div className="w-full rounded-md bg-bad-bg px-3 py-2 text-sm text-bad">{err}</div> : null}
        <div className="flex w-full items-start gap-2 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          For reference only. The bot sends these lists when someone asks ("maruti ka stock list"), but never uses them for a part's stock or MRP — those it always checks live on the portal.
        </div>
      </Card>

      {s.date ? (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b p-4">
            <div className="font-medium">Brand-wise lists <span className="text-sm font-normal text-muted-foreground">({shown.length})</span></div>
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input className="h-9 pl-8" placeholder="Search a brand" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
          </div>
          {shown.length ? (
            <div className="divide-y">
              {shown.map((b) => (
                <div key={b.brand} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <FileText className="h-4 w-4 shrink-0 text-primary" />
                    <span className="truncate font-medium">{b.brand}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{b.parts.toLocaleString('en-IN')} parts</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button variant="outline" size="sm" className="h-8" onClick={() => download('/api/stock-lists/brand/' + encodeURIComponent(b.brand), b.brand + '.pdf', b.brand)} disabled={busy === b.brand}>
                      {busy === b.brand ? <Loader2 className="animate-spin" /> : <Download />}PDF
                    </Button>
                    <Button variant="outline" size="sm" className="h-8" onClick={() => download('/api/stock-lists/brand/' + encodeURIComponent(b.brand) + '?format=xlsx', b.brand + '.xlsx', b.brand + ':xl')} disabled={busy === b.brand + ':xl'}>
                      {busy === b.brand + ':xl' ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />}Excel
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-8 text-center text-sm text-muted-foreground">No brand matches “{q}”.</div>
          )}
        </Card>
      ) : null}
    </div>
  );
}
