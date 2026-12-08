import { useEffect, useState } from 'react';
import PartTrend from '@/pages/PartTrend.jsx';
import { useApi, HowItDid, LinkReview, MoneyCheck } from '@/pages/Replenishment.jsx';
import { cn } from '@/lib/utils';

// PARTS & STOCK (founder, 8 Dec: "can we merge both?" — Part trend and Replenishment). One table: every part's trend
// (asked / ordered by month, customers, out of stock, min stock) with the daily stock plan's advice next to it; a row
// opens the plan's working and the Super Admin's accept / change / reject. The plan's other views sit in small tabs.
// The plan off (INVENTORY_DASHBOARD_ENABLED) or not read: the trend alone, as before.
export default function PartsStock({ dashKey }) {
  const api = useApi(dashKey);
  const [view, setView] = useState('parts');
  const [plan, setPlan] = useState(null); // { status, data } | { off: true } | { error }
  const load = async () => {
    try {
      const status = await api('/api/inventory/status');
      const data = status.tables ? await api('/api/inventory/recommendations?limit=2000') : { rows: [], counts: {}, run: null };
      setPlan({ status, data });
    } catch (e) {
      setPlan(e.status === 404 ? { off: true } : { error: e.message || 'The stock plan could not be read just now' });
    }
  };
  useEffect(() => {
    load();
  }, []);

  const run = plan && plan.data && plan.data.run;
  const sup = Boolean(plan && plan.status && plan.status.superAdmin);
  const views = [
    ['parts', 'Parts'],
    ...(run ? [['did', 'How the plan did']] : []),
    ...(plan && plan.status && plan.status.tables ? [['links', 'Enquiry links']] : []),
    ...(run && sup ? [['money', 'Money check']] : []),
  ];

  return (
    <div className="space-y-4">
      {views.length > 1 ? (
        <div className="flex flex-wrap gap-1.5">
          {views.map(([k, t]) => (
            <button
              key={k}
              type="button"
              onClick={() => setView(k)}
              className={cn('h-8 rounded-md border px-3 text-xs font-medium transition-colors', view === k ? 'border-foreground bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted')}
            >
              {t}
            </button>
          ))}
        </div>
      ) : null}
      {view === 'did' ? <HowItDid api={api} /> : view === 'links' ? <LinkReview api={api} sup={sup} always /> : view === 'money' ? <MoneyCheck api={api} /> : <PartTrend dashKey={dashKey} plan={plan} reloadPlan={load} api={api} />}
    </div>
  );
}
