import type { ComponentPropsWithoutRef, ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'accent' | 'warn' | 'danger' | 'info';

export interface BadgeProps extends ComponentPropsWithoutRef<'span'> {
  tone?: BadgeTone;
  size?: 'xs' | 'sm';
  children: ReactNode;
}

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-surface-control text-fg-secondary border-border',
  accent:
    'bg-[color-mix(in_srgb,var(--om-accent)_14%,transparent)] text-accent-text border-[color-mix(in_srgb,var(--om-accent)_32%,transparent)]',
  warn: 'bg-[color-mix(in_srgb,var(--om-warn-text)_14%,transparent)] text-warn-text border-[color-mix(in_srgb,var(--om-warn-text)_34%,transparent)]',
  danger:
    'bg-[color-mix(in_srgb,var(--om-danger-text)_14%,transparent)] text-danger-text border-[color-mix(in_srgb,var(--om-danger-text)_34%,transparent)]',
  info: 'bg-[color-mix(in_srgb,var(--om-info-text)_14%,transparent)] text-info-text border-[color-mix(in_srgb,var(--om-info-text)_34%,transparent)]',
};

const SIZE_CLASSES: Record<'xs' | 'sm', string> = {
  xs: 'px-1.5 py-0.5 text-[10px] leading-tight',
  sm: 'px-2 py-0.5 text-[11px] leading-tight',
};

export function Badge({
  tone = 'neutral',
  size = 'sm',
  className = '',
  children,
  ...props
}: BadgeProps) {
  return (
    <span
      data-slot="badge"
      data-tone={tone}
      className={[
        'inline-flex items-center gap-1 border font-medium whitespace-nowrap tabular-nums',
        'rounded-full style-editorial:rounded-none style-console:rounded-chip style-console:om-mono style-arena:rounded-none style-arena:uppercase style-arena:tracking-wider style-arena:font-semibold',
        TONE_CLASSES[tone],
        SIZE_CLASSES[size],
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...props}
    >
      {children}
    </span>
  );
}

export const Tag = Badge;
export type TagProps = BadgeProps;
