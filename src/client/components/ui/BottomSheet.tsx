import { useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useModalDialog } from '../../hooks/useModalDialog';
import { Button } from './Button';

export interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  headerActions?: ReactNode;
  maxWidthClassName?: string;
}

export function BottomSheet({
  open,
  onClose,
  title,
  children,
  headerActions,
  maxWidthClassName = 'md:max-w-lg',
}: BottomSheetProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useModalDialog({ open, onClose, containerRef: dialogRef });

  if (!open) return null;

  const sheet = (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center md:items-center md:p-4"
      role="presentation"
    >
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 bg-canvas/75 backdrop-blur-xs transition-opacity"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-slot="bottom-sheet"
        className={[
          'om-enter relative z-10 flex w-full max-h-[85dvh] flex-col rounded-t-panel border border-border-strong bg-surface text-fg shadow-3',
          'md:rounded-panel md:max-h-[80vh]',
          'style-arena:border-l-4 style-arena:border-l-accent',
          maxWidthClassName,
        ].join(' ')}
      >
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-border-strong md:hidden" />
        <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3 style-console:py-2">
          <h2
            id={titleId}
            className="om-display text-sm font-semibold text-fg truncate style-editorial:text-lg style-console:text-xs style-console:uppercase style-console:tracking-wider"
          >
            {title}
          </h2>
          <div className="flex items-center gap-1.5 shrink-0">
            {headerActions}
            <Button
              variant="ghost"
              size="icon"
              onClick={onClose}
              aria-label={`Close ${title}`}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-3 pb-[calc(0.875rem+env(safe-area-inset-bottom))] md:pb-4">
          {children}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(sheet, document.body) : sheet;
}
