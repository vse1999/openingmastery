import type { ComponentPropsWithRef } from 'react';

export type SkeletonProps = ComponentPropsWithRef<'div'>;

export function Skeleton({ className = '', ref, ...props }: SkeletonProps) {
  return (
    <div
      ref={ref}
      aria-hidden="true"
      className={['animate-pulse rounded-lg bg-surface-control', className]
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
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      className="mx-auto flex w-full max-w-6xl flex-col gap-4"
    >
      <span className="sr-only">{label}</span>

      {/* Top bar skeleton */}
      <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface px-4 py-3">
        <div className="flex items-center gap-3">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="hidden h-5 w-20 sm:block" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-20 rounded-lg" />
          <Skeleton className="h-8 w-8 rounded-lg" />
        </div>
      </div>

      {/* Main trainer workspace skeleton */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* Board column */}
        <div className="flex flex-col items-center gap-3">
          <Skeleton className="aspect-square w-full max-w-[600px] rounded-xl" />
          <div className="flex w-full max-w-[600px] items-center justify-between gap-2">
            <Skeleton className="h-9 w-28 rounded-xl" />
            <Skeleton className="h-9 w-24 rounded-xl" />
          </div>
        </div>

        {/* Side panel */}
        <div className="flex flex-col gap-3 rounded-2xl border border-border bg-surface p-4">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-16 w-full rounded-xl" />
          <div className="space-y-2 pt-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-4 w-4/6" />
          </div>
          <div className="mt-auto grid grid-cols-2 gap-2 pt-4">
            <Skeleton className="h-10 w-full rounded-xl" />
            <Skeleton className="h-10 w-full rounded-xl" />
          </div>
        </div>
      </div>
    </div>
  );
}
