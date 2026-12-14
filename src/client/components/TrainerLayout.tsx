import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, SlidersHorizontal } from 'lucide-react';
import { useFocusMode } from './Layout';
import { BottomSheet, Button, buttonClasses } from './ui';

export interface TrainerLayoutProps {
  title: string;
  subtitle?: string;
  progressText?: string;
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
  actionBar: ReactNode;
  sidePanel?: ReactNode;
  focusMode?: boolean;
}

export function TrainerLayout({
  title,
  subtitle,
  progressText,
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
  actionBar,
  sidePanel,
  focusMode = true,
}: TrainerLayoutProps) {
  useFocusMode(focusMode);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const hasFilterSheet = Boolean(filterContent);
  const hasDesktopInlineFilters = Boolean(desktopFilters);

  return (
    <div className="space-y-2.5 md:space-y-4 pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:pb-0">
      {/* Compact Session Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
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

          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="text-sm sm:text-base font-bold text-fg truncate">
                {title}
              </h1>
              {progressText && (
                <span className="text-xs font-medium text-fg-muted shrink-0">
                  {progressText}
                </span>
              )}
            </div>
            {subtitle && (
              <p className="text-xs text-fg-muted truncate">{subtitle}</p>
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

      {/* Optional Context Bar (e.g. Section > Chapter breadcrumb & quick switcher) */}
      {contextBar && <div>{contextBar}</div>}

      {/* Optional Inline Desktop Filters */}
      {desktopFilters && <div className="hidden md:block">{desktopFilters}</div>}

      {/* Optional Top Banner (errors, warnings, mode tabs) */}
      {topBanner && <div>{topBanner}</div>}

      {/* Main Responsive Grid */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 md:gap-5 items-start">
        <div className="md:col-span-7 space-y-2.5">
          {/* Chessboard */}
          <div className="w-full">{board}</div>

          {/* Inline Feedback Strip directly beneath the board (always mounted for reliable aria-live) */}
          <div aria-live="polite" aria-atomic="true">
            {feedbackStrip}
          </div>

          {/* Thumb-reachable pinned bottom bar on mobile; inline on desktop */}
          <div className="fixed bottom-0 inset-x-0 z-20 border-t border-border bg-surface/95 px-3 py-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] backdrop-blur-xs md:static md:border-0 md:bg-transparent md:p-0 md:backdrop-blur-none">
            <div className="mx-auto max-w-7xl">{actionBar}</div>
          </div>
        </div>

        {/* Secondary Info Side Panel */}
        {sidePanel && (
          <div className="md:col-span-5 space-y-3">{sidePanel}</div>
        )}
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
