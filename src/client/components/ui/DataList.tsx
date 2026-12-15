import type { ReactNode } from 'react';

export interface DataListProps {
  children: ReactNode;
  className?: string;
}

export function DataList({ children, className = '' }: DataListProps) {
  return (
    <div
      data-slot="data-list"
      className={[
        'divide-y divide-border',
        'style-editorial:border-y style-editorial:border-border',
        'style-console:border style-console:border-border style-console:rounded-control style-console:bg-surface',
        'style-arena:divide-y-0 style-arena:space-y-2',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {children}
    </div>
  );
}

export interface DataRowProps {
  leading?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  meta?: ReactNode;
  trailing?: ReactNode;
  selected?: boolean;
  /** Shows Editorial dotted leader between title and meta */
  tocLeader?: boolean;
  className?: string;
}

export function DataRow({
  leading,
  title,
  subtitle,
  meta,
  trailing,
  selected = false,
  tocLeader = false,
  className = '',
}: DataRowProps) {
  return (
    <div
      data-slot="data-row"
      data-selected={selected ? 'true' : undefined}
      className={[
        'flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 px-4 py-3 transition-colors',
        'style-editorial:px-2 style-editorial:py-3.5 style-editorial:hover:bg-surface-subtle/60',
        'style-console:px-3 style-console:py-2 style-console:hover:bg-surface-subtle',
        'style-arena:border style-arena:border-border style-arena:border-l-3 style-arena:border-l-border-strong style-arena:bg-surface style-arena:px-4 style-arena:py-3',
        selected
          ? 'bg-accent/10 style-console:border-l-2 style-console:border-l-accent style-arena:border-l-accent'
          : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="flex items-center gap-3 min-w-0 flex-1">
        {leading ? <div className="shrink-0">{leading}</div> : null}
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2 min-w-0">
            <div className="min-w-0 text-sm font-medium text-fg style-editorial:font-display style-editorial:text-base style-console:text-xs">
              {title}
            </div>
            {tocLeader && meta ? (
              <span
                aria-hidden="true"
                data-slot="data-row-leader"
                className="hidden"
              />
            ) : null}
            {tocLeader && meta ? (
              <div className="hidden style-editorial:block shrink-0 text-xs text-fg-muted tabular-nums">
                {meta}
              </div>
            ) : null}
          </div>
          {subtitle ? (
            <div className="mt-0.5 text-xs text-fg-muted">{subtitle}</div>
          ) : null}
        </div>
      </div>

      {meta ? (
        <div
          className={[
            'text-xs text-fg-muted tabular-nums shrink-0 style-console:om-mono',
            tocLeader ? 'style-editorial:hidden' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          {meta}
        </div>
      ) : null}

      {trailing ? (
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">{trailing}</div>
      ) : null}
    </div>
  );
}
