import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, SlidersHorizontal } from 'lucide-react';
import { useFocusMode } from './Layout';
import { BottomSheet, Button, buttonClasses } from './ui';

export interface TrainerLayoutProps {
  title: string;
  subtitle?: string;
  progressText?: string;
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

export function TrainerLayout({
  title,
  subtitle,
  progressText,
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

  const desktopGridRowsClass = !hasDesktopFeedback
    ? 'md:grid-rows-[minmax(0,1fr)_auto]'
    : expandFeedbackOnDesktop
      ? 'md:grid-rows-[minmax(0,1fr)_auto_auto]'
      : 'md:grid-rows-[auto_minmax(0,1fr)_auto]';

  return (
    <div className="space-y-2 md:space-y-0 pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:pb-0 md:h-[calc(100svh-var(--om-shell-top-h)-var(--om-shell-bottom-h)-1.75rem)] md:flex md:flex-col md:gap-2.5">
      {/* Compact Single-Row Session Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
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

          <div className="min-w-0 flex items-center gap-2 flex-1">
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h1 className="text-sm sm:text-base font-bold text-fg truncate">
                  {title}
                </h1>
                {progressText && (
                  <span className="text-xs font-medium text-fg-muted shrink-0 tabular-nums">
                    {progressText}
                  </span>
                )}
              </div>
              {subtitle && (
                <p className="text-xs text-fg-muted truncate">{subtitle}</p>
              )}
            </div>

            {headerContext && (
              <div className="hidden sm:flex items-center gap-2 min-w-0 flex-1">
                {headerContext}
              </div>
            )}
          </div>
        </div>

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
      </div>

      {/* Mobile-only headerContext strip when present */}
      {headerContext && <div className="sm:hidden shrink-0">{headerContext}</div>}

      {/* Optional Context Bar */}
      {contextBar && <div className="shrink-0">{contextBar}</div>}

      {/* Optional Inline Desktop Filters */}
      {desktopFilters && <div className="hidden md:block shrink-0">{desktopFilters}</div>}

      {/* Optional Top Banner (errors, warnings, mode tabs) */}
      {topBanner && <div className="shrink-0">{topBanner}</div>}

      {/* Zero-Scroll 2-Column Desktop Cockpit / Stacked Mobile Layout */}
      <div
        className={`grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_370px] lg:grid-cols-[minmax(0,1fr)_430px] xl:grid-cols-[minmax(0,1fr)_480px] ${desktopGridRowsClass} gap-2.5 md:gap-3.5 md:flex-1 md:min-h-0 items-stretch`}
      >
        {/* Chessboard (Left Column, full height on desktop) */}
        <div
          className={`md:col-start-1 md:row-start-1 ${
            !hasDesktopFeedback ? 'md:row-span-2' : 'md:row-span-3'
          } flex flex-col items-center justify-center min-w-0`}
        >
          <div className="w-full">{board}</div>
        </div>

        {/* Feedback & Notes Strip (Directly below board on mobile; TOP-RIGHT beside board on desktop) */}
        {feedbackStrip && (
          <div
            aria-live="polite"
            aria-atomic="true"
            className={`md:col-start-2 md:row-start-1 min-w-0 ${
              hideFeedbackOnDesktop
                ? 'md:hidden'
                : expandFeedbackOnDesktop
                  ? 'min-h-0 flex flex-col'
                  : ''
            }`}
          >
            {feedbackStrip}
          </div>
        )}

        {/* Side Panel (Middle of right column on desktop; stretches when needed or stays compact) */}
        {sidePanel && (
          <div
            className={`md:col-start-2 min-h-0 flex flex-col ${
              !hasDesktopFeedback ? 'md:row-start-1' : 'md:row-start-2'
            }`}
          >
            {sidePanel}
          </div>
        )}

        {/* Action Bar (Fixed bottom thumb bar on mobile; bottom-right anchored card on desktop) */}
        <div
          className={`fixed bottom-0 inset-x-0 z-20 border-t border-border bg-surface/95 px-3 py-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] backdrop-blur-xs md:static md:col-start-2 ${
            !hasDesktopFeedback ? 'md:row-start-2' : 'md:row-start-3'
          } md:rounded-2xl md:border md:border-border md:bg-surface md:p-2.5 md:backdrop-blur-none`}
        >
          <div className="mx-auto max-w-[1520px]">{actionBar}</div>
        </div>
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
