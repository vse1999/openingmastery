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
  Brain,
  ChevronRight,
  GraduationCap,
  Keyboard,
  LayoutDashboard,
  LayoutGrid,
  Lock,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Puzzle,
  ScanSearch,
  Settings,
  Sun,
  Swords,
} from 'lucide-react';
import type { DesignStyle } from '@shared/types';
import { useAuth } from './AuthGate';
import { ShortcutsModal } from './ShortcutsModal';
import { SyncStatusPill } from './SyncStatusPill';
import { HeaderThemePicker } from './ThemePicker';
import { BottomSheet, Button, buttonClasses } from './ui';
import { isModalOpen } from '../hooks/useModalDialog';
import { useSettings } from '../hooks/useSettings';

const NAV_ITEMS = [
  { to: '/', label: 'Library', icon: LayoutDashboard },
  { to: '/learn', label: 'Learn', icon: GraduationCap },
  { to: '/review', label: 'Review', icon: Brain },
  { to: '/drill', label: 'Drill', icon: Swords },
  { to: '/puzzles', label: 'Puzzles', icon: Puzzle },
  { to: '/scanner', label: 'Scanner', icon: ScanSearch },
  { to: '/insights', label: 'Insights', icon: BarChart3 },
  { to: '/settings', label: 'Settings', icon: Settings },
];

const TOP_NAV_ITEMS = NAV_ITEMS.filter((item) => item.to !== '/settings');

const MOBILE_PRIMARY_NAV = NAV_ITEMS.slice(0, 4);

const MOBILE_MORE_ITEMS = [
  {
    to: '/puzzles',
    label: 'Puzzles',
    description: 'Course exercises and weighted Find the Move drills',
    icon: Puzzle,
  },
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

/**
 * Geometric SVG emblem for Opening Mastery (chess board quadrant + crown finial).
 */
export function BrandMark({ size = 'sm' }: { size?: 'sm' | 'lg' }) {
  const boxClass = size === 'lg' ? 'h-12 w-12' : 'h-7 w-7';
  const svgClass = size === 'lg' ? 'h-7 w-7' : 'h-4 w-4';
  return (
    <span
      aria-hidden="true"
      className={[
        'flex shrink-0 items-center justify-center bg-accent/15 text-accent-text border border-accent/30',
        'rounded-control style-editorial:rounded-none style-editorial:bg-transparent style-editorial:border-border-strong style-arena:rounded-none style-arena:bg-accent style-arena:text-accent-fg style-arena:border-accent',
        boxClass,
      ].join(' ')}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className={svgClass}
        xmlns="http://www.w3.org/2000/svg"
      >
        <rect x="3" y="3" width="8" height="8" fill="currentColor" opacity="0.95" />
        <rect x="13" y="3" width="8" height="8" stroke="currentColor" strokeWidth="1.75" opacity="0.55" />
        <rect x="3" y="13" width="8" height="8" stroke="currentColor" strokeWidth="1.75" opacity="0.55" />
        <rect x="13" y="13" width="8" height="8" fill="currentColor" opacity="0.95" />
      </svg>
    </span>
  );
}

interface ShellUtilitiesProps {
  isSettingsActive: boolean;
  showMobileSettings?: boolean;
  showSyncStatus?: boolean;
  compact?: boolean;
  pickerPlacement?: 'bottom' | 'top';
  onOpenShortcuts?: () => void;
}

function ShellUtilities({
  isSettingsActive,
  showMobileSettings = true,
  showSyncStatus = true,
  compact = false,
  pickerPlacement = 'bottom',
  onOpenShortcuts,
}: ShellUtilitiesProps) {
  const { settings, setSiteTheme, setDesignStyle, toggleDarkMode } = useSettings();
  const { mode: authMode, logout } = useAuth();

  return (
    <div className="flex items-center gap-1 shrink-0">
      {showSyncStatus && <SyncStatusPill />}
      {onOpenShortcuts && (
        <span className="hidden sm:inline-flex">
          <Button
            variant="ghost"
            size={compact ? 'xs' : 'icon'}
            onClick={onOpenShortcuts}
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts (?)"
            className={compact ? 'h-6 min-h-0 px-1.5 text-fg-muted' : 'text-fg-muted'}
          >
            <Keyboard className={compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} aria-hidden="true" />
          </Button>
        </span>
      )}
      {showMobileSettings && (
        <Link
          to="/settings"
          aria-label="Settings"
          title="Settings"
          className={buttonClasses({
            variant: 'ghost',
            size: 'icon',
            className: `min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 ${
              isSettingsActive
                ? 'bg-accent/15 text-accent-text hover:bg-accent/20 hover:text-accent-text'
                : 'text-fg-muted'
            }`,
          })}
        >
          <Settings className="h-4 w-4" aria-hidden="true" />
        </Link>
      )}
      {authMode === 'password' && (
        <Button
          variant="ghost"
          size={compact ? 'xs' : 'icon'}
          onClick={() => void logout().catch(() => {})}
          aria-label="Lock app"
          title="Lock app"
          className={compact ? 'h-6 min-h-0 px-1.5 text-fg-muted' : 'text-fg-muted'}
        >
          <Lock className={compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} aria-hidden="true" />
        </Button>
      )}
      <HeaderThemePicker
        value={settings.siteTheme}
        onChange={(theme) => void setSiteTheme(theme).catch(() => {})}
        designStyle={settings.designStyle}
        onDesignStyleChange={(style) => void setDesignStyle(style).catch(() => {})}
        placement={pickerPlacement}
        compactTrigger={compact}
      />
      <Button
        variant="ghost"
        size={compact ? 'xs' : 'icon'}
        onClick={() => void toggleDarkMode().catch(() => {})}
        aria-label="Toggle dark or light mode"
        title={settings.darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
        className={
          compact
            ? 'h-6 min-h-0 px-1.5 text-fg-muted'
            : 'min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 text-fg-muted'
        }
      >
        {settings.darkMode ? (
          <Sun className={compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} aria-hidden="true" />
        ) : (
          <Moon className={compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} aria-hidden="true" />
        )}
      </Button>
    </div>
  );
}

interface MobileBottomNavProps {
  styleId: DesignStyle;
  isActive: (to: string) => boolean;
  moreOpen: boolean;
  onOpenMore: () => void;
}

function MobileBottomNav({
  styleId,
  isActive,
  moreOpen,
  onOpenMore,
}: MobileBottomNavProps) {
  const moreActive =
    isActive('/puzzles') ||
    isActive('/scanner') ||
    isActive('/insights') ||
    isActive('/settings');

  if (styleId === 'studio') {
    return (
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed [@media(max-height:480px)]:relative [@media(max-height:480px)]:z-10 bottom-0 inset-x-0 z-30 bg-gradient-to-t from-canvas via-canvas/90 to-transparent px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] pointer-events-none"
      >
        <div className="pointer-events-auto mx-auto max-w-md grid grid-cols-5 h-14 rounded-panel border border-border-strong bg-surface/95 backdrop-blur-md shadow-3 px-1">
          {MOBILE_PRIMARY_NAV.map((item) => {
            const Icon = item.icon;
            const active = isActive(item.to);
            return (
              <Link
                key={item.to}
                to={item.to}
                aria-current={active ? 'page' : undefined}
                className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70 ${
                  active ? 'text-accent-text' : 'text-fg-muted hover:text-fg'
                }`}
              >
                <span
                  className={`flex items-center justify-center rounded-full px-3 py-0.5 transition-colors ${
                    active ? 'bg-accent/15' : ''
                  }`}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
                <span>{item.label}</span>
              </Link>
            );
          })}
          <button
            type="button"
            onClick={onOpenMore}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70 ${
              moreActive ? 'text-accent-text' : 'text-fg-muted hover:text-fg'
            }`}
          >
            <span
              className={`flex items-center justify-center rounded-full px-3 py-0.5 transition-colors ${
                moreActive ? 'bg-accent/15' : ''
              }`}
            >
              <LayoutGrid className="h-4 w-4" aria-hidden="true" />
            </span>
            <span>More</span>
          </button>
        </div>
      </nav>
    );
  }

  return (
    <nav
      aria-label="Mobile navigation"
      className={[
        'md:hidden fixed [@media(max-height:480px)]:relative [@media(max-height:480px)]:z-10 bottom-0 inset-x-0 z-30 border-t border-border bg-surface/95 backdrop-blur-xs pb-[env(safe-area-inset-bottom)]',
        styleId === 'arena' ? 'border-t-border-strong' : '',
      ].join(' ')}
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
              className={[
                'relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70',
                styleId === 'arena' ? 'om-display text-[11px] tracking-wider uppercase font-bold' : '',
                active ? 'text-accent-text' : 'text-fg-muted hover:text-fg',
              ].join(' ')}
            >
              {active && (styleId === 'console' || styleId === 'arena' || styleId === 'editorial') && (
                <span
                  aria-hidden="true"
                  className={`absolute top-0 inset-x-2 ${
                    styleId === 'arena' ? 'h-[3px]' : 'h-[2px]'
                  } bg-accent`}
                />
              )}
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span>{item.label}</span>
            </Link>
          );
        })}

        <button
          type="button"
          onClick={onOpenMore}
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          className={[
            'relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70',
            styleId === 'arena' ? 'om-display text-[11px] tracking-wider uppercase font-bold' : '',
            moreActive ? 'text-accent-text' : 'text-fg-muted hover:text-fg',
          ].join(' ')}
        >
          {moreActive && (styleId === 'console' || styleId === 'arena' || styleId === 'editorial') && (
            <span
              aria-hidden="true"
              className={`absolute top-0 inset-x-2 ${
                styleId === 'arena' ? 'h-[3px]' : 'h-[2px]'
              } bg-accent`}
            />
          )}
          <LayoutGrid className="h-4 w-4" aria-hidden="true" />
          <span>More</span>
        </button>
      </div>
    </nav>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const { settings } = useSettings();
  const { mode: authMode, logout } = useAuth();
  const [focusCount, setFocusCount] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const [railPinned, setRailPinned] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isModalOpen()) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      setShortcutsOpen((v) => !v);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const styleId = settings.designStyle;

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

  const activeRouteLabel = useMemo(() => {
    if (pathname.startsWith('/viewer')) return 'Viewer';
    const match = NAV_ITEMS.find((item) =>
      item.to === '/' ? pathname === '/' : pathname.startsWith(item.to),
    );
    return match?.label ?? 'Library';
  }, [pathname]);

  const iconStroke = styleId === 'console' ? 1.75 : styleId === 'arena' ? 2.25 : 2;

  const mainPaddingClass = isFocusMode
    ? 'py-2 sm:py-3 md:pb-3'
    : styleId === 'console'
      ? 'py-3 pb-[calc(5rem+env(safe-area-inset-bottom))] md:pb-10'
      : styleId === 'editorial'
        ? 'py-6 sm:py-8 pb-[calc(5rem+env(safe-area-inset-bottom))] md:pb-12'
        : 'py-5 pb-[calc(5.25rem+env(safe-area-inset-bottom))] md:pb-8';

  const skipLink = (
    <a
      href="#main-content"
      className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-accent focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-accent-fg focus:shadow-2 focus:outline-none"
    >
      Skip to content
    </a>
  );

  const moreSheet = (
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
              className={`flex items-center justify-between gap-3 rounded-inset border p-3 transition-colors ${
                active
                  ? 'border-accent bg-accent/12 text-fg'
                  : 'border-border bg-surface-subtle hover:bg-surface-control text-fg'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-control ${
                    active
                      ? 'bg-accent/20 text-accent-text'
                      : 'bg-surface-control text-fg-muted'
                  }`}
                >
                  <Icon className="h-4 w-4" strokeWidth={iconStroke} aria-hidden="true" />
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
  );

  /* ======================================================================
     SHELL C: CONSOLE — Left icon rail + slim breadcrumb topbar + status bar
     ====================================================================== */
  if (styleId === 'console') {
    return (
      <FocusModeContext.Provider value={focusModeCtx}>
        <div className="min-h-screen flex bg-canvas text-fg">
          {skipLink}

          {/* Desktop Left Icon Rail */}
          <aside
            aria-label="Main navigation"
            className={`group/rail hidden md:flex fixed inset-y-0 left-0 z-30 flex-col border-r border-border bg-surface-subtle transition-[width] duration-150 ${
              railPinned ? 'w-[220px]' : 'w-14 hover:w-[220px] focus-within:w-[220px]'
            }`}
          >
            <div className="flex h-[var(--om-shell-top-h)] items-center gap-2.5 border-b border-border px-3 overflow-hidden shrink-0">
              <Link
                to="/"
                className="flex items-center gap-2.5 min-w-0 rounded-chip focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <BrandMark />
                <span
                  className={`om-mono text-xs font-semibold tracking-tight text-fg whitespace-nowrap transition-opacity duration-150 ${
                    railPinned
                      ? 'opacity-100'
                      : 'opacity-0 group-hover/rail:opacity-100 group-focus-within/rail:opacity-100'
                  }`}
                >
                  Opening Mastery
                </span>
              </Link>
            </div>

            <nav aria-label="Main navigation" className="flex-1 py-2 overflow-y-auto overflow-x-hidden">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = isActive(item.to);
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    aria-current={active ? 'page' : undefined}
                    title={item.label}
                    className={`relative flex items-center gap-3 px-4 py-2 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70 ${
                      active
                        ? 'bg-accent/12 text-accent-text'
                        : 'text-fg-muted hover:bg-surface-control/70 hover:text-fg'
                    }`}
                  >
                    {active && (
                      <span
                        aria-hidden="true"
                        className="absolute left-0 inset-y-0 w-0.5 bg-accent"
                      />
                    )}
                    <Icon
                      className="h-4 w-4 shrink-0"
                      strokeWidth={iconStroke}
                      aria-hidden="true"
                    />
                    <span
                      className={`truncate transition-opacity duration-150 ${
                        railPinned
                          ? 'opacity-100'
                          : 'opacity-0 group-hover/rail:opacity-100 group-focus-within/rail:opacity-100'
                      }`}
                    >
                      {item.label}
                    </span>
                  </Link>
                );
              })}
            </nav>

            <div className="border-t border-border p-2 shrink-0 flex items-center justify-center">
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setRailPinned((p) => !p)}
                aria-pressed={railPinned}
                aria-label={railPinned ? 'Unpin sidebar' : 'Pin sidebar'}
                title={railPinned ? 'Collapse sidebar' : 'Pin sidebar open'}
                className="w-full justify-start px-2 text-fg-muted overflow-hidden"
              >
                {railPinned ? (
                  <PanelLeftClose className="h-4 w-4 shrink-0" aria-hidden="true" />
                ) : (
                  <PanelLeftOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <span
                  className={`truncate text-[11px] transition-opacity duration-150 ${
                    railPinned
                      ? 'opacity-100'
                      : 'opacity-0 group-hover/rail:opacity-100 group-focus-within/rail:opacity-100'
                  }`}
                >
                  {railPinned ? 'Collapse' : 'Pin rail'}
                </span>
              </Button>
            </div>
          </aside>

          {/* Right Workspace Column */}
          <div
            className={`flex-1 flex flex-col min-w-0 transition-[padding] duration-150 ${
              railPinned ? 'md:pl-[220px]' : 'md:pl-14'
            }`}
          >
            {/* Slim Top Bar */}
            <header className="sticky top-0 z-20 h-[var(--om-shell-top-h)] border-b border-border bg-surface/95 backdrop-blur-xs">
              <div className="flex h-full items-center justify-between px-3 sm:px-4 gap-3">
                {/* Mobile brand + Desktop breadcrumbs */}
                <div className="flex items-center gap-2 min-w-0">
                  <Link
                    to="/"
                    className="md:hidden flex items-center gap-2 min-w-0 rounded-chip focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                  >
                    <BrandMark />
                    <span className="om-mono text-xs font-semibold truncate">Opening Mastery</span>
                  </Link>
                  <div className="hidden md:flex items-center gap-2 text-xs om-mono text-fg-muted min-w-0">
                    <span className="text-fg-muted/70">OM</span>
                    <span aria-hidden="true">/</span>
                    <span className="text-fg font-semibold uppercase tracking-wider truncate">
                      {activeRouteLabel}
                    </span>
                  </div>
                </div>

                {/* Mobile utilities (desktop utilities live in bottom status bar + lock here) */}
                <div className="md:hidden">
                  <ShellUtilities isSettingsActive={isActive('/settings')} />
                </div>
                <div className="hidden md:flex items-center gap-2">
                  {authMode === 'password' && (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => void logout().catch(() => {})}
                      aria-label="Lock app"
                      title="Lock app"
                      className="h-6 min-h-0 px-2 text-fg-muted text-[11px]"
                    >
                      <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Lock</span>
                    </Button>
                  )}
                </div>
              </div>
            </header>

            <main
              id="main-content"
              tabIndex={-1}
              className={`flex-1 mx-auto w-full max-w-[1680px] px-3 sm:px-4 focus:outline-none ${mainPaddingClass}`}
            >
              {children}
            </main>

            {/* Desktop Bottom Status Bar */}
            <footer
              aria-label="Workspace status bar"
              className={`hidden md:flex fixed bottom-0 right-0 z-20 h-[var(--om-shell-bottom-h)] items-center justify-between gap-3 border-t border-border bg-surface-subtle px-3 text-[11px] text-fg-muted transition-[left] duration-150 ${
                railPinned ? 'left-[220px]' : 'left-14'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="inline-flex items-center gap-1.5 om-mono text-[10px] uppercase tracking-wider">
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent" />
                  <span>{activeRouteLabel}</span>
                </span>
                <SyncStatusPill />
              </div>
              <ShellUtilities
                isSettingsActive={isActive('/settings')}
                showMobileSettings={false}
                showSyncStatus={false}
                compact
                pickerPlacement="top"
                onOpenShortcuts={() => setShortcutsOpen(true)}
              />
            </footer>
          </div>

          {!isFocusMode && (
            <MobileBottomNav
              styleId={styleId}
              isActive={isActive}
              moreOpen={moreOpen}
              onOpenMore={() => setMoreOpen(true)}
            />
          )}
          {moreSheet}
          <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        </div>
      </FocusModeContext.Provider>
    );
  }

  /* ======================================================================
     SHELL B: EDITORIAL — Grandmaster journal masthead + underline nav
     ====================================================================== */
  if (styleId === 'editorial') {
    return (
      <FocusModeContext.Provider value={focusModeCtx}>
        <div className="min-h-screen flex flex-col bg-canvas text-fg">
          {skipLink}

          <header className="sticky top-0 z-30 border-b border-border bg-canvas/95 backdrop-blur-xs">
            <div className="mx-auto max-w-[1200px] px-4 sm:px-8">
              {/* Top masthead row */}
              <div className="flex h-14 items-center justify-between gap-4">
                <Link
                  to="/"
                  className="flex items-center gap-2.5 min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                >
                  <BrandMark />
                  <span className="om-display text-lg sm:text-2xl tracking-tight text-fg truncate">
                    Opening Mastery
                  </span>
                </Link>

                <ShellUtilities
                  isSettingsActive={isActive('/settings')}
                  onOpenShortcuts={() => setShortcutsOpen(true)}
                />
              </div>

              {/* Desktop editorial nav row with hairline divider */}
              <nav
                aria-label="Main navigation"
                className="hidden md:flex items-center gap-6 border-t border-border h-9"
              >
                {TOP_NAV_ITEMS.map((item) => {
                  const active = isActive(item.to);
                  return (
                    <Link
                      key={item.to}
                      to={item.to}
                      aria-current={active ? 'page' : undefined}
                      className={`relative flex h-full items-center text-xs uppercase tracking-[0.12em] font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
                        active ? 'text-fg' : 'text-fg-muted hover:text-fg'
                      }`}
                    >
                      <span>{item.label}</span>
                      {active && (
                        <span
                          aria-hidden="true"
                          className="absolute inset-x-0 bottom-0 h-0.5 bg-accent"
                        />
                      )}
                    </Link>
                  );
                })}
              </nav>
            </div>
          </header>

          <main
            id="main-content"
            tabIndex={-1}
            className={`flex-1 mx-auto w-full max-w-[1200px] px-4 sm:px-8 focus:outline-none ${mainPaddingClass}`}
          >
            {children}
          </main>

          {!isFocusMode && (
            <MobileBottomNav
              styleId={styleId}
              isActive={isActive}
              moreOpen={moreOpen}
              onOpenMore={() => setMoreOpen(true)}
            />
          )}
          {moreSheet}
          <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        </div>
      </FocusModeContext.Provider>
    );
  }

  /* ======================================================================
     SHELL D: ARENA — Tournament broadcast bar with 3px active accent strip
     ====================================================================== */
  if (styleId === 'arena') {
    return (
      <FocusModeContext.Provider value={focusModeCtx}>
        <div className="min-h-screen flex flex-col bg-canvas text-fg">
          {skipLink}

          <header className="sticky top-0 z-30 border-b border-border-strong bg-surface/95 backdrop-blur-xs">
            <div className="mx-auto flex h-[var(--om-shell-top-h)] max-w-[1520px] items-stretch justify-between px-3 sm:px-6 gap-4">
              <Link
                to="/"
                className="flex items-center gap-2.5 min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <BrandMark />
                <span className="md:hidden xl:inline om-display text-base sm:text-xl font-bold uppercase tracking-[0.06em] text-fg truncate">
                  Opening Mastery
                </span>
              </Link>

              <nav
                aria-label="Main navigation"
                className="hidden md:flex items-stretch gap-0.5 lg:gap-1"
              >
                {TOP_NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const active = isActive(item.to);
                  return (
                    <Link
                      key={item.to}
                      to={item.to}
                      aria-current={active ? 'page' : undefined}
                      className={`relative flex items-center gap-1.5 px-2.5 lg:px-3.5 text-xs lg:text-sm om-display font-bold uppercase tracking-[0.06em] whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70 ${
                        active
                          ? 'bg-accent/14 text-fg'
                          : 'text-fg-muted hover:bg-surface-control/60 hover:text-fg'
                      }`}
                    >
                      <Icon
                        className="hidden lg:block h-4 w-4 shrink-0"
                        strokeWidth={iconStroke}
                        aria-hidden="true"
                      />
                      <span>{item.label}</span>
                      {active && (
                        <span
                          aria-hidden="true"
                          className="absolute inset-x-0 bottom-0 h-[3px] bg-accent"
                        />
                      )}
                    </Link>
                  );
                })}
              </nav>

              <div className="flex items-center">
                <ShellUtilities
                  isSettingsActive={isActive('/settings')}
                  onOpenShortcuts={() => setShortcutsOpen(true)}
                />
              </div>
            </div>
          </header>

          <main
            id="main-content"
            tabIndex={-1}
            className={`flex-1 mx-auto w-full max-w-[1520px] px-3 sm:px-6 focus:outline-none ${mainPaddingClass}`}
          >
            {children}
          </main>

          {!isFocusMode && (
            <MobileBottomNav
              styleId={styleId}
              isActive={isActive}
              moreOpen={moreOpen}
              onOpenMore={() => setMoreOpen(true)}
            />
          )}
          {moreSheet}
          <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        </div>
      </FocusModeContext.Provider>
    );
  }

  /* ======================================================================
     SHELL A: STUDIO (Default) — Slim top bar + centered floating pill dock
     ====================================================================== */
  return (
    <FocusModeContext.Provider value={focusModeCtx}>
      <div className="min-h-screen flex flex-col bg-canvas text-fg">
        {skipLink}

        <header className="sticky top-0 z-30 border-b border-border/70 bg-canvas/85 backdrop-blur-md">
          <div className="mx-auto flex h-[var(--om-shell-top-h)] max-w-[1440px] items-center justify-between gap-3 px-3 sm:px-6">
            <Link
              to="/"
              className="flex items-center gap-2.5 rounded-control font-semibold tracking-tight min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas"
            >
              <BrandMark />
              <span className="md:hidden xl:inline om-display text-sm sm:text-base text-fg truncate">
                Opening Mastery
              </span>
            </Link>

            {/* Centered floating segmented nav dock */}
            <nav
              aria-label="Main navigation"
              className="hidden md:flex items-center gap-0.5 rounded-full border border-border bg-surface-subtle/90 p-1 shadow-1"
            >
              {TOP_NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = isActive(item.to);
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    aria-current={active ? 'page' : undefined}
                    className={`flex items-center gap-1.5 rounded-full px-2.5 lg:px-3.5 py-1 text-xs lg:text-sm font-medium whitespace-nowrap transition-[background-color,color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
                      active
                        ? 'bg-surface text-fg shadow-1 ring-1 ring-border-strong/70'
                        : 'text-fg-muted hover:text-fg hover:bg-surface/50'
                    }`}
                  >
                    <Icon
                      className={`hidden xl:block h-3.5 w-3.5 shrink-0 ${
                        active ? 'text-accent-text' : ''
                      }`}
                      strokeWidth={iconStroke}
                      aria-hidden="true"
                    />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>

            <ShellUtilities
              isSettingsActive={isActive('/settings')}
              onOpenShortcuts={() => setShortcutsOpen(true)}
            />
          </div>
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          className={`flex-1 mx-auto w-full max-w-[1440px] px-3 sm:px-6 focus:outline-none ${mainPaddingClass}`}
        >
          {children}
        </main>

        {!isFocusMode && (
          <MobileBottomNav
            styleId={styleId}
            isActive={isActive}
            moreOpen={moreOpen}
            onOpenMore={() => setMoreOpen(true)}
          />
        )}
        {moreSheet}
        <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      </div>
    </FocusModeContext.Provider>
  );
}
