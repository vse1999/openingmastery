import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  BookOpen,
  Brain,
  GraduationCap,
  LayoutDashboard,
  Lock,
  Moon,
  Puzzle,
  Settings,
  Sun,
} from 'lucide-react';
import { useAuth } from './AuthGate';
import { useSettings } from '../hooks/useSettings';

const NAV_ITEMS = [
  { to: '/', label: 'Library', icon: LayoutDashboard },
  { to: '/learn', label: 'Learn', icon: GraduationCap },
  { to: '/review', label: 'Review', icon: Brain },
  { to: '/puzzles', label: 'Puzzles', icon: Puzzle },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export function Layout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const { settings, toggleDarkMode } = useSettings();
  const { mode: authMode, logout } = useAuth();

  const isActive = (to: string) => {
    if (to === '/') return pathname === '/' || pathname.startsWith('/viewer');
    return pathname.startsWith(to);
  };

  return (
    <div
      className={`min-h-screen flex flex-col ${
        settings.darkMode
          ? 'bg-slate-950 text-slate-100'
          : 'bg-slate-50 text-slate-900'
      }`}
    >
      {/* Top Header */}
      <header
        className={`sticky top-0 z-30 border-b ${
          settings.darkMode
            ? 'border-slate-800/80 bg-slate-950/95'
            : 'border-slate-200 bg-white/95'
        }`}
      >
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-3 sm:px-6">
          <Link to="/" className="flex items-center gap-2 font-bold tracking-tight">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-500">
              <BookOpen className="h-4 w-4" />
            </span>
            <span className="text-base sm:text-lg">Opening Mastery</span>
          </Link>

          <nav className="hidden md:flex items-center gap-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = isActive(item.to);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  aria-current={active ? 'page' : undefined}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                    active
                      ? 'bg-emerald-500/15 text-emerald-500'
                      : settings.darkMode
                        ? 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center gap-1">
            {authMode === 'password' && (
              <button
                type="button"
                onClick={() => void logout().catch(() => {})}
                aria-label="Lock app"
                title="Lock app"
                className={`rounded-lg p-2 transition ${
                  settings.darkMode
                    ? 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Lock className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => void toggleDarkMode().catch(() => {})}
              aria-label="Toggle dark or light mode"
              title={settings.darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              className={`rounded-lg p-2 transition ${
                settings.darkMode
                  ? 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {settings.darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 mx-auto w-full max-w-7xl px-3 py-4 sm:px-6 pb-[calc(5rem+env(safe-area-inset-bottom))] md:pb-6">
        {children}
      </main>

      {/* Mobile Bottom Navigation */}
      <nav
        className={`md:hidden fixed bottom-0 inset-x-0 z-30 border-t pb-[env(safe-area-inset-bottom)] ${
          settings.darkMode
            ? 'border-slate-800 bg-slate-950/95'
            : 'border-slate-200 bg-white/95'
        }`}
      >
        <div className="grid grid-cols-5 h-14">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = isActive(item.to);
            return (
              <Link
                key={item.to}
                to={item.to}
                aria-current={active ? 'page' : undefined}
                className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
                  active
                    ? 'text-emerald-500'
                    : settings.darkMode
                      ? 'text-slate-400'
                      : 'text-slate-600'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
