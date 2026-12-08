import { useEffect, useState } from 'react';
import { Loader2, Check, X, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/table';

// THE STOCK PLAN'S PIECES (Inventory Intelligence M21), shown inside the Parts & stock tab (PartsStock.jsx; founder,
// 8 Dec: Part trend and Replenishment merged). ADVICE ONLY: nothing here places an order. Accept / change / reject is
// recorded (Super Admin). Staff only; never shown to customers.

export const ACTIONS = [
  ['order', 'Order'],
  ['hold', 'Hold'],
  ['watch', 'Watch'],
  ['reduce', 'Reduce'],
  ['insufficient_data', 'Not enough data'],
  ['none', 'Nothing to do'],
];
export const LABEL = Object.fromEntries(ACTIONS);
export const VARIANT = { order: 'bad', hold: 'wait', watch: 'wait', reduce: 'info', insufficient_data: 'secondary', none: 'ok' };
export const HEALTH = { out: 'Out of stock', short: 'Runs out before an order can land', reorder: 'At reorder point', dead: 'Dead stock', excess: 'Excess', ok: 'OK', unknown: 'Unknown' };
export const DECIDED = { accepted: 'Accepted', rejected: 'Rejected', modified: 'Changed' };

const dmy = (iso) => {
  const [y, m, d] = String(iso || '').slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : '—';
};
export const when = (iso) => {
  try {
    return new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  } catch {
    return '';
  }
};
const n = (v) => (v == null || v === '' ? '—' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }));

export function useApi(dashKey) {
  const headers = dashKey ? { 'x-dashboard-key': dashKey } : {};
  return async (url, opts = {}) => {
    const r = await fetch(url, { credentials: 'same-origin', ...opts, headers: { ...headers, ...(opts.body ? { 'content-type': 'application/json' } : {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error(j.error || j.why || 'Something went wrong');
      e.status = r.status;
      throw e;
    }
    return j;
  };
}

// M24: how the plan did — forecast against what sold, stockouts warned of, decisions. Measured counts only.
const pct = (v) => (v == null ? '–' : `${Math.round(v * 100)}%`);
const dayOf = (d) => {
  const [y, m, dd] = String(d || '').slice(0, 10).split('-');
  return y && m && dd ? new Date(Date.UTC(+y, +m - 1, +dd)).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' }) : '–';
};
const DEC_LABEL = { accepted: 'Accepted', modified: 'Quantity changed', rejected: 'Rejected' };
const VERDICT_LABEL = { missed: 'Missed', no_advice: 'No advice' };
export function HowItDid({ api }) {
  const [ev, setEv] = useState(null);
  const [fail, setFail] = useState('');
  useEffect(() => {
    api('/api/inventory/evaluation').then(setEv, (e) => setFail(e.message || 'Could not read it'));
  }, []);
  if (fail) return <Card className="p-4 text-sm text-muted-foreground">How the plan did: {fail}</Card>;
  if (!ev) return <Skeleton className="h-28 w-full" />;
  const f = ev.forecast || {};
  const so = ev.stockouts || { total: 0, list: [] };
  const acc = (label, a, note) => (
    <div className="rounded-md border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      {a && a.weeks ? (
        <div className="mt-1 text-sm">
          <span className="text-lg font-semibold">{pct(a.wape)}</span> off <span className="text-muted-foreground">(WAPE)</span> · bias {pct(a.bias)}
          <div className="text-xs text-muted-foreground">{a.parts} parts, {a.weeks} part-weeks · forecast {a.forecast} vs sold {a.actual}{note ? ` · ${note}` : ''}</div>
        </div>
      ) : (
        <div className="mt-1 text-sm text-muted-foreground">No weeks to compare yet</div>
      )}
    </div>
  );
  const decs = Object.entries(ev.decisions || {});
  const notWarned = (so.list || []).filter((x) => x.verdict !== 'warned').slice(0, 8);
  return (
    <Card className="space-y-3 p-4">
      <div>
        <div className="font-semibold">How the plan did</div>
        <div className="text-sm text-muted-foreground">Complete weeks starting {dayOf(ev.fromWeek)} to {dayOf(ev.toWeek)}. WAPE = total miss ÷ total sold; bias above 0 means the forecast was too high.</div>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        {acc('Forecast vs sold — settled weeks', f.settled)}
        {acc('Forecast vs sold — newer weeks', f.provisional, 'may still change')}
        <div className="rounded-md border p-3">
          <div className="text-xs text-muted-foreground">Stockouts</div>
          <div className="mt-1 text-sm">
            <span className="text-lg font-semibold">{so.warned || 0}</span> of {so.total} warned of
            <div className="text-xs text-muted-foreground">missed {so.missed || 0} · no advice {so.no_advice || 0}</div>
          </div>
        </div>
      </div>
      <div className="text-sm">
        <span className="text-muted-foreground">Decisions: </span>
        {decs.length ? decs.map(([k, v]) => `${DEC_LABEL[k] || k} ${v.n} (ran out later: ${v.ran_out_after})`).join(' · ') : 'none yet'}
      </div>
      {notWarned.length ? (
        <div className="text-sm">
          <div className="mb-1 text-xs text-muted-foreground">Stockouts the plan did not warn of</div>
          <div className="flex flex-wrap gap-1.5">
            {notWarned.map((x) => (
              <Badge key={x.part_key + x.day} variant="bad">{x.part_key} · {dayOf(x.day)} · {VERDICT_LABEL[x.verdict] || x.verdict}</Badge>
            ))}
          </div>
        </div>
      ) : null}
    </Card>
  );
}

// M3: enquiries tied to an order on weak evidence — a person confirms or rejects. Shown only when there are some.
export function LinkReview({ api, sup, always = false }) {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(0);
  const [msg, setMsg] = useState('');
  const load = () => api('/api/inventory/links?status=review').then(setD, () => setD(null));
  useEffect(() => {
    load();
  }, []);
  if (!d || !d.rows.length) return always ? <Card className="p-6 text-center text-sm text-muted-foreground">{d ? 'No enquiry–order links to check.' : 'Could not read the links just now.'}</Card> : null;
  const decide = async (id, decision) => {
    setBusy(id);
    setMsg('');
    try {
      await api(`/api/inventory/links/${id}/decision`, { method: 'POST', body: JSON.stringify({ decision }) });
      await load();
    } catch (e) {
      setMsg(e.message || 'Could not save');
    }
    setBusy(0);
  };
  return (
    <Card className="space-y-3 p-4">
      <div>
        <div className="font-semibold">Enquiries tied to an order — to check <Badge variant="wait">{d.rows.length}</Badge></div>
        <div className="text-sm text-muted-foreground">
          The same customer asked for the part and later ordered it, but the match is not certain. A confirmed link counts the enquiry as ordered (not lost demand) from the next daily run.
        </div>
      </div>
      {msg ? <div className="rounded-md bg-bad-bg px-3 py-2 text-sm text-bad">{msg}</div> : null}
      <div className="divide-y rounded-md border">
        {d.rows.slice(0, 50).map((l) => (
          <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
            <div className="min-w-0">
              <div className="font-medium">{l.part_no}{l.name ? <span className="text-muted-foreground"> · {l.name}</span> : null}</div>
              <div className="text-xs text-muted-foreground">
                Asked {n(l.asked)} on {when(l.asked_at)} · ordered {n(l.ordered)} on {when(l.ordered_at)} · {l.evidence.who || 'same customer'} · match {Math.round(l.score * 100)}%
              </div>
            </div>
            {sup ? (
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={busy === l.id} onClick={() => decide(l.id, 'confirmed')}><Check />Same order</Button>
                <Button size="sm" variant="ghost" disabled={busy === l.id} onClick={() => decide(l.id, 'rejected')}><X />Not related</Button>
              </div>
            ) : null}
          </div>
        ))}
      </div>
      {!sup ? <div className="text-xs text-muted-foreground">Links are confirmed by the Super Admin.</div> : null}
    </Card>
  );
}

// M18: the money check of the order lines — SUPER ADMIN ONLY (purchase cost, margin, order value). Advice only.
const rs = (v) => (v == null ? '–' : '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: 0 }));
const MONEY_LABEL = {
  purchase_budget: ['Purchase budget (₹ per plan)', 'Orders are fitted to it: urgent first, then most profit per rupee'],
  min_margin_pct: ['Minimum margin %', 'Lines below it are flagged'],
  landed_cost_pct: ['Landed cost %', 'Freight etc. on top of the purchase cost'],
  holding_cost_pct: ['Holding cost % / year', 'Storage, handling, insurance'],
  capital_cost_pct: ['Capital cost % / year', 'Money tied up in stock'],
  obsolescence_pct: ['Obsolescence % / year', 'Stock that dies on the shelf'],
  emergency_cost_pct: ['Emergency buy extra %', 'Shown on urgent lines'],
  sell_price_weeks: ['Sold-rate weeks', 'How far back the average sold rate looks (blank: all)'],
};
const BUDGET_LABEL = { in_budget: ['In budget', 'ok'], over_budget: ['Over budget', 'bad'], no_budget: ['No budget set', 'wait'], not_costed: ['No cost', 'wait'] };
const FLAG_LABEL = { loss: 'Sells below cost', low_margin: 'Low margin', net_negative: 'Costs more to hold than it earns', no_price: 'Never sold: no rate' };
export function MoneyCheck({ api }) {
  const [d, setD] = useState(null);
  const [set, setSet] = useState(null);
  const [fail, setFail] = useState('');
  const [edit, setEdit] = useState(false);
  const [vals, setVals] = useState({});
  const [cost, setCost] = useState({});
  const [msg, setMsg] = useState('');
  const load = async () => {
    try {
      const [p, s] = await Promise.all([api('/api/inventory/profit'), api('/api/inventory/money-settings')]);
      setD(p);
      setSet(s);
      setVals(Object.fromEntries(s.keys.map((k) => [k, s.settings[k] ? String(s.settings[k].value) : ''])));
    } catch (e) {
      setFail(e.message || 'Could not read it');
    }
  };
  useEffect(() => {
    load();
  }, []);
  const save = async (body) => {
    setMsg('');
    try {
      await api('/api/inventory/money-settings', { method: 'POST', body: JSON.stringify(body) });
      return true;
    } catch (e) {
      setMsg(e.message || 'Could not save');
      return false;
    }
  };
  const saveAll = async () => {
    for (const k of set.keys) {
      const was = set.settings[k] ? String(set.settings[k].value) : '';
      if (vals[k] !== '' && vals[k] !== was && !(await save({ key: k, value: Number(vals[k]) }))) return;
    }
    setEdit(false);
    setMsg('Saved. The next daily run uses it.');
    load();
  };
  if (fail) return <Card className="p-4 text-sm text-muted-foreground">Money check: {fail}</Card>;
  if (!d || !set) return <Skeleton className="h-28 w-full" />;
  const t = d.totals;
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2 font-semibold">Money check <Badge variant="bad">Super Admin only</Badge></div>
          <div className="text-sm text-muted-foreground">What the order lines cost and earn. Cost: the portal's purchase cost from price checks, or one you enter. Sold rate: the average rate we actually sold at. Quantities are not changed here.</div>
        </div>
        <Button size="sm" variant="outline" onClick={() => setEdit(!edit)}><Pencil />Settings</Button>
      </div>
      {msg ? <div className="rounded-md bg-muted px-3 py-2 text-sm">{msg}</div> : null}
      {edit ? (
        <div className="grid gap-2 rounded-md border p-3 md:grid-cols-2">
          {set.keys.map((k) => (
            <label key={k} className="text-sm">
              <div className="font-medium">{MONEY_LABEL[k][0]}</div>
              <div className="text-xs text-muted-foreground">{MONEY_LABEL[k][1]}</div>
              <Input className="mt-1" inputMode="decimal" value={vals[k]} onChange={(e) => setVals({ ...vals, [k]: e.target.value.replace(/[^0-9.]/g, '') })} placeholder="not entered" />
            </label>
          ))}
          <div className="md:col-span-2"><Button size="sm" onClick={saveAll}><Check />Save settings</Button></div>
        </div>
      ) : null}
      {!d.run ? (
        <div className="text-sm text-muted-foreground">No money check yet: it runs with the daily plan.</div>
      ) : (
        <>
          <div className="grid gap-3 md:grid-cols-4">
            <Stat label="Order value" value={rs(t.order_value)} />
            <Stat label="In budget" value={rs(t.in_budget)} />
            <Stat label="Over budget" value={rs(t.over_budget)} />
            <Stat label="Earns when sold (net)" value={rs(t.net)} sub={`contribution ${rs(t.contribution)}`} />
          </div>
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-sm">
              <thead className="bg-muted text-xs text-muted-foreground">
                <tr>{['Part', 'Qty', 'Cost / pc', 'Sold at', 'Margin', 'Order value', 'Net', 'Budget', ''].map((h) => <th key={h} className="px-2 py-1.5 text-left font-medium">{h}</th>)}</tr>
              </thead>
              <tbody>
                {d.rows.map((r) => {
                  const x = r.numbers;
                  const b = BUDGET_LABEL[r.budget] || [r.budget, 'wait'];
                  return (
                    <tr key={r.id} className="border-t align-top">
                      <td className="px-2 py-1.5"><div className="font-medium">{r.part_no}{x.urgent ? <Badge variant="bad" className="ml-1">Urgent</Badge> : null}</div><div className="text-xs text-muted-foreground">{r.name}</div></td>
                      <td className="px-2 py-1.5">{n(x.qty)}</td>
                      <td className="px-2 py-1.5">
                        {x.unit_cost != null ? <><div>{rs(x.unit_cost)}</div><div className="text-xs text-muted-foreground">{x.cost_source === 'entered' ? 'entered' : `portal ${dayOf(x.cost_day)}`}</div></> : (
                          <div className="flex gap-1">
                            <Input className="h-7 w-20" inputMode="decimal" placeholder="₹" value={cost[r.part_key] || ''} onChange={(e) => setCost({ ...cost, [r.part_key]: e.target.value.replace(/[^0-9.]/g, '') })} />
                            <Button size="sm" variant="ghost" disabled={!(Number(cost[r.part_key]) > 0)} onClick={async () => { if (await save({ part: r.part_key, unit_cost: Number(cost[r.part_key]) })) setMsg(`Cost saved for ${r.part_no}. The next daily run uses it.`); }}><Check /></Button>
                          </div>
                        )}
                      </td>
                      <td className="px-2 py-1.5">{rs(x.sell_price)}</td>
                      <td className="px-2 py-1.5">{x.margin_pct == null ? '–' : `${Math.round(x.margin_pct)}%`}</td>
                      <td className="px-2 py-1.5">{rs(x.order_value)}{x.emergency_extra != null ? <div className="text-xs text-muted-foreground">+{rs(x.emergency_extra)} if bought late</div> : null}</td>
                      <td className="px-2 py-1.5">{rs(x.net)}</td>
                      <td className="px-2 py-1.5"><Badge variant={b[1]}>{b[0]}</Badge></td>
                      <td className="px-2 py-1.5 text-xs">
                        {r.flags.filter((f) => FLAG_LABEL[f]).map((f) => <div key={f} className="text-bad">{FLAG_LABEL[f]}</div>)}
                        {r.warnings.length ? <div className="text-muted-foreground" title={r.warnings.join('\n')}>{r.warnings.length} note{r.warnings.length > 1 ? 's' : ''}</div> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}
function Stat({ label, value, sub }) {
  return (
    <div className="rounded-md border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold">{value}</div>
      {sub ? <div className="text-xs text-muted-foreground">{sub}</div> : null}
    </div>
  );
}

// One part's working: every number with its meaning, the reasons, the warnings, and the decision.
export function Working({ r, sup, api, onDone }) {
  const x = r.numbers || {};
  const i = r.inputs || {};
  const cells = [
    ['Demand per week', n(x.d_per_week)],
    ['On hand', n(x.on_hand)],
    ['Incoming', n(x.incoming)],
    ['Position (on hand + incoming)', n(x.position)],
    ['Safety stock', x.ss == null ? '—' : `${n(x.ss)}${x.ss_method ? ` (${x.ss_method})` : ''}`],
    ['Reorder point', n(x.rop)],
    ['Target stock', n(x.target)],
    ['Needed', n(x.raw_qty)],
    ['Lead time (days)', n(x.lead_days)],
    ['Weeks of cover', n(x.weeks_of_cover)],
    ['Runs out', dmy(x.stockout_day)],
    ['Order by', dmy(x.order_by)],
  ];
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 sm:grid-cols-3 lg:grid-cols-4">
        {cells.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3 border-b border-dashed py-0.5 text-xs">
            <span className="text-muted-foreground">{k}</span>
            <span className="font-medium tabular-nums">{v}</span>
          </div>
        ))}
      </div>
      {(x.qty_steps || []).length ? <div className="text-xs"><span className="text-muted-foreground">Quantity: </span>{x.qty_steps.join(' → ')}</div> : null}
      {r.reasons.length ? (
        <div className="text-xs">
          <div className="font-semibold uppercase tracking-wide text-muted-foreground">Why</div>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">{r.reasons.map((t, k) => <li key={k}>{t}</li>)}</ul>
        </div>
      ) : null}
      {r.warnings.length ? (
        <div className="text-xs">
          <div className="font-semibold uppercase tracking-wide text-muted-foreground">Check</div>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">{r.warnings.map((t, k) => <li key={k}>{t}</li>)}</ul>
        </div>
      ) : null}
      <div className="text-xs text-muted-foreground">
        Worked out from: forecast {i.forecast ? `${i.forecast.method || '—'} (${i.forecast.confidence || '—'})` : 'none'} · class {i.class ? `${i.class.abc}${i.class.xyz && i.class.xyz.length === 1 ? i.class.xyz : ''} ${i.class.pattern || ''}` : '—'} · lead time {i.lead ? i.lead.basis : '—'} · stock {i.stock && i.stock.file_day ? `file of ${dmy(i.stock.file_day)}` : (i.stock && i.stock.basis) || '—'}
        {i.supplier ? ` · supplier ${i.supplier}${i.supplier_on_time != null ? ` (${Math.round(i.supplier_on_time * 100)} % on time)` : ''}` : ''}
      </div>
      {sup ? <Decide r={r} api={api} onDone={onDone} /> : null}
    </div>
  );
}

function Decide({ r, api, onDone }) {
  const [mode, setMode] = useState(null);
  const [qty, setQty] = useState(r.rec_qty == null ? '' : String(r.rec_qty));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const send = async (decision) => {
    setBusy(true);
    setMsg('');
    try {
      await api(`/api/inventory/recommendations/${r.id}/decision`, { method: 'POST', body: JSON.stringify({ decision, qty: decision === 'modified' ? Number(qty) : undefined, reason }) });
      setMode(null);
      onDone();
    } catch (e) {
      setMsg(e.message);
    }
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-end gap-2 border-t pt-3" onClick={(e) => e.stopPropagation()}>
      {!mode ? (
        <>
          {r.action === 'order' ? <Button size="sm" onClick={() => send('accepted')} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Check />}Accept {n(r.rec_qty)}</Button> : null}
          <Button size="sm" variant="outline" onClick={() => setMode('modified')}><Pencil />Change quantity</Button>
          <Button size="sm" variant="ghost" onClick={() => setMode('rejected')}><X />Reject</Button>
        </>
      ) : (
        <>
          {mode === 'modified' ? (
            <label className="text-xs">
              <span className="mb-1 block text-muted-foreground">Quantity</span>
              <Input className="h-8 w-24" type="number" min="0" value={qty} onChange={(e) => setQty(e.target.value)} />
            </label>
          ) : null}
          <label className="min-w-[16rem] flex-1 text-xs">
            <span className="mb-1 block text-muted-foreground">{mode === 'rejected' ? 'Why reject?' : 'Why change it?'}</span>
            <Input className="h-8" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={mode === 'rejected' ? 'e.g. part discontinued' : 'e.g. supplier pack is 25'} />
          </label>
          <Button size="sm" onClick={() => send(mode)} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Check />}Save</Button>
          <Button size="sm" variant="ghost" onClick={() => { setMode(null); setMsg(''); }}>Cancel</Button>
        </>
      )}
      {msg ? <div className="w-full text-xs text-bad">{msg}</div> : null}
    </div>
  );
}
