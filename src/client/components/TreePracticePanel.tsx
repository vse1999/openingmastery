import { CheckCircle2, Lightbulb, RotateCcw, Shuffle, Swords, X } from 'lucide-react';
import type { MergedCourseTree } from '@shared/mergedTree';
import { formatMoveAtPly } from '@shared/sections';
import type {
  PracticeSide,
  TreePracticeState,
  TreePracticeStrategy,
} from '@shared/treePractice';
import { SyncStatusPill } from './SyncStatusPill';
import { Button, FeedbackBanner } from './ui';

interface TreePracticePanelProps {
  tree: MergedCourseTree;
  state: TreePracticeState;
  isUserNext: boolean;
  remainingBranches: number;
  canChangeSide: boolean;
  updateFsrs: boolean;
  fsrsLoading: boolean;
  onHint: () => void;
  onNextSparring: () => void;
  onRestart: () => void;
  onExit: () => void;
  onStrategyChange: (strategy: TreePracticeStrategy) => void;
  onSideChange: (side: PracticeSide) => void;
  onToggleFsrs: (enabled: boolean) => void;
  onInspectNode: (nodeId: string) => void;
  onPracticeAlternative: (parentNodeId: string) => void;
}

export function TreePracticePanel({
  tree,
  state,
  isUserNext,
  remainingBranches,
  canChangeSide,
  updateFsrs,
  fsrsLoading,
  onHint,
  onNextSparring,
  onRestart,
  onExit,
  onStrategyChange,
  onSideChange,
  onToggleFsrs,
  onInspectNode,
  onPracticeAlternative,
}: TreePracticePanelProps) {
  const totalEstimated =
    state.strategy === 'coverage'
      ? Math.max(1, state.branchesCompleted + remainingBranches)
      : Math.max(1, state.branchesCompleted);
  const coveragePct =
    state.strategy === 'coverage'
      ? state.phase === 'done'
        ? 100
        : Math.min(99, Math.round((state.branchesCompleted / totalEstimated) * 100))
      : 100;

  const accuracyPct =
    state.reviewedMoves > 0
      ? Math.round((state.firstTryMoves / state.reviewedMoves) * 100)
      : 100;

  const sideLabel = state.side === 'white' ? 'White' : 'Black';

  const statusBadge = (() => {
    if (state.phase === 'done') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-accent-text">
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>All Covered!</span>
        </span>
      );
    }
    if (state.phase === 'branch_complete') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-accent-text">
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Line Complete</span>
        </span>
      );
    }
    if (state.phase === 'rewinding') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2.5 py-0.5 text-xs font-semibold text-info-text">
          <RotateCcw className="h-3 w-3 animate-spin" aria-hidden="true" />
          <span>Next branch...</span>
        </span>
      );
    }
    return (
      <span
        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
          isUserNext
            ? 'bg-emerald-500/15 text-accent-text'
            : 'bg-surface-control text-fg-muted'
        }`}
      >
        <Swords className="h-3 w-3" aria-hidden="true" />
        <span>{isUserNext ? `Your turn (${sideLabel})` : 'Opponent...'}</span>
      </span>
    );
  })();

  const playedPathNodes = state.pathNodeIds
    .map((id) => tree.nodeById.get(id)?.node)
    .filter((n): n is NonNullable<typeof n> => Boolean(n && n.ply > 0));

  return (
    <div className="flex flex-col gap-2.5 min-h-0 h-full">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 shrink-0">
        {statusBadge}
        <Button
          variant="ghost"
          size="xs"
          onClick={onExit}
          title="Exit practice (Esc)"
          className="min-h-0 px-2 py-1 text-fg-muted"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Exit</span>
        </Button>
      </div>

      {/* Mode & Side Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div
          role="group"
          aria-label="Practice mode"
          className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-surface-subtle p-0.5 text-[11px] font-medium"
        >
          <button
            type="button"
            onClick={() => onStrategyChange('coverage')}
            className={`rounded-lg px-2 py-1 transition-colors cursor-pointer ${
              state.strategy === 'coverage'
                ? 'bg-accent text-accent-fg font-semibold'
                : 'text-fg-muted hover:text-fg'
            }`}
          >
            Coverage
          </button>
          <button
            type="button"
            onClick={() => onStrategyChange('sparring')}
            className={`rounded-lg px-2 py-1 transition-colors cursor-pointer inline-flex items-center justify-center gap-1 ${
              state.strategy === 'sparring'
                ? 'bg-accent text-accent-fg font-semibold'
                : 'text-fg-muted hover:text-fg'
            }`}
          >
            <Shuffle className="h-3 w-3" aria-hidden="true" />
            <span>Sparring</span>
          </button>
        </div>

        {canChangeSide ? (
          <div
            role="group"
            aria-label="Side to play"
            className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-surface-subtle p-0.5 text-[11px] font-medium"
          >
            <button
              type="button"
              onClick={() => onSideChange('white')}
              className={`rounded-lg px-2 py-1 transition-colors cursor-pointer ${
                state.side === 'white'
                  ? 'bg-surface-control text-fg font-semibold'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              White
            </button>
            <button
              type="button"
              onClick={() => onSideChange('black')}
              className={`rounded-lg px-2 py-1 transition-colors cursor-pointer ${
                state.side === 'black'
                  ? 'bg-surface-control text-fg font-semibold'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              Black
            </button>
          </div>
        ) : (
          <span className="text-[11px] font-medium text-fg-muted">Playing as {sideLabel}</span>
        )}
      </div>

      {/* Progress & Accuracy */}
      <div className="space-y-1 shrink-0">
        <div className="flex items-center justify-between text-[11px] text-fg-muted tabular-nums">
          <span>
            {state.strategy === 'coverage'
              ? `Branches: ${state.branchesCompleted} / ${totalEstimated}`
              : `Lines completed: ${state.branchesCompleted}`}
          </span>
          <span>Accuracy: {accuracyPct}%</span>
        </div>
        {state.strategy === 'coverage' && (
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-control">
            <div
              className="h-full bg-accent transition-all duration-200"
              style={{ width: `${coveragePct}%` }}
            />
          </div>
        )}
      </div>

      {/* Optional FSRS toggle */}
      <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface-subtle px-2.5 py-1.5 text-xs shrink-0">
        <label className="flex items-center gap-2 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={updateFsrs}
            onChange={(e) => onToggleFsrs(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-border-strong accent-emerald-500"
          />
          <span className="text-fg-secondary">
            Update FSRS {fsrsLoading ? '(loading...)' : ''}
          </span>
        </label>
        {updateFsrs && <SyncStatusPill />}
      </div>

      {/* Feedback Banner */}
      {state.lastFeedback && (
        <FeedbackBanner kind={state.lastFeedback.kind} compact>
          {state.lastFeedback.text}
        </FeedbackBanner>
      )}

      {/* Action Controls */}
      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
        {state.phase === 'branch_complete' ? (
          <Button variant="primary" size="xs" onClick={onNextSparring} className="flex-1">
            <Shuffle className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Next Sparring Line</span>
          </Button>
        ) : state.phase !== 'done' ? (
          <Button
            variant="warn"
            size="xs"
            disabled={!isUserNext || state.phase !== 'playing'}
            onClick={onHint}
            title="Highlight piece to move (H)"
            className="flex-1"
          >
            <Lightbulb className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Hint</span>
          </Button>
        ) : null}

        <Button variant="secondary" size="xs" onClick={onRestart} title="Restart from starting node">
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Restart</span>
        </Button>
      </div>

      {/* Current line / Completion details */}
      <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-2.5">
        {state.phase === 'done' ? (
          <div className="rounded-xl border border-border bg-surface-subtle p-3 space-y-3">
            <div className="space-y-1">
              <p className="text-sm font-semibold text-fg">Practice Complete</p>
              <p className="text-xs text-fg-muted">
                Covered <strong className="text-fg">{state.branchesCompleted}</strong>{' '}
                {state.branchesCompleted === 1 ? 'branch' : 'branches'} ·{' '}
                <strong className="text-fg">{state.reviewedMoves}</strong> moves ·{' '}
                <strong className="text-fg">{accuracyPct}%</strong> first-try accuracy.
              </p>
            </div>

            {state.missedMoves.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
                  Missed Moves ({state.missedMoves.length})
                </p>
                <div className="space-y-1">
                  {state.missedMoves.map((m) => (
                    <button
                      key={m.parentNodeId}
                      type="button"
                      onClick={() => onInspectNode(m.parentNodeId)}
                      className="w-full flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs hover:border-accent/50 transition-colors cursor-pointer text-left"
                    >
                      <span className="font-semibold text-danger-text">
                        {formatMoveAtPly(m.expectedSans.join(' / '), m.ply, tree.root.fen)}
                      </span>
                      <span className="text-[11px] text-accent-text">Inspect →</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {state.skippedUserChoices.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
                  Alternative Lines Available
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {state.skippedUserChoices.map((choice) =>
                    choice.unplayedMoves.map((mv) => (
                      <button
                        key={`${choice.parentNodeId}:${mv.nodeId}`}
                        type="button"
                        onClick={() => onPracticeAlternative(choice.parentNodeId)}
                        className="rounded-lg border border-border bg-surface px-2 py-1 text-xs font-medium text-accent-text hover:bg-emerald-500/10 transition-colors cursor-pointer"
                      >
                        Practice {formatMoveAtPly(mv.san, choice.parentPly + 1, tree.root.fen)}
                      </button>
                    )),
                  )}
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-2 pt-1">
              <Button variant="primary" size="xs" onClick={onRestart}>
                Practice Again
              </Button>
              <Button variant="secondary" size="xs" onClick={onExit}>
                Back to Tree
              </Button>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-border bg-surface-subtle p-2.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-fg-muted mb-1.5">
              Current Path
            </p>
            {playedPathNodes.length === 0 ? (
              <p className="text-xs text-fg-muted">Starting position</p>
            ) : (
              <div className="flex flex-wrap items-center gap-1">
                {playedPathNodes.map((n, idx) => {
                  const isLast = idx === playedPathNodes.length - 1;
                  return (
                    <span
                      key={`${n.id}:${idx}`}
                      className={`rounded-md px-1.5 py-0.5 text-xs font-mono ${
                        isLast
                          ? 'bg-accent text-accent-fg font-semibold'
                          : 'text-fg-secondary'
                      }`}
                    >
                      {formatMoveAtPly(n.san, n.ply, tree.root.fen)}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
