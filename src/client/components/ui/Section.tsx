import type { ReactNode } from 'react';

export interface SectionProps {
  id?: string;
  title?: ReactNode;
  eyebrow?: ReactNode;
  /** Decorative section index (e.g. "01", "02"), rendered aria-hidden */
  index?: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function Section({
  id,
  title,
  eyebrow,
  index,
  description,
  actions,
  children,
  className = '',
}: SectionProps) {
  const hasHeading = Boolean(title || eyebrow || actions);

  return (
    <section
      id={id}
      data-slot="section"
      className={[
        'space-y-3 style-editorial:space-y-4 style-console:space-y-2 scroll-mt-24',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {hasHeading ? (
        <div className="flex flex-wrap items-end justify-between gap-2 pb-1 style-editorial:border-t style-editorial:border-border style-editorial:pt-4 style-arena:border-l-3 style-arena:border-accent style-arena:pl-3">
          <div className="flex items-baseline gap-3 min-w-0">
            {index ? (
              <span
                aria-hidden="true"
                data-slot="section-index"
                className="select-none shrink-0 om-mono text-xs font-semibold text-fg-muted/65 style-arena:font-display style-arena:text-base style-arena:text-accent-text"
              >
                {index}
              </span>
            ) : null}
            <div className="min-w-0">
              {eyebrow ? <div className="om-eyebrow mb-0.5">{eyebrow}</div> : null}
              {title ? (
                <h2 className="om-display text-base sm:text-lg text-fg leading-snug style-editorial:text-2xl style-console:text-xs style-console:uppercase style-console:tracking-wider style-arena:text-xl">
                  {title}
                </h2>
              ) : null}
              {description ? (
                <p className="mt-0.5 text-xs text-fg-muted max-w-[68ch]">{description}</p>
              ) : null}
            </div>
          </div>

          {actions ? (
            <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full">{actions}</div>
          ) : null}
        </div>
      ) : null}

      {children}
    </section>
  );
}
