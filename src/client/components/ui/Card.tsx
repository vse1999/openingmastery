import type { ComponentPropsWithRef } from 'react';

export type CardPadding = 'none' | 'sm' | 'md' | 'lg';

const PADDING_CLASSES: Record<CardPadding, string> = {
  none: '',
  sm: 'p-3',
  md: 'p-4',
  lg: 'p-5',
};

export interface CardProps extends ComponentPropsWithRef<'div'> {
  padding?: CardPadding;
}

export function Card({
  padding = 'none',
  className = '',
  ref,
  ...props
}: CardProps) {
  return (
    <div
      ref={ref}
      className={[
        'rounded-2xl border border-border bg-surface text-fg',
        PADDING_CLASSES[padding],
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...props}
    />
  );
}
