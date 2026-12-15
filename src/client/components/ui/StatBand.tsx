import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';

export interface StatBandProps {
  children: ReactNode;
  columns?: 2 | 3 | 4;
  compact?: boolean;
  className?: string;
}

const COL_CLASSES: Record<2 | 3 | 4, string> = {
  2: 'grid-cols-2',
  3: 'grid-cols-1 sm:grid-cols-3',
  4: 'grid-cols-2 sm:grid-cols-4',
};

export function StatBand({
  children,
  columns = 4,
  compact = false,
  className = '',
}: StatBandProps) {
  return (
    <div
      data-slot="stat-band"
      className={[
        'grid overflow-hidden',
        COL_CLASSES[columns],
        // Studio: single clean segmented surface with hairline dividers
        'style-studio:rounded-panel style-studio:border style-studio:border-border style-studio:bg-surface style-studio:shadow-1',
        // Editorial: borderless typographic strip framed only by top/bottom hairline rules
        'style-editorial:border-y style-editorial:border-border style-editorial:bg-transparent',
        // Console: tight 1px grid strip
        'style-console:rounded-control style-console:border style-console:border-border style-console:bg-surface',
        // Arena: bold scoreboard strip with accent edge
        'style-arena:border style-arena:border-border-strong style-arena:border-l-3 style-arena:border-l-accent style-arena:bg-surface',
        'divide-y sm:divide-y-0 sm:divide-x divide-border',
        compact ? 'text-xs' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {children}
    </div>
  );
}

export type StatTone = 'default' | 'accent' | 'warn' | 'danger' | 'info';

const TONE_VALUE_CLASSES: Record<StatTone, string> = {
  default: 'text-fg',
  accent: 'text-accent-text',
  warn: 'text-warn-text',
  danger: 'text-danger-text',
  info: 'text-info-text',
};

export interface StatProps {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  trend?: ReactNode;
  tone?: StatTone;
  /** Optional route to make the stat cell a clickable Link */
  to?: string;
  className?: string;
}

export function Stat({
  label,
  value,
  hint,
  icon,
  trend,
  tone = 'default',
  to,
  className = '',
}: StatProps) {
  const baseClass = [
    'flex flex-col justify-between gap-1 px-4 py-3.5 min-w-0',
    'style-editorial:px-4 style-editorial:py-4',
    'style-console:px-3 style-console:py-2',
    'style-arena:px-4 style-arena:py-3',
    to
      ? 'group transition-colors hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70'
      : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  const inner = (
    <>
      <div className="flex items-center justify-between gap-2 text-xs text-fg-muted">
        <span className="om-eyebrow truncate">{label}</span>
        {to ? (
          <ArrowRight
            className="h-3.5 w-3.5 shrink-0 text-accent-text transition-transform group-hover:translate-x-0.5"
            aria-hidden="true"
          />
        ) : trend ? (
          <span className="shrink-0 text-[11px] font-medium tabular-nums">{trend}</span>
        ) : null}
      </div>

      <div className="flex items-baseline gap-2 min-w-0">
        {icon ? <span className="shrink-0 self-center">{icon}</span> : null}
        <span
          data-slot="stat-value"
          className={[
            'tabular-nums leading-none tracking-tight',
            'text-2xl font-bold',
            'style-editorial:text-3xl style-editorial:sm:text-4xl style-editorial:font-medium',
            'style-console:text-lg',
            'style-arena:text-3xl style-arena:sm:text-4xl',
            TONE_VALUE_CLASSES[tone],
          ].join(' ')}
        >
          {value}
        </span>
        {hint ? (
          <span className="text-xs font-medium text-fg-muted truncate">{hint}</span>
        ) : null}
      </div>
    </>
  );

  if (to) {
    return (
      <Link data-slot="stat" to={to} className={baseClass}>
        {inner}
      </Link>
    );
  }

  return (
    <div data-slot="stat" className={baseClass}>
      {inner}
    </div>
  );
}
