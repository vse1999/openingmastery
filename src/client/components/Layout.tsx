import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  BarChart3,
  BookOpen,
  Brain,
  ChevronRight,
  GraduationCap,
  LayoutDashboard,
  LayoutGrid,
  Lock,
  Moon,
  Puzzle,
  ScanSearch,
  Settings,
  Sun,
} from 'lucide-react';
import { useAuth } from './AuthGate';
import { BottomSheet, Button } from './ui';
import { useSettings } from '../hooks/useSettings';

const NAV_ITEMS = [
  { to: '/', label: 'Library', icon: LayoutDashboard },
  { to: '/learn', label: 'Learn', icon: GraduationCap },
  { to: '/review', label: 'Review', icon: Brain },
  { to: '/puzzles', label: 'Puzzles', icon: Puzzle },
  { to: '/scanner', label: 'Scanner', icon: ScanSearch },
  { to: '/insights', label: 'Insights', icon: BarChart3 },
  { to: '/settings', label: 'Settings', icon: Settings },
];

const MOBILE_PRIMARY_NAV = NAV_ITEMS.slice(0, 4);

const MOBILE_MORE_ITEMS = [
  {
    to: '/scanner',
    label: 'Game Scanner',
    description: 'Sync Lichess & Chess.com games and scan repertoire',
    icon: ScanSearch,
  },
  {
    to: '/insights',
    label: 'Player Insights',
    description: 'Style profile, weakness clusters & AI coaching',
    icon: BarChart3,
  },
  {
    to: '/settings',
    label: 'Settings',
    description: 'Training limits, board themes & audio',
    icon: Settings,
  },
];

interface FocusModeContextValue {
  increment: () => void;
  decrement: () => void;
}

const FocusModeContext = createContext<FocusModeContextValue | null>(null);

/**
 * Hides the mobile bottom navigation bar and reclaims its bottom padding
 * while a focused training session is active. Ref-counted so nested callers
 * do not conflict. Desktop navigation is unaffected.
 */
export function useFocusMode(active: boolean): void {
  const ctx = useContext(FocusModeContext);
  useEffect(() => {
    if (!active || !ctx) return;
    ctx.increment();
    return () => {
      ctx.decrement();
    };
  }, [active, ctx]);
}

export function Layout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const { settings, toggleDarkMode } = useSettings();
  const { mode: authMode, logout } = useAuth();
  const [focusCount, setFocusCount] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);

  const focusModeCtx = useMemo<FocusModeContextValue>(
    () => ({
      increment: () => setFocusCount((c) => c + 1),
      decrement: () => setFocusCount((c) => Math.max(0, c - 1)),
    }),
    [],
  );

  const isFocusMode = focusCount > 0;

  const isActive = (to: string) => {
    if (to === '/') return pathname === '/' || pathname.startsWith('/viewer');
    return pathname.startsWith(to);
  };

  return (
    <FocusModeContext.Provider value={focusModeCtx}>
      <div className="min-h-screen flex flex-col bg-canvas text-fg">
        {/* Top Header */}
        <header className="sticky top-0 z-30 border-b border-border bg-surface/95 backdrop-blur-xs">
          <div className="mx-auto flex h-12 md:h-14 max-w-[1520px] items-center justify-between px-3 sm:px-6">
            <Link
              to="/"
              className="flex items-center gap-2 rounded-lg font-bold tracking-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-accent-text">
                <BookOpen className="h-4 w-4" aria-hidden="true" />
              </span>
              <span className="text-base sm:text-lg">Opening Mastery</span>
            </Link>

            <nav aria-label="Main navigation" className="hidden md:flex items-center gap-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = isActive(item.to);
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    aria-current={active ? 'page' : undefined}
                    className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas ${
                      active
                        ? 'bg-emerald-500/15 text-accent-text'
                        : 'text-fg-muted hover:bg-surface-control hover:text-fg'
                    }`}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>

            <div className="flex items-center gap-1">
              <Link
                to="/settings"
                aria-label="Settings"
                title="Settings"
                className={`md:hidden inline-flex h-9 w-9 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 ${
                  isActive('/settings')
                    ? 'bg-emerald-500/15 text-accent-text'
                    : 'text-fg-muted hover:bg-surface-control hover:text-fg'
                }`}
              >
                <Settings className="h-4 w-4" aria-hidden="true" />
              </Link>
              {authMode === 'password' && (
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => void logout().catch(() => {})}
                  aria-label="Lock app"
                  title="Lock app"
                  className="text-fg-muted"
                >
                  <Lock className="h-4 w-4" aria-hidden="true" />
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                onClick={() => void toggleDarkMode().catch(() => {})}
                aria-label="Toggle dark or light mode"
                title={settings.darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
                className="text-fg-muted"
              >
                {settings.darkMode ? (
                  <Sun className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Moon className="h-4 w-4" aria-hidden="true" />
                )}
              </Button>
            </div>
          </div>
        </header>

        {/* Main Content */}
        <main
          className={`flex-1 mx-auto w-full max-w-[1520px] px-3 sm:px-6 ${
            isFocusMode
              ? 'py-2 sm:py-3 md:pb-3'
              : 'py-4 pb-[calc(5rem+env(safe-area-inset-bottom))] md:pb-6'
          }`}
        >
          {children}
        </main>

        {/* Mobile Bottom Navigation (5 spacious items) */}
        {!isFocusMode && (
          <nav
            aria-label="Mobile navigation"
            className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t border-border bg-surface/95 backdrop-blur-xs pb-[env(safe-area-inset-bottom)]"
          >
            <div className="grid grid-cols-5 h-14">
              {MOBILE_PRIMARY_NAV.map((item) => {
                const Icon = item.icon;
                const active = isActive(item.to);
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    aria-current={active ? 'page' : undefined}
                    className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500/70 ${
                      active ? 'text-accent-text' : 'text-fg-muted hover:text-fg'
                    }`}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}

              <button
                type="button"
                onClick={() => setMoreOpen(true)}
                aria-haspopup="dialog"
                aria-expanded={moreOpen}
                className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500/70 ${
                  isActive('/scanner') || isActive('/insights') || isActive('/settings')
                    ? 'text-accent-text'
                    : 'text-fg-muted hover:text-fg'
                }`}
              >
                <LayoutGrid className="h-4 w-4" aria-hidden="true" />
                <span>More</span>
              </button>
            </div>
          </nav>
        )}

        <BottomSheet
          open={moreOpen}
          onClose={() => setMoreOpen(false)}
          title="Tools & Insights"
        >
          <div className="space-y-1.5">
            {MOBILE_MORE_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = isActive(item.to);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={() => setMoreOpen(false)}
                  className={`flex items-center justify-between gap-3 rounded-xl border p-3 transition-colors ${
                    active
                      ? 'border-emerald-500 bg-emerald-500/12 text-fg'
                      : 'border-border bg-surface-subtle hover:bg-surface-control text-fg'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                        active
                          ? 'bg-emerald-500/20 text-accent-text'
                          : 'bg-surface-control text-fg-muted'
                      }`}
                    >
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold">{item.label}</div>
                      <div className="text-xs text-fg-muted truncate">{item.description}</div>
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden="true" />
                </Link>
              );
            })}
          </div>
        </BottomSheet>
      </div>
    </FocusModeContext.Provider>
  );
}
