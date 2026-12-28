import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { Keyboard, X } from 'lucide-react';
import { useModalDialog } from '../hooks/useModalDialog';
import { Button } from './ui';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUT_GROUPS = [
  {
    title: 'Global',
    items: [
      { keys: '?', desc: 'Show keyboard shortcuts' },
      { keys: 'Esc', desc: 'Close modal / exit practice' },
    ],
  },
  {
    title: 'Study Viewer',
    items: [
      { keys: '← / →', desc: 'Previous / next move' },
      { keys: '↑ / ↓', desc: 'Switch between variations' },
      { keys: 'N', desc: 'Next variation / chapter' },
      { keys: 'Home / End', desc: 'Jump to start / end of line' },
      { keys: 'F', desc: 'Flip board' },
    ],
  },
  {
    title: 'Learn, Review & Drill',
    items: [
      { keys: '← / →', desc: 'Step moves in Learn Show' },
      { keys: 'Space / Enter', desc: 'Advance / continue' },
      { keys: 'N', desc: 'Next line / variation' },
      { keys: 'H', desc: 'Show piece hint' },
      { keys: 'R', desc: 'Replay completed line (Drill / Practice)' },
      { keys: 'F', desc: 'Flip board' },
    ],
  },
  {
    title: 'Puzzles',
    items: [
      { keys: 'H', desc: 'Show piece hint' },
      { keys: 'N', desc: 'Next puzzle' },
      { keys: 'Space / Enter / →', desc: 'Next puzzle (after solving)' },
      { keys: '←', desc: 'Previous puzzle (sequential)' },
      { keys: 'F', desc: 'Flip board' },
    ],
  },
];

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useModalDialog({
    open,
    onClose,
    containerRef: dialogRef,
  });

  if (!open) return null;

  const modal = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/75 p-4 backdrop-blur-xs"
    >
      <div
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
        className="om-enter w-full max-w-lg max-h-[85dvh] overflow-y-auto rounded-panel border border-border-strong bg-surface p-5 text-fg shadow-3 space-y-4"
      >
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-accent-text" aria-hidden="true" />
            <h2 className="om-display text-base text-fg">Keyboard Shortcuts</h2>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close shortcuts">
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title} className="space-y-2">
              <h3 className="om-eyebrow text-accent-text">{group.title}</h3>
              <div className="divide-y divide-border/60 rounded-inset border border-border bg-surface-subtle/60 px-2.5">
                {group.items.map((item) => (
                  <div
                    key={item.keys + item.desc}
                    className="flex items-center justify-between gap-2 py-1.5 text-xs"
                  >
                    <span className="text-fg-secondary">{item.desc}</span>
                    <kbd className="shrink-0 rounded-chip border border-border-strong bg-surface-control px-1.5 py-0.5 text-[11px] font-mono text-fg">
                      {item.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
}
