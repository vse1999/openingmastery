import { useId, type ComponentPropsWithRef } from 'react';
import { ChevronDown } from 'lucide-react';

export interface SelectProps extends ComponentPropsWithRef<'select'> {
  label?: string;
  wrapperClassName?: string;
}

export function Select({
  label,
  id,
  wrapperClassName = '',
  className = '',
  ref,
  children,
  ...props
}: SelectProps) {
  const generatedId = useId();
  const selectId = id ?? generatedId;

  return (
    <div className={['flex flex-col gap-1.5', wrapperClassName].filter(Boolean).join(' ')}>
      {label ? (
        <label htmlFor={selectId} className="text-xs font-medium text-fg-muted">
          {label}
        </label>
      ) : null}
      <div className="relative">
        <select
          ref={ref}
          id={selectId}
          data-slot="select"
          className={[
            'w-full h-[38px] [@media(pointer:coarse)]:h-11 sm:h-[var(--om-control-h-sm)] truncate whitespace-nowrap overflow-hidden text-ellipsis appearance-none rounded-control border border-border-strong bg-surface-control pl-3 pr-9 py-1.5 text-sm style-console:text-xs text-fg transition-colors',
            'style-editorial:bg-transparent style-editorial:border-border-strong',
            'hover:border-fg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas',
            'disabled:opacity-40 disabled:cursor-not-allowed',
            className,
          ]
            .filter(Boolean)
            .join(' ')}
          {...props}
        >
          {children}
        </select>
        <ChevronDown
          aria-hidden="true"
          className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-muted"
        />
      </div>
    </div>
  );
}
