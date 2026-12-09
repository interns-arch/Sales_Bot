import { useCallback, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Cpu, Coins, Hash, AlertTriangle, RefreshCw, FileText } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Table, THead, TBody, TR, TH, TD, Skeleton } from '@/components/ui/table';
import { cn } from '@/lib/utils';

// LLM CALLS — how many, the tokens, what they cost (founder, 8 Oct). Priced by
// LiteLLM on the server (core/llmUsage, scripts/llm/llm_cost.py). Same key as
// the dashboard.
// 9 Dec ("fix it" — to match the Google bill): cached prompt tokens at the cache price, the agents' thinking tokens
// counted, calls the pricer missed priced from the bot's table, Google Search queries and their fee past the free
// allowance, and ₹ at the day's rate.
const key = () => {
  try {
    return localStorage.getItem('dashKey') || '';
  } catch {
    return '';
  }
};
const get = (url) =>
  fetch(url, { credentials: 'same-origin', headers: key() ? { 'x-dashboard-key': key() } : {} }).then(async (r) => {
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
    return r.json();
  });

const num = (n) => Number(n || 0).toLocaleString('en-IN');
const usd = (n) => (n == null ? '—' : '$' + (Number(n) < 0.01 && Number(n) > 0 ? Number(n).toFixed(5) : Number(n).toFixed(Number(n) < 1 ? 4 : 2)));
const inr = (n, rate) => (n == null ? '—' : '₹' + (Number(n) * rate).toLocaleString('en-IN', { maximumFractionDigits: 2 }));
const ms = (v) => (v == null ? '—' : v < 1000 ? v + ' ms' : (v / 1000).toFixed(1) + ' s');

function Stat({ icon: Icon, title, value, sub, i }) {
  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }}>
      <Card className="p-4">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Icon className="h-4 w-4" />
          {title}
        </div>
        <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
        <div className="text-xs text-muted-foreground">{sub}</div>
      </Card>
    </motion.div>
  );
}

function Bars({ days, rate }) {
  const max = Math.max(...days.map((d) => d.costUsd || 0), 0.000001);
  return (
    <div className="flex h-36 items-end gap-1.5 overflow-x-auto pt-2">
      {days.map((d) => (
        <div key={d.day} className="flex min-w-[28px] flex-1 flex-col items-center gap-1" title={`${d.day}: ${num(d.calls)} calls · ${num(d.tokens)} tokens · ${usd(d.costUsd)} (${inr(d.costUsd, rate)})`}>
          <div className="w-full rounded-t bg-primary/80" style={{ height: `${Math.max(2, (100 * (d.costUsd || 0)) / max)}%` }} />
          <div className="text-[10px] text-muted-foreground tabular-nums">{d.day.slice(5)}</div>
        </div>
      ))}
    </div>
  );
}

export default function LlmUsage() {
  const [days, setDays] = useState(7);
  const [s, setS] = useState(null);
  const [calls, setCalls] = useState([]);
  const [prompts, setPrompts] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const [a, b] = await Promise.all([get('/api/llm-usage?days=' + days), get('/api/llm-usage/calls?limit=50')]);
      setS(a);
      setCalls(b.calls || []);
      setError('');
    } catch (e) {
      setError(String(e.message || e));
    } finally {
      setBusy(false);
    }
  }, [days]);
  useEffect(() => {
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => {
    get('/api/llm-usage/prompts').then(setPrompts).catch(() => {});
  }, []);

  if (error && !s) {
    return (
      <div className="mx-auto max-w-[1500px] p-6">
        <Card className="p-6 text-sm">
          <div className="font-semibold">Could not load LLM usage</div>
          <div className="mt-1 text-muted-foreground">{error === 'sign in with the dashboard key' ? 'Open the Dashboard first and sign in with the key.' : error}</div>
        </Card>
      </div>
    );
  }
  if (!s) {
    return (
      <div className="mx-auto grid max-w-[1500px] gap-3 p-6">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  const rate = s.usdToInr || 84;
  const t = s.totals || {};
  const avg = t.calls ? t.costUsd / t.calls : 0;

  return (
    <div className="mx-auto flex max-w-[1500px] flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <div>
          <div className="text-lg font-semibold">LLM usage</div>
          <div className="text-xs text-muted-foreground">Every Gemini call the bot makes, priced by LiteLLM · {s.source === 'postgres' ? 'from the database' : 'from the log files'}</div>
        </div>
        <div className="ml-auto flex items-center gap-1 rounded-lg bg-muted p-1">
          {[1, 7, 30].map((d) => (
            <button key={d} onClick={() => setDays(d)} className={cn('rounded-md px-3 py-1 text-sm cursor-pointer', days === d ? 'bg-background shadow-sm' : 'text-muted-foreground')}>
              {d === 1 ? 'Today' : d + ' days'}
            </button>
          ))}
        </div>
        <button onClick={load} title="Refresh" className="grid h-9 w-9 place-items-center rounded-md text-muted-foreground hover:bg-accent cursor-pointer">
          <RefreshCw className={cn('h-4 w-4', busy && 'animate-spin')} />
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat i={0} icon={Hash} title="LLM calls" value={num(t.calls)} sub={`${num(t.failed)} failed`} />
        <Stat i={1} icon={Coins} title="Cost" value={inr(t.costUsd, rate)} sub={`${usd(t.costUsd)} · avg ${usd(avg)} / call${t.searchCostUsd ? ` · search ${usd(t.searchCostUsd)}` : ''}`} />
        <Stat i={2} icon={Cpu} title="Tokens in / out" value={`${num(t.inputTokens)} / ${num(t.outputTokens)}`} sub={t.cachedTokens ? `${num(t.cachedTokens)} input from Google's cache (${t.inputTokens ? Math.round((100 * t.cachedTokens) / t.inputTokens) : 0}%)` : 'input / output (output includes thinking)'} />
        <Stat i={3} icon={AlertTriangle} title="Failed calls" value={num(t.failed)} sub={t.calls ? ((100 * t.failed) / t.calls).toFixed(1) + '% of calls' : '—'} />
      </div>

      <div className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
        Prices: Google's list rate per model (LiteLLM){s.totals && s.totals.unpriced ? ` · ${num(s.totals.unpriced)} call(s) still unpriced` : ''} · cached prompt tokens at the cache rate · output includes thinking ·
        ₹ at {Number(rate).toFixed(2)} / $ ({s.rateFrom || 'fixed'})
        {s.search ? (
          <>
            {' '}· Google Search: {num(t.searchQueries)} queries, {num(t.searchQueriesPaid)} past the free {num(s.search.freePerMonth)} a month, at ${s.search.usdPer1k} / 1,000
          </>
        ) : null}
        . Cached tokens and search queries are counted from 9 Dec; earlier days are priced without the cache discount. The Google bill is the final word.
      </div>

      <Card className="p-4">
        <div className="text-sm font-semibold">Cost per day</div>
        {s.byDay && s.byDay.length ? <Bars days={s.byDay} rate={rate} /> : <div className="py-8 text-center text-sm text-muted-foreground">No calls recorded yet.</div>}
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="overflow-hidden">
          <div className="p-4 pb-2 text-sm font-semibold">By feature</div>
          <Table>
            <THead>
              <TR>
                <TH>Feature</TH>
                <TH className="text-right">Calls</TH>
                <TH className="text-right">Tokens in / out</TH>
                <TH className="text-right">Cost</TH>
                <TH className="text-right">Avg time</TH>
              </TR>
            </THead>
            <TBody>
              {(s.byFeature || []).map((f) => (
                <TR key={f.feature}>
                  <TD>{f.feature}</TD>
                  <TD className="text-right tabular-nums">{num(f.calls)}</TD>
                  <TD className="text-right tabular-nums">
                    {num(f.inputTokens)} / {num(f.outputTokens)}
                    {f.cachedTokens ? <div className="text-[11px] text-muted-foreground">{num(f.cachedTokens)} cached</div> : null}
                    {f.searchQueries ? <div className="text-[11px] text-muted-foreground">{num(f.searchQueries)} searches</div> : null}
                  </TD>
                  <TD className="text-right tabular-nums">{inr(f.costUsd, rate)} <span className="text-xs text-muted-foreground">{usd(f.costUsd)}</span></TD>
                  <TD className="text-right tabular-nums">{ms(f.avgMs)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>

        <Card className="overflow-hidden">
          <div className="flex items-center gap-2 p-4 pb-2 text-sm font-semibold">
            <FileText className="h-4 w-4" /> System prompt size (sent with every call)
          </div>
          {prompts ? (
            <Table>
              <THead>
                <TR>
                  <TH>Prompt</TH>
                  <TH className="text-right">Characters</TH>
                  <TH className="text-right">Tokens</TH>
                </TR>
              </THead>
              <TBody>
                {prompts.prompts.map((p) => (
                  <TR key={p.name}>
                    <TD>
                      {p.name}
                      <div className="text-xs text-muted-foreground">{p.error || p.usedBy}</div>
                    </TD>
                    <TD className="text-right tabular-nums">{num(p.chars)}</TD>
                    <TD className="text-right tabular-nums">
                      {num(p.tokens)} <span className="text-xs text-muted-foreground">{p.countedBy}</span>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : (
            <Skeleton className="m-4 h-24" />
          )}
        </Card>
      </div>

      <Card className="overflow-hidden">
        <div className="p-4 pb-2 text-sm font-semibold">Latest calls</div>
        <Table>
          <THead>
            <TR>
              <TH>Time</TH>
              <TH>Feature</TH>
              <TH>Model</TH>
              <TH className="text-right">Tokens in / out</TH>
              <TH className="text-right">Cost</TH>
              <TH className="text-right">Time taken</TH>
            </TR>
          </THead>
          <TBody>
            {calls.map((c, i) => (
              <TR key={i} className={c.ok === false ? 'text-bad' : ''}>
                <TD className="whitespace-nowrap tabular-nums">{new Date(c.at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'medium' })}</TD>
                <TD>{c.feature}{c.ok === false ? ' (failed)' : ''}</TD>
                <TD className="text-muted-foreground">{c.model}</TD>
                <TD className="text-right tabular-nums">{num(c.inputTokens)} / {num(c.outputTokens)}</TD>
                <TD className="text-right tabular-nums">{usd(c.costUsd)}</TD>
                <TD className="text-right tabular-nums">{ms(c.ms)}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </Card>
    </div>
  );
}
