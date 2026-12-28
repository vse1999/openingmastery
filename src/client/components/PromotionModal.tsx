import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { useModalDialog } from '../hooks/useModalDialog';

interface PromotionModalProps {
  color: 'white' | 'black';
  onSelect: (role: 'q' | 'r' | 'b' | 'n') => void;
  onCancel: () => void;
}

const PROMO_PIECES: Array<{ role: 'q' | 'r' | 'b' | 'n'; label: string; wGlyph: string; bGlyph: string }> = [
  { role: 'q', label: 'Queen', wGlyph: '♕', bGlyph: '♛' },
  { role: 'r', label: 'Rook', wGlyph: '♖', bGlyph: '♜' },
  { role: 'b', label: 'Bishop', wGlyph: '♗', bGlyph: '♝' },
  { role: 'n', label: 'Knight', wGlyph: '♘', bGlyph: '♞' },
];

export function PromotionModal({ color, onSelect, onCancel }: PromotionModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalDialog({ open: true, onClose: onCancel, containerRef: dialogRef });

  const modal = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Promote pawn"
      className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/75 backdrop-blur-xs p-4"
      onClick={(e) => {
        e.stopPropagation();
        onCancel();
      }}
    >
      <div
        ref={dialogRef}
        className="om-enter rounded-panel border border-border-strong bg-surface p-4 shadow-3 style-arena:border-l-4 style-arena:border-l-accent"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="mb-3 text-center om-eyebrow">Promote pawn to</p>
        <div className="grid grid-cols-4 gap-2">
          {PROMO_PIECES.map((p) => (
            <button
              key={p.role}
              type="button"
              onClick={() => onSelect(p.role)}
              aria-label={`Promote to ${p.label}`}
              className="flex h-16 w-16 flex-col items-center justify-center rounded-control border border-border-strong bg-surface-control text-3xl text-fg transition cursor-pointer hover:border-accent hover:bg-surface-control-hover active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-surface"
            >
              <span aria-hidden="true">{color === 'white' ? p.wGlyph : p.bGlyph}</span>
              <span className="text-[11px] font-medium text-fg-muted">{p.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
}
