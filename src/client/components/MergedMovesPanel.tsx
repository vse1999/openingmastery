import { ArrowRightLeft, Eye, EyeOff, GitBranch, Swords } from 'lucide-react';
import type { PositionMoveOption } from '@shared/mergedTree';
import { formatNags } from '@shared/nags';
import { formatMoveAtPly } from '@shared/sections';
import { isUserTurn } from '@shared/training';
import type { CourseColor, CourseNode } from '@shared/types';
import { Button } from './ui';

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
            className={`min-h-0 px-2 py-1 ${showArrows ? 'text-accent-text bg-emerald-500/10' : 'text-fg-muted'}`}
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
            ? 'flex-1 min-h-0 overflow-y-auto pr-1 space-y-1.5'
            : 'max-h-[45vh] overflow-y-auto pr-1 space-y-1.5'
        }
      >
        {moves.length === 0 ? (
          <div className="rounded-xl border border-border bg-surface-subtle p-4 text-center space-y-2.5">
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
            const moveLabel = formatMoveAtPly(opt.san, activeNode.ply + 1, activeNode.fen);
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
                className="group rounded-xl border border-border bg-surface-subtle hover:bg-surface-control hover:border-border-strong px-3 py-2 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 rounded-full shrink-0 ${
                        isUserMoveNext ? 'bg-emerald-400' : 'bg-amber-400'
                      }`}
                    />
                    <span className="font-semibold text-sm text-fg">
                      {moveLabel}
                      {nagStr && <span className="ml-0.5 text-xs text-warn-text">{nagStr}</span>}
                    </span>
                    {opt.isTransposition && (
                      <span
                        title="Continuation found via transposition from another move order"
                        className="inline-flex items-center gap-0.5 rounded-md border border-sky-500/35 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-info-text shrink-0"
                      >
                        <ArrowRightLeft className="h-2.5 w-2.5" aria-hidden="true" />
                        <span>Transposition</span>
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-fg-muted tabular-nums shrink-0">
                    {opt.lineCount} {opt.lineCount === 1 ? 'line' : 'lines'}
                  </span>
                </div>

                {opt.commentPreview && (
                  <p className="mt-1 text-xs text-fg-muted truncate">{opt.commentPreview}</p>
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
                        className="max-w-[160px] truncate rounded-md border border-border bg-surface px-1.5 py-0.5 text-[10px] text-fg-secondary hover:border-accent/50 hover:text-accent-text transition-colors cursor-pointer"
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
