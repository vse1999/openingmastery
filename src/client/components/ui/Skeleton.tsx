import type { ComponentPropsWithRef } from 'react';
import { useFocusMode } from '../Layout';

export type SkeletonProps = ComponentPropsWithRef<'div'>;

export function Skeleton({ className = '', ref, ...props }: SkeletonProps) {
  return (
    <div
      ref={ref}
      aria-hidden="true"
      className={['animate-pulse rounded-control bg-surface-control', className]
        .filter(Boolean)
        .join(' ')}
      {...props}
    />
  );
}

export interface TrainerSkeletonProps {
  label?: string;
}

export function TrainerSkeleton({ label = 'Loading trainer...' }: TrainerSkeletonProps) {
  useFocusMode(true);
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      className="flex w-full flex-col gap-3 md:h-[calc(100svh-var(--om-shell-top-h)-var(--om-shell-bottom-h)-1.75rem)]"
    >
      <span className="sr-only">{label}</span>

      {/* Top session bar skeleton */}
      <div className="flex items-center justify-between gap-2 sm:gap-3 border-b border-border pb-2.5 shrink-0 min-w-0 overflow-hidden">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <Skeleton className="h-7 w-14 sm:w-16 shrink-0" />
          <Skeleton className="h-5 w-24 sm:w-40 min-w-0" />
          <Skeleton className="hidden h-5 w-20 sm:block shrink-0" />
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Skeleton className="h-7 w-16 sm:w-20" />
          <Skeleton className="h-7 w-7" />
        </div>
      </div>

      {/* Main trainer workspace skeleton matching unified inspector */}
      <div className="grid grid-cols-1 gap-3 md:flex-1 md:min-h-0 md:grid-cols-[minmax(0,1fr)_370px] lg:grid-cols-[minmax(0,1fr)_430px] xl:grid-cols-[minmax(0,1fr)_480px] md:gap-4">
        {/* Board column */}
        <div className="flex flex-col items-center justify-center">
          <Skeleton className="aspect-square w-full max-w-[min(100%,52svh,460px)] md:max-w-[min(100%,calc(100svh-var(--om-shell-top-h)-var(--om-shell-bottom-h)-7rem),560px)] rounded-panel" />
        </div>

        {/* Unified Inspector column */}
        <div
          data-slot="panel"
          data-emphasis="default"
          className="flex flex-col divide-y divide-border overflow-hidden"
        >
          <div className="p-4 space-y-2">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-12 w-full" />
          </div>
          <div className="flex-1 p-4 space-y-2.5">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-4 w-4/6" />
          </div>
          <div className="grid grid-cols-2 gap-2 p-3">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        </div>
      </div>
    </div>
  );
}

export function ViewerSkeleton({ label = 'Loading study viewer...' }: { label?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      className="flex flex-col gap-2.5 lg:h-[calc(100svh-var(--om-shell-top-h)-var(--om-shell-bottom-h)-var(--om-main-pad-y,3.25rem)-2px)]"
    >
      <span className="sr-only">{label}</span>
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2 shrink-0">
        <div className="flex items-center gap-2">
          <Skeleton className="h-7 w-20" />
          <Skeleton className="h-5 w-48 max-w-[40vw]" />
        </div>
        <div className="flex items-center gap-1.5">
          <Skeleton className="h-7 w-28" />
          <Skeleton className="hidden sm:block h-7 w-24" />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_350px] lg:grid-cols-[280px_minmax(0,1fr)_390px] xl:grid-cols-[310px_minmax(0,1fr)_430px] lg:flex-1 lg:min-h-0">
        <Skeleton className="hidden lg:block h-full rounded-panel" />
        <div className="flex flex-col items-center justify-center gap-2.5">
          <Skeleton className="aspect-square w-full max-w-[min(100%,460px)] md:max-w-[520px] rounded-panel" />
          <Skeleton className="h-10 w-full max-w-[min(100%,460px)] md:max-w-[520px] rounded-control" />
        </div>
        <Skeleton className="h-72 md:h-full rounded-panel" />
      </div>
    </div>
  );
}
