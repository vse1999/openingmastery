import { ArrowRightLeft, Eye, EyeOff, GitBranch, Swords } from 'lucide-react';
import type { PositionMoveOption } from '@shared/mergedTree';
import { formatNags } from '@shared/nags';
import { cleanCommentText } from '@shared/pgn';
import { formatMoveAtPly } from '@shared/sections';
import { isUserTurn } from '@shared/training';
import type { CourseColor, CourseNode } from '@shared/types';
import { Badge, Button } from './ui';

interface MergedMovesPanelProps {
  moves: PositionMoveOption[];
  activeNode: CourseNode;
  courseColor: CourseColor;
  showArrows: boolean;
  onToggleArrows: () => void;
  onSelectMove: (option: PositionMoveOption) => void;
  onOpenChapter: (chapterIdx: number, originalNodeId: string) => void;
  onStartPractice: () => void;
  canPractice: boolean;
  summaryStats: {
    includedChapters: number;
    skippedExercises: number;
    totalLines: number;
  };
  fillHeight?: boolean;
}

export function MergedMovesPanel({
  moves,
  activeNode,
  courseColor,
  showArrows,
  onToggleArrows,
  onSelectMove,
  onOpenChapter,
  onStartPractice,
  canPractice,
  summaryStats,
  fillHeight = false,
}: MergedMovesPanelProps) {
  const isUserMoveNext = isUserTurn(activeNode.turn, courseColor);
  const atLeaf = moves.length === 0;

  return (
    <div className={fillHeight ? 'flex flex-col min-h-0 h-full gap-2.5' : 'space-y-2.5'}>
      <div className="flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <GitBranch className="h-3.5 w-3.5 text-accent-text shrink-0" aria-hidden="true" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
              Next Moves
            </h2>
          </div>
          <p className="text-[11px] text-fg-muted mt-0.5 truncate">
            {summaryStats.includedChapters}{' '}
            {summaryStats.includedChapters === 1 ? 'chapter' : 'chapters'} ·{' '}
            {summaryStats.totalLines} {summaryStats.totalLines === 1 ? 'line' : 'lines'}
            {summaryStats.skippedExercises > 0
              ? ` (${summaryStats.skippedExercises} exercise${summaryStats.skippedExercises === 1 ? '' : 's'} excluded)`
              : ''}
          </p>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <Button
            variant="ghost"
            size="xs"
            onClick={onToggleArrows}
            title={showArrows ? 'Hide repertoire move arrows' : 'Show repertoire move arrows'}
            aria-pressed={showArrows}
            className={`min-h-0 px-2 py-1 ${showArrows ? 'text-accent-text bg-accent/10' : 'text-fg-muted'}`}
          >
            {showArrows ? (
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Arrows</span>
          </Button>
          {canPractice && (
            <Button
              variant="warn"
              size="xs"
              onClick={onStartPractice}
              title={
                atLeaf
                  ? 'Practice all branches from the start'
                  : 'Practice all variations from this position'
              }
              className="min-h-0 px-2 py-1"
            >
              <Swords className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{atLeaf ? 'Practice start' : 'Practice here'}</span>
            </Button>
          )}
        </div>
      </div>

      <div
        className={
          fillHeight
            ? 'flex-1 min-h-0 overflow-y-auto pr-1 divide-y divide-border border-t border-border'
            : 'md:max-h-[45vh] md:overflow-y-auto pr-1 divide-y divide-border border-t border-border'
        }
      >
        {moves.length === 0 ? (
          <div className="py-6 text-center space-y-2.5">
            <p className="text-xs text-fg-muted">End of line across all chapters.</p>
            {canPractice && (
              <Button variant="warn" size="xs" onClick={onStartPractice}>
                <Swords className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Practice from start</span>
              </Button>
            )}
          </div>
        ) : (
          moves.map((opt) => {
            const moveLabel = formatMoveAtPly(opt.san, 1, activeNode.fen);
            const nagStr = formatNags(opt.nags);
            const shownChapters = opt.chapters.slice(0, 2);
            const extraCount = opt.chapters.length - shownChapters.length;

            return (
              <div
                key={`${opt.uci}:${opt.targetNodeId}`}
                role="button"
                tabIndex={0}
                onClick={() => onSelectMove(opt)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectMove(opt);
                  }
                }}
                className="group hover:bg-surface-subtle px-2 py-2.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 rounded-full shrink-0 ${
                        isUserMoveNext ? 'bg-accent' : 'bg-warn-text'
                      }`}
                    />
                    <span className="font-semibold text-sm text-fg om-mono">
                      {moveLabel}
                      {nagStr && <span className="ml-0.5 text-xs text-warn-text">{nagStr}</span>}
                    </span>
                    {opt.isTransposition && (
                      <Badge
                        tone="info"
                        size="xs"
                        title="Continuation found via transposition from another move order"
                      >
                        <ArrowRightLeft className="h-2.5 w-2.5" aria-hidden="true" />
                        <span>Transposition</span>
                      </Badge>
                    )}
                  </div>
                  <span className="text-[11px] text-fg-muted tabular-nums style-console:om-mono shrink-0">
                    {opt.lineCount} {opt.lineCount === 1 ? 'line' : 'lines'}
                  </span>
                </div>

                {opt.commentPreview && (
                  <p className="mt-1 text-xs text-fg-muted truncate">
                    {cleanCommentText(opt.commentPreview)}
                  </p>
                )}

                {shownChapters.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1">
                    {shownChapters.map((ch) => (
                      <button
                        key={`${ch.chapterIdx}:${ch.originalNodeId}`}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenChapter(ch.chapterIdx, ch.originalNodeId);
                        }}
                        title={`Open "${ch.chapterTitle}" in single-chapter view`}
                        className="max-w-[160px] truncate rounded-chip border border-border bg-surface px-1.5 py-0.5 text-[10px] text-fg-secondary hover:border-accent/50 hover:text-accent-text transition-colors cursor-pointer"
                      >
                        {ch.chapterTitle}
                      </button>
                    ))}
                    {extraCount > 0 && (
                      <span className="text-[10px] text-fg-muted">+{extraCount} more</span>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
