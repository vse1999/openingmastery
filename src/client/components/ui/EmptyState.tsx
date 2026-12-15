import type { ReactNode } from 'react';

export interface EmptyStateProps {
  icon: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className = '',
}: EmptyStateProps) {
  return (
    <div
      data-slot="empty-state"
      className={[
        'flex flex-col items-center justify-center text-center px-6 py-10 sm:py-14 space-y-4',
        'style-studio:rounded-panel style-studio:border style-studio:border-dashed style-studio:border-border-strong style-studio:bg-surface-subtle/70',
        'style-editorial:border-y style-editorial:border-border style-editorial:py-14',
        'style-console:rounded-control style-console:border style-console:border-border style-console:bg-surface',
        'style-arena:border style-arena:border-border-strong style-arena:border-l-4 style-arena:border-l-accent style-arena:bg-surface',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="relative flex items-center justify-center">
        <span
          aria-hidden="true"
          className="flex h-14 w-14 items-center justify-center rounded-panel border border-border bg-surface text-accent-text shadow-1 style-editorial:rounded-none style-editorial:border-border-strong style-arena:rounded-none style-arena:border-accent/50"
        >
          {icon}
        </span>
      </div>
      <div className="space-y-1.5 max-w-[54ch]">
        <h2 className="om-display text-lg sm:text-xl text-fg style-editorial:text-2xl style-console:text-sm style-console:uppercase style-console:tracking-wider">
          {title}
        </h2>
        {description ? (
          <p className="text-sm text-fg-muted leading-relaxed style-console:text-xs">
            {description}
          </p>
        ) : null}
      </div>
      {action ? (
        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">{action}</div>
      ) : null}
    </div>
  );
}
