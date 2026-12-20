import type { ReactNode } from 'react';

export interface PageHeaderProps {
  title: ReactNode;
  eyebrow?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
  className?: string;
}

export function PageHeader({
  title,
  eyebrow,
  description,
  actions,
  meta,
  className = '',
}: PageHeaderProps) {
  return (
    <header
      data-slot="page-header"
      className={[
        'flex flex-col gap-3',
        'style-studio:pb-1',
        'style-editorial:pb-5 style-editorial:border-b style-editorial:border-border',
        'style-console:pb-2.5 style-console:border-b style-console:border-border',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 sm:gap-4">
        <div className="min-w-0 max-w-[68ch] space-y-1">
          {eyebrow ? (
            <div className="om-eyebrow flex items-center gap-2">
              <span
                aria-hidden="true"
                className="hidden style-arena:inline-block h-1.5 w-1.5 bg-accent"
              />
              <span>{eyebrow}</span>
            </div>
          ) : null}
          <h1 className="om-display text-2xl sm:text-3xl leading-[1.1] text-fg style-editorial:text-4xl style-editorial:sm:text-5xl style-console:text-lg style-arena:text-3xl style-arena:sm:text-4xl">
            {title}
          </h1>
          {description ? (
            <p className="text-sm text-fg-muted leading-relaxed style-editorial:text-base style-editorial:italic style-console:text-xs">
              {description}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
          {meta ? (
            <div className="hidden style-arena:flex items-center">{meta}</div>
          ) : null}
          {actions ? (
            <div className="flex flex-wrap items-center justify-start sm:justify-end gap-2">
              {actions}
            </div>
          ) : null}
        </div>
      </div>

      {meta ? (
        <div className="style-arena:hidden">{meta}</div>
      ) : null}
    </header>
  );
}
