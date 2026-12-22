import type { ComponentPropsWithRef } from 'react';

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'warn'
  | 'danger'
  | 'outline';

export type ButtonSize = 'xs' | 'sm' | 'md' | 'icon';

export interface ButtonStyleOptions {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  className?: string;
}

const BASE_CLASSES =
  'inline-flex items-center justify-center gap-1.5 font-medium transition-[background-color,border-color,color,transform,opacity] duration-150 select-none cursor-pointer active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100';

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-accent text-accent-fg hover:bg-accent-hover shadow-1 style-console:shadow-none',
  secondary:
    'bg-surface-control text-fg hover:bg-surface-control-hover border border-border style-editorial:bg-transparent style-editorial:border-border-strong style-editorial:hover:bg-surface-subtle',
  ghost:
    'bg-transparent text-fg-secondary hover:bg-surface-control hover:text-fg style-editorial:hover:bg-transparent style-editorial:hover:underline style-editorial:underline-offset-4',
  warn: 'bg-[color-mix(in_srgb,var(--om-warn-text)_14%,transparent)] text-warn-text border border-[color-mix(in_srgb,var(--om-warn-text)_36%,transparent)] hover:bg-[color-mix(in_srgb,var(--om-warn-text)_22%,transparent)]',
  danger:
    'bg-[color-mix(in_srgb,var(--om-danger-text)_14%,transparent)] text-danger-text border border-[color-mix(in_srgb,var(--om-danger-text)_36%,transparent)] hover:bg-[color-mix(in_srgb,var(--om-danger-text)_22%,transparent)]',
  outline:
    'bg-transparent text-fg border border-border-strong hover:bg-surface-control',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'min-h-[30px] [@media(pointer:coarse)]:min-h-9 style-console:min-h-[26px] px-2.5 py-1 text-xs rounded-control',
  sm: 'min-h-[38px] [@media(pointer:coarse)]:min-h-11 sm:min-h-[var(--om-control-h-sm)] px-3 py-1.5 text-xs rounded-control',
  md: 'min-h-[42px] [@media(pointer:coarse)]:min-h-11 sm:min-h-[var(--om-control-h-md)] px-4 py-2 text-sm style-console:text-xs rounded-control',
  icon: 'h-[38px] w-[38px] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 sm:h-[var(--om-control-h-sm)] sm:w-[var(--om-control-h-sm)] p-0 text-sm rounded-control',
};

export function buttonClasses({
  variant = 'secondary',
  size = 'md',
  fullWidth = false,
  className = '',
}: ButtonStyleOptions = {}): string {
  return [
    BASE_CLASSES,
    VARIANT_CLASSES[variant],
    SIZE_CLASSES[size],
    fullWidth ? 'w-full' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');
}

export interface ButtonProps
  extends ComponentPropsWithRef<'button'>,
    Omit<ButtonStyleOptions, 'className'> {}

export function Button({
  variant = 'secondary',
  size = 'md',
  fullWidth = false,
  type = 'button',
  className = '',
  ref,
  ...props
}: ButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      data-slot="button"
      data-variant={variant}
      className={buttonClasses({ variant, size, fullWidth, className })}
      {...props}
    />
  );
}
