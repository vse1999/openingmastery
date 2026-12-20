import { memo, useMemo } from 'react';
import {
  parseCommentWithLines,
  type CommentLineStep,
} from '@shared/commentLines';
import { cleanCommentText } from '@shared/pgn';

export interface CommentLineSelectPayload {
  anchorNodeId: string;
  anchorKind: 'current' | 'parent';
  steps: CommentLineStep[];
  stepIndex: number;
  originNodeId: string;
}

export interface CommentTextProps {
  text: string;
  anchorNodeId: string;
  anchorFen: string;
  anchorSan?: string;
  parentNodeId?: string | null;
  parentFen?: string | null;
  activeFen?: string | null;
  onSelectLine?: (payload: CommentLineSelectPayload) => void;
  compact?: boolean;
  className?: string;
}

export const CommentText = memo(function CommentText({
  text,
  anchorNodeId,
  anchorFen,
  anchorSan,
  parentNodeId,
  parentFen,
  activeFen,
  onSelectLine,
  compact = false,
  className = '',
}: CommentTextProps) {
  const cleaned = useMemo(() => cleanCommentText(text), [text]);

  const segments = useMemo(() => {
    if (!onSelectLine || !cleaned) return null;
    return parseCommentWithLines(cleaned, {
      anchorNodeId,
      anchorFen,
      anchorSan,
      parentNodeId,
      parentFen,
    });
  }, [onSelectLine, cleaned, anchorNodeId, anchorFen, anchorSan, parentNodeId, parentFen]);

  if (!cleaned) return null;

  if (!onSelectLine || !segments) {
    return <span className={className}>{cleaned}</span>;
  }

  return (
    <span className={className}>
      {segments.map((seg, idx) => {
        if (seg.type === 'text') {
          return <span key={`t-${idx}`}>{seg.text}</span>;
        }

        const linePreview = seg.steps
          .map((s, si) => {
            const prefix = s.isWhite ? `${s.fullmove}.` : si === 0 ? `${s.fullmove}...` : '';
            return `${prefix}${s.san}`;
          })
          .join(' ');

        return (
          <span key={seg.id} className="inline">
            {seg.chips.map((chip, ci) => {
              const isActive = Boolean(activeFen && activeFen === chip.fen);
              return (
                <button
                  key={`${seg.id}:${chip.stepIndex}`}
                  type="button"
                  title={`Play line: ${linePreview}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectLine({
                      anchorNodeId: seg.anchorNodeId,
                      anchorKind: seg.anchorKind,
                      steps: seg.steps,
                      stepIndex: chip.stepIndex,
                      originNodeId: anchorNodeId,
                    });
                  }}
                  className={`inline-flex items-baseline rounded-chip px-1 py-0.5 om-mono font-medium transition-colors cursor-pointer align-baseline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
                    ci < seg.chips.length - 1 ? 'mr-0.5' : ''
                  } ${
                    compact ? 'text-[11px] leading-snug' : 'text-xs leading-snug'
                  } ${
                    isActive
                      ? 'bg-info-text text-canvas font-semibold'
                      : 'bg-info-text/12 text-info-text hover:bg-info-text/22 border border-info-text/25'
                  }`}
                >
                  {chip.label}
                </button>
              );
            })}
          </span>
        );
      })}
    </span>
  );
});
