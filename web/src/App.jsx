import { lazy, Suspense, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Activity, LayoutGrid, MessagesSquare, LogOut, Moon, Sun, Cpu, ShoppingCart, ArrowUpRight } from 'lucide-react';
import { cn, store } from '@/lib/utils';
// Each screen's code loads when it opens, and the others right after, while idle.
const loadDashboard = () => import('@/pages/Dashboard.jsx');
const loadConsole = () => import('@/pages/Console.jsx');
const loadLlm = () => import('@/pages/LlmUsage.jsx');
const Dashboard = lazy(loadDashboard);
const Console = lazy(loadConsole);
const LlmUsage = lazy(loadLlm);

// One app, two screens: /dashboard (the team's numbers, key-protected) and the
// console at / (chats and bot tools, behind the sign-in). The server sends the
// same page for both; the address decides which one shows.
// The purchase bot (ProcureHub) is its own app on its own port: its tab opens
// it in a new browser tab (founder, 10 Oct).
const PURCHASE_BOT_URL = 'http://52.66.83.8:4008';

// Five destinations (redesign, 13 Nov): the AutoFlow pulse (/dashboard), the record explorer
// (/dashboard/records/<type>), the console (/), the purchase bot (its own app) and LLM usage.
const screenOf = (p) => (/^\/dashboard\/llm/.test(p) ? 'llm' : /^\/dashboard\/records/.test(p) ? 'records' : /^\/dashboard/.test(p) ? 'home' : 'console');
const PATH = { home: '/dashboard', records: '/dashboard/records', console: '/', llm: '/dashboard/llm' };
const NAV = [
  ['home', 'Cartrends AutoFlow', Activity],
  ['records', 'Dashboard', LayoutGrid],
  ['console', 'Console', MessagesSquare],
  ['purchase', 'Purchase Bot', ShoppingCart],
  ['llm', 'LLM Usage', Cpu],
];

function useTheme() {
  const [mode, setMode] = useState(() => store.get('theme', 'system'));
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => document.documentElement.classList.toggle('dark', mode === 'dark' || (mode === 'system' && mq.matches));
    apply();
    store.set('theme', mode);
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [mode]);
  return [mode, setMode];
}

// Whether the page is dark now: chosen, or (never chosen) the device's own setting.
function useIsDark(mode) {
  const mq = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const [sys, setSys] = useState(() => !!(mq && mq.matches));
  useEffect(() => {
    if (!mq) return undefined;
    const on = () => setSys(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return mode === 'dark' || (mode === 'system' && sys);
}

export default function App() {
  const [path, setPath] = useState(() => location.pathname);
  const screen = screenOf(path);
  const [mode, setMode] = useTheme();
  useEffect(() => {
    const onPop = () => setPath(location.pathname);
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => {
    const later = window.requestIdleCallback || ((fn) => setTimeout(fn, 1500));
    later(() => [loadDashboard, loadConsole, loadLlm].forEach((f) => f().catch(() => null)));
  }, []);
  // WHO IS SIGNED IN (founder, 2 Nov): the password decides, the page says which.
  const [role, setRole] = useState(null);
  useEffect(() => {
    const read = () => {
      let key = '';
      try { key = localStorage.getItem('dashKey') || ''; } catch { /* no storage */ }
      fetch('/api/me', { credentials: 'same-origin', headers: key ? { 'x-dashboard-key': key } : {} })
        .then((r) => {
          // A saved password the server refuses is dropped, so this minute's check stops counting as a wrong try
          // (3 Dec: a tab left open locked everyone's sign-in).
          if (r.status === 401 && key) { try { localStorage.removeItem('dashKey'); } catch { /* no storage */ } }
          return r.ok ? r.json() : null;
        })
        .then((j) => setRole(j ? j.role : null))
        .catch(() => null);
    };
    read();
    addEventListener('role-changed', read);
    const t = setInterval(read, 60000);
    return () => {
      removeEventListener('role-changed', read);
      clearInterval(t);
    };
  }, []);
  // A sign-in always leaves the cookie the console needs (a console read without
  // one goes to /login), so no screen change reloads the page.
  const navigate = (to, replace) => {
    if (to === location.pathname) return;
    history[replace ? 'replaceState' : 'pushState'](null, '', to);
    setPath(to);
  };
  const go = (to) => {
    if (to === 'purchase') return void window.open(PURCHASE_BOT_URL, '_blank', 'noopener');
    navigate(PATH[to]);
  };
  const green = screen === 'console';
  const isDark = useIsDark(mode);

  return (
    <div className="flex min-h-full flex-col">
      <header className={cn('sticky top-0 z-30 border-b bg-background/90 backdrop-blur supports-[backdrop-filter]:bg-background/80', green && 'theme-console')}>
        <div className={cn('mx-auto flex h-14 items-stretch gap-3 px-4', green ? 'max-w-none sm:px-5' : 'max-w-[1440px] sm:px-8')}>
          <div className="flex items-center gap-2.5 pr-2">
            {/* The wordmark: one rule, red (green on the console), no badge. */}
            <span className="h-5 w-[3px] rounded-full bg-primary" aria-hidden />
            <div className="hidden whitespace-nowrap text-[13px] font-semibold leading-none tracking-[0.02em] sm:block">CARTRENDS</div>
          </div>
          <nav aria-label="Main" className="ml-1 flex min-w-0 items-stretch gap-0.5 sm:ml-6 lg:gap-1">
            {NAV.map(([k, label, Icon]) => {
              const on = screen === k;
              return (
                <button
                  key={k}
                  onClick={() => go(k)}
                  title={label}
                  aria-current={on ? 'page' : undefined}
                  className={cn(
                    'relative inline-flex items-center gap-1.5 px-2.5 text-[13px] font-medium transition-colors duration-150 cursor-pointer lg:px-3',
                    on ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <Icon className={cn('h-4 w-4 md:hidden', on && 'text-primary')} />
                  <span className="hidden whitespace-nowrap md:inline">{label}</span>
                  {k === 'purchase' ? <ArrowUpRight className="hidden h-3 w-3 text-faint md:inline" aria-label="opens in a new tab" /> : null}
                  {on && <motion.span layoutId="nav-rule" className="absolute inset-x-1.5 -bottom-px h-[2px] rounded-full bg-primary" transition={{ type: 'spring', stiffness: 520, damping: 40 }} />}
                </button>
              );
            })}
          </nav>
          <div className="ml-auto flex items-center gap-1">
            {role ? <span className="mr-2 hidden text-xs text-muted-foreground lg:inline">{role === 'super' ? 'Super Admin' : 'Admin'}</span> : null}
            {/* LIGHT AND DARK (founder, 13 Nov: "add light and dark mode"): one switch, the sun or the moon. */}
            <button
              type="button"
              role="switch"
              aria-checked={isDark}
              aria-label={isDark ? 'Dark mode on — switch to light' : 'Light mode on — switch to dark'}
              title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              onClick={() => setMode(isDark ? 'light' : 'dark')}
              className="relative mr-1 inline-flex h-8 w-[60px] shrink-0 items-center rounded-full border bg-muted p-[3px] transition-colors duration-200 cursor-pointer hover:border-input"
            >
              <motion.span
                layout
                transition={{ type: 'spring', stiffness: 500, damping: 34 }}
                className={cn('grid h-[24px] w-[24px] place-items-center rounded-full bg-background shadow-[0_1px_3px_rgb(0_0_0/0.18)]', isDark ? 'ml-auto' : '')}
              >
                {isDark ? <Moon className="h-3.5 w-3.5 text-primary" /> : <Sun className="h-3.5 w-3.5 text-primary" />}
              </motion.span>
            </button>
            <a href="/logout" title="Sign out" className="grid h-8 w-8 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
              <LogOut className="h-4 w-4" />
            </a>
          </div>
        </div>
      </header>
      <main className={cn('flex-1', green && 'theme-console')}>
        <Suspense fallback={<div className="p-8 text-center text-sm text-muted-foreground">Opening…</div>}>
          {screen === 'home' || screen === 'records' ? <Dashboard mode={screen} path={path} navigate={navigate} /> : screen === 'llm' ? <LlmUsage /> : <Console />}
        </Suspense>
      </main>
    </div>
  );
}
