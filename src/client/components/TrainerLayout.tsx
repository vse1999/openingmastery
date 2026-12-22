import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, SlidersHorizontal } from 'lucide-react';
import { useFocusMode } from './Layout';
import { BoardFrame, BottomSheet, Button, buttonClasses, Panel } from './ui';

export interface TrainerLayoutProps {
  title: string;
  subtitle?: string;
  progressText?: string;
  progressPct?: number | null;
  headerContext?: ReactNode;
  statusBadge?: ReactNode;
  syncStatus?: ReactNode;
  exitTo?: string;
  filterTriggerLabel?: string;
  filterContent?: ReactNode;
  desktopFilters?: ReactNode;
  contextBar?: ReactNode;
  topBanner?: ReactNode;
  board: ReactNode;
  feedbackStrip?: ReactNode;
  hideFeedbackOnDesktop?: boolean;
  expandFeedbackOnDesktop?: boolean;
  actionBar: ReactNode;
  sidePanel?: ReactNode;
  focusMode?: boolean;
}

function parseProgressPct(progressText?: string): number | null {
  if (!progressText) return null;
  const match = /(\d+)\s*\/\s*(\d+)/.exec(progressText);
  if (!match) return null;
  const current = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isFinite(current) || !Number.isFinite(total) || total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((current / total) * 100)));
}

export function TrainerLayout({
  title,
  subtitle,
  progressText,
  progressPct: progressPctProp,
  headerContext,
  statusBadge,
  syncStatus,
  exitTo = '/',
  filterTriggerLabel = 'Filter',
  filterContent,
  desktopFilters,
  contextBar,
  topBanner,
  board,
  feedbackStrip,
  hideFeedbackOnDesktop = false,
  expandFeedbackOnDesktop = false,
  actionBar,
  sidePanel,
  focusMode = true,
}: TrainerLayoutProps) {
  useFocusMode(focusMode);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const hasFilterSheet = Boolean(filterContent);
  const hasDesktopInlineFilters = Boolean(desktopFilters);
  const hasDesktopFeedback = !hideFeedbackOnDesktop && Boolean(feedbackStrip);
  const progressPct =
    progressPctProp !== undefined
      ? progressPctProp === null
        ? null
        : Math.max(0, Math.min(100, Math.round(progressPctProp)))
      : parseProgressPct(progressText);

  return (
    <div className="space-y-2.5 md:space-y-0 pb-[calc(4.75rem+env(safe-area-inset-bottom))] md:pb-0 [@media(max-width:767px)_and_(min-height:580px)]:pb-0 [@media(max-width:767px)_and_(min-height:580px)]:space-y-0 [@media(max-width:767px)_and_(min-height:580px)]:h-[calc(100dvh-var(--om-shell-top-h)-0.75rem)] [@media(max-width:767px)_and_(min-height:580px)]:flex [@media(max-width:767px)_and_(min-height:580px)]:flex-col [@media(max-width:767px)_and_(min-height:580px)]:gap-2 [@media(max-width:767px)_and_(min-height:580px)]:overflow-hidden md:h-[calc(100svh-var(--om-shell-top-h)-var(--om-shell-bottom-h)-1.75rem)] md:flex md:flex-col md:gap-2.5">
      {/* Unified Session Bar with 3 zones + decorative progress hairline */}
      <div
        data-slot="session-bar"
        className="relative flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 shrink-0 style-arena:border-l-3 style-arena:border-l-accent style-arena:pl-2.5"
      >
        {/* Left Zone: Exit + Identity + Progress */}
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <Link
            to={exitTo}
            aria-label="Exit session"
            className={buttonClasses({
              variant: 'secondary',
              size: 'xs',
              className: 'shrink-0 px-2 sm:px-2.5',
            })}
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Exit</span>
          </Link>

          <div className="min-w-0 flex items-center gap-2.5 flex-1">
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h1 className="om-display text-sm sm:text-base text-fg truncate style-editorial:text-lg style-console:text-xs style-console:uppercase style-console:tracking-wider">
                  {title}
                </h1>
                {progressText && (
                  <span className="text-xs font-medium text-fg-muted shrink-0 tabular-nums style-console:om-mono">
                    {progressText}
                  </span>
                )}
              </div>
              {subtitle && <p className="text-xs text-fg-muted truncate">{subtitle}</p>}
            </div>

            {/* Center Zone: Header Context */}
            {headerContext && (
              <div className="hidden sm:flex items-center gap-2 min-w-0 flex-1">
                {headerContext}
              </div>
            )}
          </div>
        </div>

        {/* Right Zone: Sync + Status + Filters */}
        <div className="flex items-center gap-1.5 shrink-0">
          {syncStatus}
          {statusBadge}
          {hasFilterSheet && (
            <Button
              variant="secondary"
              size="xs"
              onClick={() => setFiltersOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={filtersOpen}
              className={hasDesktopInlineFilters ? 'md:hidden' : undefined}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{filterTriggerLabel}</span>
            </Button>
          )}
        </div>

        {/* Purely decorative thin progress hairline when progressText holds parseable x/y */}
        {progressPct !== null && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-transparent overflow-hidden"
          >
            <div
              className="h-full bg-accent transition-[width] duration-200"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}
      </div>

      {/* Mobile-only headerContext strip when present */}
      {headerContext && <div className="sm:hidden shrink-0">{headerContext}</div>}

      {/* Optional Context Bar */}
      {contextBar && <div className="shrink-0">{contextBar}</div>}

      {/* Optional Inline Desktop Filters */}
      {desktopFilters && <div className="hidden md:block shrink-0">{desktopFilters}</div>}

      {/* Optional Top Banner (errors, warnings, mode tabs) */}
      {topBanner && <div className="shrink-0">{topBanner}</div>}

      {/* Zero-Scroll 2-Column Desktop Cockpit: Hero Board | Unified Inspector */}
      <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_370px] lg:grid-cols-[minmax(0,1fr)_430px] xl:grid-cols-[minmax(0,1fr)_480px] gap-2.5 md:gap-4 [@media(max-width:767px)_and_(min-height:580px)]:flex [@media(max-width:767px)_and_(min-height:580px)]:flex-col [@media(max-width:767px)_and_(min-height:580px)]:flex-1 [@media(max-width:767px)_and_(min-height:580px)]:min-h-0 md:flex-1 md:min-h-0 items-stretch">
        {/* Chessboard Hero Column */}
        <div className="flex flex-col items-center justify-center min-w-0 min-h-0 shrink-0 md:shrink md:[container-type:size] md:overflow-hidden">
          <div className="w-full max-w-[min(100%,470px)] sm:max-w-[min(100%,500px)] md:w-[min(100%,100cqh,600px)] md:max-w-none">
            <BoardFrame>{board}</BoardFrame>
          </div>
        </div>

        {/* Unified Right Inspector Column (Feedback + Side Panel + Docked Action Bar) */}
        <Panel
          emphasis="default"
          padding="none"
          className="flex flex-col min-w-0 min-h-0 [@media(max-width:767px)_and_(min-height:580px)]:flex-1 [@media(max-width:767px)_and_(min-height:580px)]:overflow-y-auto [@media(max-width:767px)_and_(min-height:580px)]:pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:h-full md:overflow-hidden divide-y divide-border"
        >
          {/* Feedback & Notes Zone */}
          {feedbackStrip && (
            <div
              aria-live="polite"
              aria-atomic="true"
              className={[
                'min-w-0 p-3 style-editorial:px-0 style-console:p-2.5 shrink-0',
                hideFeedbackOnDesktop
                  ? 'md:hidden'
                  : expandFeedbackOnDesktop
                    ? 'flex-1 min-h-0 flex flex-col'
                    : '',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              {feedbackStrip}
            </div>
          )}

          {/* Side Panel Zone */}
          {sidePanel && (
            <div
              className={`min-h-0 flex flex-col ${
                hasDesktopFeedback && expandFeedbackOnDesktop ? 'shrink-0' : 'flex-1'
              }`}
            >
              {sidePanel}
            </div>
          )}

          {/* Docked Action Bar (Fixed bottom thumb bar on mobile; inspector footer on desktop) */}
          <div
            data-slot="inspector-actions"
            className="fixed bottom-0 inset-x-0 z-20 border-t border-border bg-surface/95 px-3 py-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] backdrop-blur-md md:static md:border-t-0 md:bg-surface-subtle/60 md:px-3 md:py-2.5 md:backdrop-blur-none style-editorial:md:bg-transparent style-editorial:md:px-0 shrink-0"
          >
            <div className="mx-auto max-w-[1520px]">{actionBar}</div>
          </div>
        </Panel>
      </div>

      {/* Filter Bottom Sheet */}
      {filterContent && (
        <BottomSheet
          open={filtersOpen}
          onClose={() => setFiltersOpen(false)}
          title={filterTriggerLabel}
        >
          {filterContent}
        </BottomSheet>
      )}
    </div>
  );
}
