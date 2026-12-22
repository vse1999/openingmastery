import type { ComponentPropsWithoutRef, KeyboardEvent, ReactNode } from 'react';

export interface SegmentedControlProps extends ComponentPropsWithoutRef<'div'> {
  children: ReactNode;
  fullWidth?: boolean;
}

/**
 * Visual wrapper for 2–4 option toggles.
 * When `role="tablist"`, also handles WAI-ARIA Left/Right/Home/End roving keyboard focus.
 */
export function SegmentedControl({
  children,
  fullWidth = false,
  className = '',
  onKeyDown,
  role,
  ...props
}: SegmentedControlProps) {
  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented || role !== 'tablist') return;
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') {
      return;
    }
    const tabs = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([disabled])'),
    );
    if (tabs.length === 0) return;
    const currentIdx = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (currentIdx === -1) return;

    let nextIdx = currentIdx;
    if (e.key === 'ArrowRight') nextIdx = (currentIdx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') nextIdx = (currentIdx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = tabs.length - 1;

    e.preventDefault();
    const target = tabs[nextIdx];
    if (target) {
      target.focus();
      target.click();
    }
  };

  return (
    <div
      data-slot="segmented-control"
      role={role}
      onKeyDown={handleKeyDown}
      className={[
        'inline-flex items-center gap-0.5 p-0.5 max-w-full overflow-x-auto border border-border bg-surface-subtle rounded-control',
        'style-editorial:bg-transparent style-editorial:border-0 style-editorial:border-b style-editorial:border-border style-editorial:p-0 style-editorial:gap-4 style-editorial:rounded-none',
        'style-console:rounded-chip style-console:bg-canvas',
        'style-arena:rounded-none style-arena:border-border-strong style-arena:bg-surface-subtle',
        fullWidth ? 'w-full' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...props}
    >
      {children}
    </div>
  );
}

export function segmentedItemClasses(active: boolean, extra = ''): string {
  return [
    'inline-flex items-center justify-center gap-1.5 px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer select-none',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
    'rounded-chip style-editorial:rounded-none style-editorial:px-1 style-editorial:py-1.5 style-arena:rounded-none style-arena:uppercase style-arena:tracking-wider style-arena:font-display style-arena:font-bold',
    active
      ? 'bg-accent text-accent-fg shadow-1 style-editorial:bg-transparent style-editorial:text-fg style-editorial:shadow-none style-editorial:border-b-2 style-editorial:border-accent style-console:bg-accent/20 style-console:text-accent-text style-console:shadow-none'
      : 'text-fg-muted hover:text-fg hover:bg-surface-control/70 style-editorial:hover:bg-transparent',
    extra,
  ]
    .filter(Boolean)
    .join(' ');
}
