import type { ReactNode } from 'react';

export interface BoardFrameProps {
  children: ReactNode;
  evalBar?: ReactNode;
  header?: ReactNode;
  caption?: ReactNode;
  className?: string;
}

export function BoardFrame({
  children,
  evalBar,
  header,
  caption,
  className = '',
}: BoardFrameProps) {
  return (
    <div className={['flex flex-col items-center w-full', className].filter(Boolean).join(' ')}>
      <div data-slot="board-frame" className="w-full max-w-full">
        {header ? (
          <div className="mb-1.5 pb-1.5 border-b border-border flex items-center justify-between gap-2 text-xs text-fg-muted">
            {header}
          </div>
        ) : null}
        <div className="flex items-stretch justify-center gap-1.5 sm:gap-2 w-full">
          {evalBar}
          <div className="flex-1 min-w-0">{children}</div>
        </div>
      </div>
      {caption ? (
        <div className="mt-1.5 text-center text-xs text-fg-muted style-editorial:italic style-console:om-mono style-console:text-[11px]">
          {caption}
        </div>
      ) : null}
    </div>
  );
}
