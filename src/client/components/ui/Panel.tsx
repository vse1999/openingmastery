import type { ComponentPropsWithoutRef, ElementType, ReactNode } from 'react';

export type PanelEmphasis = 'hero' | 'default' | 'flat' | 'inset';
export type PanelPadding = 'none' | 'sm' | 'md' | 'lg';

const PADDING_CLASSES: Record<PanelPadding, string> = {
  none: '',
  sm: 'p-3 style-console:p-2',
  md: 'p-4 style-editorial:px-0 style-editorial:py-4 style-console:p-3',
  lg: 'p-5 sm:p-6 style-editorial:px-0 style-editorial:py-6 style-console:p-3.5',
};

export interface PanelProps extends ComponentPropsWithoutRef<'div'> {
  emphasis?: PanelEmphasis;
  padding?: PanelPadding;
  header?: ReactNode;
  footer?: ReactNode;
  as?: ElementType;
}

export function Panel({
  emphasis = 'default',
  padding = 'none',
  header,
  footer,
  as: Component = 'div',
  className = '',
  children,
  ...props
}: PanelProps) {
  const hasChrome = Boolean(header || footer);

  return (
    <Component
      data-slot="panel"
      data-emphasis={emphasis}
      className={[
        'text-fg transition-colors',
        !hasChrome ? PADDING_CLASSES[padding] : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...props}
    >
      {header}
      {hasChrome ? (
        <div className={PADDING_CLASSES[padding]}>{children}</div>
      ) : (
        children
      )}
      {footer ? (
        <div
          data-slot="panel-footer"
          className="border-t border-border px-4 py-2.5 style-editorial:px-0 style-console:px-3 style-console:py-2"
        >
          {footer}
        </div>
      ) : null}
    </Component>
  );
}

export interface PanelHeaderProps {
  title: ReactNode;
  eyebrow?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function PanelHeader({
  title,
  eyebrow,
  actions,
  className = '',
}: PanelHeaderProps) {
  return (
    <div
      data-slot="panel-header"
      className={[
        'flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3',
        'style-editorial:px-0 style-editorial:pb-2.5 style-editorial:pt-0',
        'style-console:px-3 style-console:py-1.5',
        'style-arena:px-4 style-arena:py-2.5',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="min-w-0">
        {eyebrow ? <div className="om-eyebrow mb-0.5">{eyebrow}</div> : null}
        <div className="om-display text-sm font-semibold text-fg leading-snug truncate style-editorial:text-lg style-console:text-xs style-console:uppercase style-console:tracking-wider style-arena:text-base">
          {title}
        </div>
      </div>
      {actions ? <div className="flex items-center gap-1.5 shrink-0">{actions}</div> : null}
    </div>
  );
}
