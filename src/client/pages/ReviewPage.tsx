import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Brain, CheckCircle2, Lightbulb, Loader2, Repeat, RotateCcw } from 'lucide-react';
import { groupChaptersIntoSections } from '@shared/sections';
import { isUserTurn } from '@shared/training';
import type { CardRecord, CourseIndex, CourseSummary } from '@shared/types';
import { api, runPool } from '../api/client';
import { trainingOutbox } from '../api/outbox';
import {
  trainingWorkerClient,
  type QueuedReviewItem,
} from '../workers/trainingWorkerClient';
import { ChessBoard } from '../components/ChessBoard';
import { MoveNoteCard } from '../components/MoveNoteCard';
import { SyncStatusPill } from '../components/SyncStatusPill';
import { TrainerLayout } from '../components/TrainerLayout';
import {
  Button,
  buttonClasses,
  Card,
  FeedbackBanner,
  Select,
  TrainerSkeleton,
} from '../components/ui';
import { useSettings } from '../hooks/useSettings';
import { useTrainingSession, type CommitLinePayload } from '../hooks/useTrainingSession';

const EMPTY_REPERTOIRE_MAP = new Map<string, Set<string>>();

function formatTurnColor(
  effectiveColor: 'white' | 'black' | 'both',
  nodeTurn: 'w' | 'b',
): string {
  if (effectiveColor === 'black') return 'Black';
  if (effectiveColor === 'white') return 'White';
  return nodeTurn === 'b' ? 'Black' : 'White';
}

export function ReviewPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { settings } = useSettings();

  const paramCourseId = searchParams.get('courseId') ?? '';
  const paramChapterIdx = searchParams.get('chapterIdx');
  const paramNodeId = searchParams.get('nodeId');
  const isDrillMode = searchParams.get('drill') === '1';

  const [courses, setCourses] = useState<CourseSummary[]>([]);
  const [selectedCourseId, setSelectedCourseId] = useState<string>(paramCourseId || 'all');
  const [selectedChapterIdx, setSelectedChapterIdx] = useState<string>('all');
  const [selectedCourseIndex, setSelectedCourseIndex] = useState<CourseIndex | null>(null);
  const [queue, setQueue] = useState<QueuedReviewItem[]>([]);
  const [queueVersion, setQueueVersion] = useState(0);
  const [cardsMap, setCardsMap] = useState<Map<string, CardRecord>>(new Map());
  const [repertoireByCourse, setRepertoireByCourse] = useState<
    Map<string, Map<string, Set<string>>>
  >(new Map());
  const [loading, setLoading] = useState(true);
  const [backgroundLoading, setBackgroundLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);

  useEffect(() => {
    setSelectedCourseId(paramCourseId || 'all');
    setSelectedChapterIdx('all');
  }, [paramCourseId]);

  const loadReviewQueue = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setBackgroundLoading(false);
    setError(null);
    setQueue([]);
    setRepertoireByCourse(new Map());

    try {
      const [courseRes, cardRes] = await Promise.all([
        api.getCourses(),
        api.getReviewCards(selectedCourseId === 'all' ? undefined : selectedCourseId),
      ]);
      if (loadSeqRef.current !== seq) return;
      setCourses(courseRes.courses);

      const nowMs = Date.now();
      const cMap = new Map(cardRes.cards.map((c) => [c.id, c]));
      setCardsMap(cMap);

      let targetCourses =
        selectedCourseId === 'all'
          ? courseRes.courses
          : courseRes.courses.filter((c) => c.id === selectedCourseId);

      if (!isDrillMode) {
        const minDueByCourse = new Map<string, number>();
        for (const card of cardRes.cards) {
          if (card.due <= nowMs) {
            const prevMin = minDueByCourse.get(card.courseId);
            if (prevMin === undefined || card.due < prevMin) {
              minDueByCourse.set(card.courseId, card.due);
            }
          }
        }
        targetCourses = targetCourses
          .filter((c) => minDueByCourse.has(c.id))
          .sort((a, b) => (minDueByCourse.get(a.id) ?? 0) - (minDueByCourse.get(b.id) ?? 0));
      }

      if (targetCourses.length === 0) {
        setQueue([]);
        setQueueVersion((v) => v + 1);
        setLoading(false);
        return;
      }

      const isMultiCourse = selectedCourseId === 'all' && !isDrillMode && targetCourses.length > 1;
      let hasShownFirst = false;
      let completedCount = 0;

      await runPool(targetCourses, 2, async (course) => {
        const idx = await api.getCourseIndex(course.id);
        if (loadSeqRef.current !== seq) return;
        if (selectedCourseId !== 'all') {
          setSelectedCourseIndex(idx);
        }
        const [rawChapters, editsRes] = await Promise.all([
          api.loadAllCourseChapters(idx),
          api.getNodeEdits(course.id),
        ]);
        if (loadSeqRef.current !== seq) return;

        const drill =
          isDrillMode && paramCourseId === course.id && paramChapterIdx !== null
            ? { chapterIdx: Number(paramChapterIdx), nodeId: paramNodeId }
            : undefined;

        const prepared = await trainingWorkerClient.prepareReviewCourse({
          courseId: course.id,
          courseIndex: idx,
          chapters: rawChapters,
          nodeEdits: editsRes.nodeEdits,
          cards: cardRes.cards.filter((c) => c.courseId === course.id),
          dailyReviewLimit: settings.dailyReviewLimit,
          nowMs,
          reviewStartMode: settings.reviewStartMode,
          drill,
        });
        if (loadSeqRef.current !== seq) return;

        completedCount++;
        setRepertoireByCourse((prev) => {
          const next = new Map(prev);
          next.set(course.id, prepared.repertoireMap);
          return next;
        });

        if (prepared.items.length > 0) {
          if (!hasShownFirst) {
            hasShownFirst = true;
            const initialItems = prepared.items.slice(0, settings.dailyReviewLimit);
            setQueue(initialItems);
            setQueueVersion((v) => v + 1);
            setLoading(false);
            if (isMultiCourse && completedCount < targetCourses.length) {
              setBackgroundLoading(true);
            }
          } else {
            // Append remaining courses' due lines without changing queueVersion so the
            // user's active line and step are never reset.
            setQueue((prev) => {
              if (prev.length >= settings.dailyReviewLimit) return prev;
              const remaining = settings.dailyReviewLimit - prev.length;
              return [...prev, ...prepared.items.slice(0, remaining)];
            });
          }
        }
      });
      if (loadSeqRef.current !== seq) return;

      if (!hasShownFirst) {
        setQueue([]);
        setQueueVersion((v) => v + 1);
      }
      setBackgroundLoading(false);
      setLoading(false);
    } catch (err) {
      if (loadSeqRef.current !== seq) return;
      setError(err instanceof Error ? err.message : 'Failed to load review queue');
      setBackgroundLoading(false);
      setLoading(false);
    }
  }, [
    selectedCourseId,
    isDrillMode,
    paramCourseId,
    paramChapterIdx,
    paramNodeId,
    settings.dailyReviewLimit,
    settings.reviewStartMode,
  ]);

  useEffect(() => {
    void loadReviewQueue();
  }, [loadReviewQueue]);

  const getRepertoireMap = useCallback(
    (courseId: string) => repertoireByCourse.get(courseId) ?? EMPTY_REPERTOIRE_MAP,
    [repertoireByCourse],
  );

  const handleCommitLine = useCallback(
    ({ item, updatedCards }: CommitLinePayload<QueuedReviewItem>) => {
      if (isDrillMode || updatedCards.length === 0) return;
      setCardsMap((prev) => {
        const next = new Map(prev);
        for (const u of updatedCards) next.set(u.id, u);
        return next;
      });
      void trainingOutbox.enqueueCompleteReview({
        courseId: item.courseId,
        cards: updatedCards,
      });
    },
    [isDrillMode],
  );

  const filteredQueue = useMemo(() => {
    if (isDrillMode || selectedCourseId === 'all' || selectedChapterIdx === 'all') {
      return queue;
    }
    const chNum = Number(selectedChapterIdx);
    return queue.filter((item) => item.line.chapterIdx === chNum);
  }, [queue, isDrillMode, selectedCourseId, selectedChapterIdx]);

  const session = useTrainingSession({
    mode: isDrillMode ? 'drill' : 'review',
    queue: filteredQueue,
    sessionKey: `${queueVersion}:${selectedChapterIdx}`,
    cardsMap,
    getRepertoireMap,
    sessionStorageKey: !isDrillMode ? `om_session_review_${selectedCourseId}` : undefined,
    onCommitLine: handleCommitLine,
    optimisticCommit: true,
    paused: loading || Boolean(error),
  });

  const handleCourseChange = (nextId: string) => {
    setSelectedCourseId(nextId);
    setSelectedChapterIdx('all');
    if (nextId === 'all') setSelectedCourseIndex(null);
    if (isDrillMode) {
      setSearchParams(nextId === 'all' ? {} : { courseId: nextId });
    }
  };

  const chapterGroups = useMemo(() => {
    if (!selectedCourseIndex || selectedCourseId === 'all') return [];
    return groupChaptersIntoSections(selectedCourseIndex.chapters);
  }, [selectedCourseIndex, selectedCourseId]);

  const courseFilter = (
    <div className="flex flex-wrap items-end gap-2.5">
      <Select
        label="Course"
        aria-label="Filter course for review"
        value={selectedCourseId}
        onChange={(e) => handleCourseChange(e.target.value)}
        wrapperClassName="max-w-xs"
      >
        <option value="all">All courses</option>
        {courses.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </Select>

      {!isDrillMode && selectedCourseId !== 'all' && chapterGroups.length > 0 && (
        <Select
          label="Chapter"
          aria-label="Filter chapter for review"
          value={selectedChapterIdx}
          onChange={(e) => setSelectedChapterIdx(e.target.value)}
          wrapperClassName="max-w-xs"
        >
          <option value="all">All chapters ({queue.length} due)</option>
          {chapterGroups.map((grp) =>
            grp.isCollapsible ? (
              <optgroup key={grp.id} label={grp.title}>
                {grp.chapters.map((ch) => (
                  <option key={ch.idx} value={String(ch.idx)}>
                    {ch.title}
                  </option>
                ))}
              </optgroup>
            ) : (
              <option key={grp.chapters[0]!.idx} value={String(grp.chapters[0]!.idx)}>
                {grp.chapters[0]!.title}
              </option>
            ),
          )}
        </Select>
      )}
    </div>
  );

  if (loading) {
    return <TrainerSkeleton label="Building review queue..." />;
  }

  if (error) {
    return (
      <Card padding="lg" className="mx-auto max-w-lg text-center space-y-4">
        <FeedbackBanner kind="error">{error}</FeedbackBanner>
        <div className="flex justify-center gap-2.5">
          <Button variant="primary" onClick={() => void loadReviewQueue()}>
            Retry
          </Button>
          <Link to="/" className={buttonClasses({ variant: 'secondary' })}>
            Back to Library
          </Link>
        </div>
      </Card>
    );
  }

  if (filteredQueue.length === 0) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <Card padding="md" className="flex flex-wrap items-end justify-between gap-3">
          <div className="space-y-1">
            <h1 className="text-base font-bold text-fg">
              {isDrillMode ? 'Drill Line' : 'Review'}
            </h1>
            <p className="text-xs text-fg-muted">
              {isDrillMode
                ? 'Practice drill — FSRS schedules are not modified'
                : 'FSRS daily queue ordered by most overdue cards'}
            </p>
          </div>
          {courseFilter}
        </Card>

        {isDrillMode ? (
          <Card padding="lg" className="text-center space-y-3">
            <Brain className="mx-auto h-10 w-10 text-warn-text" />
            <h2 className="text-lg font-bold text-fg">No playable moves to drill</h2>
            <p className="text-sm text-fg-muted">
              This chapter has no moves to practice yet.
            </p>
            <div className="flex justify-center gap-2 pt-2">
              <Link
                to={`/viewer/${paramCourseId}?chapterIdx=${paramChapterIdx ?? 0}`}
                className={buttonClasses({ variant: 'primary' })}
              >
                Back to Viewer
              </Link>
            </div>
          </Card>
        ) : (
          <Card padding="lg" className="text-center space-y-3">
            <Brain className="mx-auto h-10 w-10 text-accent-text" />
            <h2 className="text-lg font-bold text-fg">No reviews due 🎉</h2>
            <p className="text-sm text-fg-muted">
              You&apos;re caught up on all scheduled reviews. Learn new lines or solve puzzles!
            </p>
            <div className="flex flex-wrap justify-center gap-2 pt-2">
              <Link to="/learn" className={buttonClasses({ variant: 'primary' })}>
                Learn New Lines
              </Link>
              <Link to="/puzzles" className={buttonClasses({ variant: 'secondary' })}>
                Solve Puzzles
              </Link>
            </div>
          </Card>
        )}
      </div>
    );
  }

  if (session.phase === 'done' || !session.currentItem || !session.currentLine || !session.currentNode) {
    const accuracyPct =
      session.sessionReviewed > 0
        ? Math.round((session.sessionCorrectFirstTry / session.sessionReviewed) * 100)
        : 100;

    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <Card padding="md" className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex items-center gap-2">
            <Link to="/" className={buttonClasses({ variant: 'secondary', size: 'xs' })}>
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Library</span>
            </Link>
            <h1 className="text-base font-bold text-fg">
              {isDrillMode ? 'Drill Complete' : 'Review Complete'}
            </h1>
          </div>
          {courseFilter}
        </Card>

        <Card padding="lg" className="space-y-4">
          <div className="text-center space-y-2">
            <CheckCircle2 className="mx-auto h-10 w-10 text-accent-text" />
            <h2 className="text-xl font-bold text-fg">Review Session Summary</h2>
            <p className="text-sm text-fg-secondary">
              Reviewed <strong className="text-fg">{session.sessionReviewed}</strong> moves ·
              Accuracy: <strong className="text-fg">{accuracyPct}%</strong>
            </p>
          </div>

          {session.missedMoves.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">
                Moves Missed ({session.missedMoves.length})
              </h3>
              <div className="space-y-1.5 max-h-60 overflow-y-auto">
                {session.missedMoves.map((m, i) => (
                  <div
                    key={`${m.nodeId}-${i}`}
                    className="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface-subtle px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-semibold text-danger-text">{m.expectedSan}</span>
                      {m.comment && <span className="ml-2 text-fg-muted">{m.comment}</span>}
                    </div>
                    <Link
                      to={`/viewer/${m.courseId}?chapterIdx=${m.chapterIdx}&nodeId=${encodeURIComponent(m.nodeId)}`}
                      className="shrink-0 text-accent-text hover:underline"
                    >
                      Open in Viewer
                    </Link>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap justify-center gap-2 pt-2">
            <Button variant="secondary" onClick={() => void loadReviewQueue()}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              <span>Check Again</span>
            </Button>
            <Link to="/" className={buttonClasses({ variant: 'primary' })}>
              Back to Library
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  const { currentItem, currentLine, currentNode } = session;
  const turnColor = formatTurnColor(currentItem.effectiveColor, currentNode.turn);
  const currentCourseName =
    selectedCourseId === 'all'
      ? courses.find((c) => c.id === currentItem.courseId)?.name
      : undefined;

  const statusBadge = (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
        session.isUserNext
          ? 'bg-accent/15 text-accent-text'
          : 'bg-surface-control text-fg-muted'
      }`}
    >
      {session.isUserNext ? `Your turn (${turnColor})` : 'Opponent...'}
    </span>
  );

  const headerFilters = (
    <div className="hidden md:flex items-center gap-1.5 min-w-0">
      <select
        aria-label="Filter course for review"
        value={selectedCourseId}
        onChange={(e) => handleCourseChange(e.target.value)}
        className="max-w-[180px] rounded-lg border border-border-strong bg-surface-control px-2.5 py-1 text-xs font-medium text-fg focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
      >
        <option value="all">All courses</option>
        {courses.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>

      {!isDrillMode && selectedCourseId !== 'all' && chapterGroups.length > 0 && (
        <select
          aria-label="Filter chapter for review"
          value={selectedChapterIdx}
          onChange={(e) => setSelectedChapterIdx(e.target.value)}
          className="max-w-[200px] rounded-lg border border-border-strong bg-surface-control px-2.5 py-1 text-xs font-medium text-fg focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
        >
          <option value="all">All chapters ({queue.length} due)</option>
          {chapterGroups.map((grp) =>
            grp.isCollapsible ? (
              <optgroup key={grp.id} label={grp.title}>
                {grp.chapters.map((ch) => (
                  <option key={ch.idx} value={String(ch.idx)}>
                    {ch.title}
                  </option>
                ))}
              </optgroup>
            ) : (
              <option key={grp.chapters[0]!.idx} value={String(grp.chapters[0]!.idx)}>
                {grp.chapters[0]!.title}
              </option>
            ),
          )}
        </select>
      )}
    </div>
  );

  const hasFeedbackContent = Boolean(session.feedback) || currentNode.ply > 0;

  const feedbackStrip = hasFeedbackContent ? (
    <div className="space-y-2">
      {session.feedback && (
        <FeedbackBanner kind={session.feedback.kind} compact>
          {session.feedback.text}
        </FeedbackBanner>
      )}
      {currentNode.ply > 0 && (
        <MoveNoteCard
          node={currentNode}
          startFen={currentLine.startFen}
          variant="recall"
          bodyMaxHeightClassName="max-h-[136px] sm:max-h-[170px] md:max-h-[24svh]"
        />
      )}
    </div>
  ) : undefined;

  const actionBar = (
    <div className="flex items-center justify-center gap-2">
      <Button
        variant="warn"
        size="sm"
        disabled={!session.isUserNext || session.saving}
        onClick={session.handleHint}
        title={
          isDrillMode
            ? 'Highlight the piece to move (H)'
            : 'Highlight the piece to move — rates this move as Hard (H)'
        }
        className="flex-1 sm:flex-initial"
      >
        <Lightbulb className="h-4 w-4" aria-hidden="true" />
        <span>{isDrillMode ? 'Hint' : 'Hint (Hard)'}</span>
      </Button>

      <Button
        variant="secondary"
        size="sm"
        onClick={session.toggleBoardFlip}
        aria-label="Flip board"
        title="Flip board (F)"
      >
        <Repeat className="h-4 w-4" aria-hidden="true" />
        <span>Flip</span>
      </Button>
    </div>
  );

  const playedNodes = currentLine.nodes.slice(0, session.stepIdx);
  const remainingCount = Math.max(0, currentLine.nodes.length - session.stepIdx);

  const sidePanel = (
    <Card padding="md" className="flex-1 min-h-0 flex flex-col justify-between gap-3">
      <div className="space-y-3 overflow-y-auto min-h-0">
        <div className="hidden md:flex flex-wrap items-center justify-between gap-2 text-xs text-fg-muted">
          {statusBadge}
          <span>
            Line {session.queueIdx + 1} / {filteredQueue.length} · Move {session.stepIdx} /{' '}
            {currentLine.nodes.length}
          </span>
        </div>

        <div className="hidden md:block">
          {currentCourseName && (
            <p className="text-[11px] font-medium text-accent-text mb-0.5">{currentCourseName}</p>
          )}
          <h2 className="text-sm font-semibold text-fg">{currentLine.chapterTitle}</h2>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {playedNodes.length === 0 ? (
            <span className="text-xs text-fg-muted">Starting position</span>
          ) : (
            playedNodes.map((n, idx) => {
              const parentNode = idx === 0 ? currentLine.rootNode : currentLine.nodes[idx - 1]!;
              const mine = isUserTurn(parentNode.turn, currentItem.effectiveColor);
              const moveNum = Math.floor(idx / 2) + 1;
              const prefix = idx % 2 === 0 ? `${moveNum}.` : '';
              return (
                <span
                  key={n.id}
                  className={`rounded-md px-1.5 py-0.5 text-xs font-mono ${
                    idx + 1 === session.stepIdx
                      ? 'bg-surface-control font-semibold text-fg'
                      : mine
                        ? 'text-accent-text'
                        : 'text-fg-muted'
                  }`}
                >
                  {prefix}
                  {n.san}
                </span>
              );
            })
          )}
          {remainingCount > 0 && (
            <span className="px-1.5 text-xs text-fg-muted">••• {remainingCount} left</span>
          )}
        </div>
      </div>

      <div className="pt-2.5 border-t border-border flex justify-between items-center text-xs shrink-0">
        <Link
          to={`/viewer/${currentItem.courseId}?chapterIdx=${currentLine.chapterIdx}&nodeId=${encodeURIComponent(currentNode.id)}`}
          className="text-fg-muted hover:text-accent-text transition-colors"
        >
          Open in Viewer →
        </Link>
        <div className="flex items-center gap-2">
          {backgroundLoading && (
            <span className="inline-flex items-center gap-1 text-fg-muted">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              <span>Loading more courses…</span>
            </span>
          )}
          {session.saving && <span className="text-accent-text font-medium">Saving...</span>}
        </div>
      </div>
    </Card>
  );

  return (
    <TrainerLayout
      title={isDrillMode ? 'Drill Line' : 'Review'}
      subtitle={currentLine.chapterTitle}
      progressText={`Line ${session.queueIdx + 1}/${filteredQueue.length} · ${session.stepIdx}/${currentLine.nodes.length}`}
      headerContext={headerFilters}
      statusBadge={statusBadge}
      syncStatus={<SyncStatusPill />}
      filterTriggerLabel="Filter"
      filterContent={courseFilter}
      topBanner={
        session.commitError ? (
          <FeedbackBanner
            kind="error"
            compact
            action={
              <Button variant="danger" size="xs" onClick={session.retryCommit}>
                Retry
              </Button>
            }
          >
            {session.commitError}
          </FeedbackBanner>
        ) : undefined
      }
      board={
        <ChessBoard
          fen={currentNode.fen}
          orientation={session.orientation}
          interactive={session.isUserNext && !session.saving}
          lastMove={session.lastMove}
          arrows={session.arrows}
          hintSquare={session.hintSquare}
          wrongFlashKey={session.wrongFlashKey}
          snapbackKey={session.snapbackKey}
          maxSizeClassName="max-w-[min(100%,50svh,460px)] sm:max-w-[min(100%,54svh,480px)] md:max-w-[min(100%,calc(100svh-10.5rem),560px)]"
          onMove={session.handleMove}
        />
      }
      feedbackStrip={feedbackStrip}
      actionBar={actionBar}
      sidePanel={sidePanel}
    />
  );
}
