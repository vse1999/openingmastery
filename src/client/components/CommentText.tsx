import { Fragment, memo, useMemo } from 'react';
import {
  parseCommentWithLines,
  type CommentAncestorRef,
  type CommentLineStep,
} from '@shared/commentLines';
import { cleanCommentText } from '@shared/pgn';

export interface CommentLineSelectPayload {
  anchorNodeId: string;
  anchorKind: 'current' | 'parent' | 'ancestor' | 'fen';
  anchorFen?: string;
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
  ancestors?: ReadonlyArray<CommentAncestorRef>;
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
  ancestors,
  activeFen,
  onSelectLine,
  compact = false,
  className = '',
}: CommentTextProps) {
  const cleanedPlain = useMemo(() => (onSelectLine ? '' : cleanCommentText(text)), [onSelectLine, text]);

  const segments = useMemo(() => {
    if (!onSelectLine || !text) return null;
    return parseCommentWithLines(text, {
      anchorNodeId,
      anchorFen,
      anchorSan,
      parentNodeId,
      parentFen,
      ancestors,
    });
  }, [onSelectLine, text, anchorNodeId, anchorFen, anchorSan, parentNodeId, parentFen, ancestors]);

  if (!text) return null;

  if (!onSelectLine || !segments) {
    if (!cleanedPlain) return null;
    return <span className={className}>{cleanedPlain}</span>;
  }

  if (segments.length === 0) return null;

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
                <Fragment key={`${seg.id}:${chip.stepIndex}`}>
                  {ci > 0 ? ' ' : null}
                  <button
                    type="button"
                    title={`Play line: ${linePreview}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectLine({
                        anchorNodeId: seg.anchorNodeId,
                        anchorKind: seg.anchorKind,
                        anchorFen: seg.anchorFen,
                        steps: seg.steps,
                        stepIndex: chip.stepIndex,
                        originNodeId: anchorNodeId,
                      });
                    }}
                    className={`inline-flex items-baseline rounded-chip px-1 py-0.5 om-mono font-medium transition-colors cursor-pointer align-baseline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
                      compact ? 'text-[11px] leading-snug' : 'text-xs leading-snug'
                    } ${
                      isActive
                        ? 'bg-info-text text-canvas font-semibold'
                        : 'bg-info-text/12 text-info-text hover:bg-info-text/22 border border-info-text/25'
                    }`}
                  >
                    {chip.label}
                  </button>
                </Fragment>
              );
            })}
          </span>
        );
      })}
    </span>
  );
});
