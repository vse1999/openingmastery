import type { ReactNode } from 'react';

export interface ToolbarProps {
  children: ReactNode;
  align?: 'between' | 'start' | 'end';
  className?: string;
}

const ALIGN_CLASSES: Record<'between' | 'start' | 'end', string> = {
  between: 'justify-between',
  start: 'justify-start',
  end: 'justify-end',
};

export function Toolbar({
  children,
  align = 'between',
  className = '',
}: ToolbarProps) {
  return (
    <div
      data-slot="toolbar"
      className={[
        'flex flex-wrap items-center gap-2',
        ALIGN_CLASSES[align],
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {children}
    </div>
  );
}
