import type { ReactNode } from 'react';

export interface BentoGridProps {
  children: ReactNode;
  /** When true, Console style tiles child panels with shared 1px borders */
  tiled?: boolean;
  gap?: 'sm' | 'md' | 'lg';
  className?: string;
}

const GAP_CLASSES: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'gap-2.5 style-console:gap-1.5',
  md: 'gap-4 style-editorial:gap-6 style-console:gap-2 style-arena:gap-3.5',
  lg: 'gap-5 style-editorial:gap-8 style-console:gap-2.5 style-arena:gap-4',
};

export function BentoGrid({
  children,
  tiled = false,
  gap = 'md',
  className = '',
}: BentoGridProps) {
  return (
    <div
      data-slot="bento-grid"
      data-tiled={tiled ? 'true' : undefined}
      className={['grid grid-cols-12', GAP_CLASSES[gap], className]
        .filter(Boolean)
        .join(' ')}
    >
      {children}
    </div>
  );
}

const BASE_SPANS: Record<number, string> = {
  1: 'col-span-1',
  2: 'col-span-2',
  3: 'col-span-3',
  4: 'col-span-4',
  5: 'col-span-5',
  6: 'col-span-6',
  7: 'col-span-7',
  8: 'col-span-8',
  9: 'col-span-9',
  10: 'col-span-10',
  11: 'col-span-11',
  12: 'col-span-12',
};

const SM_SPANS: Record<number, string> = {
  3: 'sm:col-span-3',
  4: 'sm:col-span-4',
  5: 'sm:col-span-5',
  6: 'sm:col-span-6',
  7: 'sm:col-span-7',
  8: 'sm:col-span-8',
  12: 'sm:col-span-12',
};

const MD_SPANS: Record<number, string> = {
  3: 'md:col-span-3',
  4: 'md:col-span-4',
  5: 'md:col-span-5',
  6: 'md:col-span-6',
  7: 'md:col-span-7',
  8: 'md:col-span-8',
  9: 'md:col-span-9',
  12: 'md:col-span-12',
};

const LG_SPANS: Record<number, string> = {
  3: 'lg:col-span-3',
  4: 'lg:col-span-4',
  5: 'lg:col-span-5',
  6: 'lg:col-span-6',
  7: 'lg:col-span-7',
  8: 'lg:col-span-8',
  9: 'lg:col-span-9',
  12: 'lg:col-span-12',
};

const ROW_SPANS: Record<number, string> = {
  1: 'row-span-1',
  2: 'lg:row-span-2',
  3: 'lg:row-span-3',
};

export interface BentoItemProps {
  span?: {
    base?: number;
    sm?: number;
    md?: number;
    lg?: number;
  };
  rows?: 1 | 2 | 3;
  children: ReactNode;
  className?: string;
}

export function BentoItem({
  span = { base: 12 },
  rows,
  children,
  className = '',
}: BentoItemProps) {
  const classes = [
    'min-w-0',
    BASE_SPANS[span.base ?? 12] ?? 'col-span-12',
    span.sm ? SM_SPANS[span.sm] : '',
    span.md ? MD_SPANS[span.md] : '',
    span.lg ? LG_SPANS[span.lg] : '',
    rows ? ROW_SPANS[rows] : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return <div className={classes}>{children}</div>;
}
