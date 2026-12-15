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
  'inline-flex items-center justify-center gap-1.5 font-medium transition-colors select-none cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas disabled:opacity-40 disabled:cursor-not-allowed';

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-accent-fg hover:bg-accent-hover shadow-sm',
  secondary:
    'bg-surface-control text-fg hover:bg-surface-control-hover border border-border',
  ghost: 'bg-transparent text-fg-secondary hover:bg-surface-control hover:text-fg',
  warn: 'bg-amber-500/15 text-warn-text border border-amber-500/35 hover:bg-amber-500/25',
  danger: 'bg-red-500/15 text-danger-text border border-red-500/35 hover:bg-red-500/25',
  outline:
    'bg-transparent text-fg border border-border-strong hover:bg-surface-control',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'min-h-[30px] px-2.5 py-1 text-xs rounded-lg',
  sm: 'min-h-[38px] sm:min-h-[36px] px-3 py-1.5 text-xs rounded-lg',
  md: 'min-h-[42px] sm:min-h-[38px] px-4 py-2 text-sm rounded-xl',
  icon: 'h-[38px] w-[38px] sm:h-9 sm:w-9 p-0 text-sm rounded-lg',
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
      className={buttonClasses({ variant, size, fullWidth, className })}
      {...props}
    />
  );
}
