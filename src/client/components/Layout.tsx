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
  GraduationCap,
  LayoutDashboard,
  Lock,
  Moon,
  Puzzle,
  ScanSearch,
  Settings,
  Sun,
} from 'lucide-react';
import { useAuth } from './AuthGate';
import { Button } from './ui';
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
          <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-3 sm:px-6">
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
          className={`flex-1 mx-auto w-full max-w-7xl px-3 sm:px-6 ${
            isFocusMode
              ? 'py-2 sm:py-4 md:pb-6'
              : 'py-4 pb-[calc(5rem+env(safe-area-inset-bottom))] md:pb-6'
          }`}
        >
          {children}
        </main>

        {/* Mobile Bottom Navigation */}
        {!isFocusMode && (
          <nav
            aria-label="Mobile navigation"
            className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t border-border bg-surface/95 backdrop-blur-xs pb-[env(safe-area-inset-bottom)]"
          >
            <div className="grid grid-cols-7 h-14">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = isActive(item.to);
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    aria-current={active ? 'page' : undefined}
                    className={`flex flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500/70 ${
                      active ? 'text-accent-text' : 'text-fg-muted hover:text-fg'
                    }`}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </div>
          </nav>
        )}
      </div>
    </FocusModeContext.Provider>
  );
}
