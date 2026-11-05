import { lazy, Suspense, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { LayoutDashboard, MessagesSquare, LogOut, Moon, Sun, Monitor, Cpu, ShoppingCart } from 'lucide-react';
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

const screenOf = (p) => (/^\/dashboard\/llm/.test(p) ? 'llm' : /^\/dashboard/.test(p) ? 'dashboard' : 'console');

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

export default function App() {
  const [screen, setScreen] = useState(() => screenOf(location.pathname));
  const [mode, setMode] = useTheme();
  useEffect(() => {
    const onPop = () => setScreen(screenOf(location.pathname));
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
        .then((r) => (r.ok ? r.json() : null))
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
  const go = (to) => {
    if (to === 'purchase') return void window.open(PURCHASE_BOT_URL, '_blank', 'noopener');
    if (to === screen) return;
    history.pushState(null, '', to === 'llm' ? '/dashboard/llm' : to === 'console' ? '/' : '/dashboard');
    setScreen(to);
  };
  const ThemeIcon = mode === 'dark' ? Moon : mode === 'light' ? Sun : Monitor;
  const nextMode = { system: 'light', light: 'dark', dark: 'system' }[mode];

  return (
    <div className="flex min-h-full flex-col">
      <header className="sticky top-0 z-30 border-b bg-background/80 backdrop-blur supports-[backdrop-filter]:bg-background/70">
        <div className="mx-auto flex h-14 max-w-[1500px] items-center gap-3 px-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="grid h-8 w-8 place-items-center rounded-lg bg-primary text-primary-foreground text-sm font-bold">C</div>
            <div className="leading-tight">
              <div className="text-sm font-semibold">Cartrends AutoFlow</div>
              <div className="hidden text-xs text-muted-foreground sm:block">WhatsApp sales bot</div>
            </div>
          </div>
          <nav className="ml-2 flex items-center gap-1 rounded-lg bg-muted p-1 sm:ml-6">
            {[
              ['dashboard', 'Dashboard', LayoutDashboard],
              ['console', 'Console', MessagesSquare],
              ['purchase', 'Purchase bot', ShoppingCart],
              ['llm', 'LLM usage', Cpu],
            ].map(([k, label, Icon]) => (
              <button
                key={k}
                onClick={() => go(k)}
                className={cn(
                  'relative inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors cursor-pointer',
                  screen === k ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {screen === k && <motion.span layoutId="nav-pill" className="absolute inset-0 rounded-md bg-background shadow-sm" transition={{ type: 'spring', bounce: 0.2, duration: 0.4 }} />}
                <Icon className="relative h-4 w-4" />
                <span className="relative hidden sm:inline">{label}</span>
              </button>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-1">
            <button
              onClick={() => setMode(nextMode)}
              title={`Theme: ${mode} (click for ${nextMode})`}
              className="grid h-9 w-9 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
            >
              <ThemeIcon className="h-4 w-4" />
            </button>
            {role ? (
              <span className={cn('rounded-full px-2.5 py-1 text-xs font-semibold', role === 'super' ? 'bg-wait-bg text-wait' : 'bg-muted text-muted-foreground')}>
                {role === 'super' ? 'Super Admin' : 'Admin'}
              </span>
            ) : null}
            <a href="/logout" title="Sign out" className="grid h-9 w-9 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground">
              <LogOut className="h-4 w-4" />
            </a>
          </div>
        </div>
      </header>
      <main className="flex-1"><Suspense fallback={<div className="p-8 text-center text-sm text-muted-foreground">Opening…</div>}>{screen === 'dashboard' ? <Dashboard /> : screen === 'llm' ? <LlmUsage /> : <Console />}</Suspense></main>
    </div>
  );
}
