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
        <label
          htmlFor={selectId}
          className="text-xs font-medium text-fg-muted"
        >
          {label}
        </label>
      ) : null}
      <div className="relative">
        <select
          ref={ref}
          id={selectId}
          className={[
            'w-full min-h-[38px] appearance-none rounded-xl border border-border-strong bg-surface-control pl-3 pr-9 py-1.5 text-sm text-fg transition-colors',
            'hover:border-fg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas',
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
