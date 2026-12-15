import type { ReactNode } from 'react';

export interface KeyValueItem {
  label: ReactNode;
  value: ReactNode;
  mono?: boolean;
}

export interface KeyValueProps {
  items: KeyValueItem[];
  columns?: 1 | 2;
  className?: string;
}

export function KeyValue({ items, columns = 1, className = '' }: KeyValueProps) {
  return (
    <dl
      data-slot="key-value"
      className={[
        'grid gap-x-4 gap-y-2',
        columns === 2 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {items.map((item, idx) => (
        <div
          key={idx}
          className="flex items-baseline justify-between gap-3 py-1 border-b border-border/60 last:border-b-0"
        >
          <dt className="text-xs text-fg-muted shrink-0">{item.label}</dt>
          <dd
            className={[
              'text-xs font-medium text-fg text-right tabular-nums min-w-0 truncate',
              item.mono ? 'om-mono' : 'style-console:om-mono',
            ].join(' ')}
          >
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
