import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  GraduationCap,
  Lightbulb,
  Repeat,
  RotateCcw,
} from 'lucide-react';
import { resolveChapterColor } from '@shared/colorDetect';
import { formatNags } from '@shared/nags';
import type { EnumeratedLine } from '@shared/training';
import type { CardRecord, CourseIndex, CourseSummary } from '@shared/types';
import { api } from '../api/client';
import { trainingOutbox } from '../api/outbox';
import { trainingWorkerClient } from '../workers/trainingWorkerClient';
import { ChessBoard } from '../components/ChessBoard';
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
import {
  useTrainingSession,
  type CommitLinePayload,
  type TrainingQueueItem,
} from '../hooks/useTrainingSession';

function formatTurnColor(
  effectiveColor: 'white' | 'black' | 'both',
  nodeTurn: 'w' | 'b',
): string {
  if (effectiveColor === 'black') return 'Black';
  if (effectiveColor === 'white') return 'White';
  return nodeTurn === 'b' ? 'Black' : 'White';
}

export function LearnPage() {
  const [searchParams] = useSearchParams();
  const { settings } = useSettings();

  const paramCourseId = searchParams.get('courseId') ?? '';
  const paramChapterIdx = searchParams.get('chapterIdx') ?? 'all';
  const paramNodeId = searchParams.get('nodeId');

  const [courses, setCourses] = useState<CourseSummary[]>([]);
  const [coursesLoaded, setCoursesLoaded] = useState(false);
  const [selectedCourseId, setSelectedCourseId] = useState<string>(paramCourseId);
  const [selectedChapterIdx, setSelectedChapterIdx] = useState<string>(paramChapterIdx);
  const [selectedLineId, setSelectedLineId] = useState<string>('auto');
  const [practiceLearned, setPracticeLearned] = useState(false);
  const [courseBundleVersion, setCourseBundleVersion] = useState(0);
  const [builtBundleVersion, setBuiltBundleVersion] = useState(0);
  const [courseIndex, setCourseIndex] = useState<CourseIndex | null>(null);
  const [chapterLinesMap, setChapterLinesMap] = useState<Map<number, EnumeratedLine[]>>(new Map());
  const [repertoireMap, setRepertoireMap] = useState<Map<string, Set<string>>>(new Map());
  const [learnedLineIds, setLearnedLineIds] = useState<Set<string>>(new Set());
  const [cardsMap, setCardsMap] = useState<Map<string, CardRecord>>(new Map());
  const [queue, setQueue] = useState<TrainingQueueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);

  // Sync URL params when navigating from Viewer or other links
  useEffect(() => {
    if (paramCourseId) {
      setSelectedCourseId(paramCourseId);
      setSelectedLineId('auto');
      setPracticeLearned(false);
    }
    setSelectedChapterIdx(paramChapterIdx);
  }, [paramCourseId, paramChapterIdx]);

  useEffect(() => {
    let cancelled = false;
    api
      .getCourses()
      .then((res) => {
        if (cancelled) return;
        setCourses(res.courses);
        setCoursesLoaded(true);
        if (res.courses.length === 0) {
          setLoading(false);
        } else {
          setSelectedCourseId((prev) => prev || res.courses[0]!.id);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load courses');
        setCoursesLoaded(true);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadCourseData = useCallback(async () => {
    if (!selectedCourseId) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    setQueue([]);
    try {
      const [idx, learnState, editsRes] = await Promise.all([
        api.getCourseIndex(selectedCourseId),
        api.getLearnState(selectedCourseId),
        api.getNodeEdits(selectedCourseId),
      ]);
      if (loadSeqRef.current !== seq) return;
      const rawChapters = await api.loadAllCourseChapters(idx);
      if (loadSeqRef.current !== seq) return;

      const prepared = await trainingWorkerClient.prepareLearnCourse({
        chapters: rawChapters,
        nodeEdits: editsRes.nodeEdits,
      });
      if (loadSeqRef.current !== seq) return;

      const learned = new Set(learnState.learnedLineIds);
      setCourseIndex(idx);
      setLearnedLineIds(learned);
      setCardsMap(new Map(learnState.cards.map((c) => [c.id, c])));
      setChapterLinesMap(prepared.chapterLines);
      setRepertoireMap(prepared.repertoireMap);
      setCourseBundleVersion((v) => v + 1);
    } catch (err) {
      if (loadSeqRef.current !== seq) return;
      setError(err instanceof Error ? err.message : 'Failed to load course');
      setLoading(false);
    }
  }, [selectedCourseId]);

  useEffect(() => {
    void loadCourseData();
  }, [loadCourseData]);

  const chapterProgressMap = useMemo(() => {
    const map = new Map<
      number,
      { total: number; learned: number; lines: EnumeratedLine[] }
    >();
    for (const [chIdx, lines] of chapterLinesMap) {
      let learnedCount = 0;
      for (const l of lines) {
        if (learnedLineIds.has(l.lineId)) learnedCount++;
      }
      map.set(chIdx, { total: lines.length, learned: learnedCount, lines });
    }
    return map;
  }, [chapterLinesMap, learnedLineIds]);

  const selectedChapterLines = useMemo(() => {
    if (selectedChapterIdx === 'all') return [];
    return chapterProgressMap.get(Number(selectedChapterIdx))?.lines ?? [];
  }, [chapterProgressMap, selectedChapterIdx]);

  // Build Learn queue whenever course bundle or filter selection changes
  useEffect(() => {
    if (!courseIndex || !selectedCourseId || courseBundleVersion === 0) return;
    const candidates: TrainingQueueItem[] = [];

    for (const meta of courseIndex.chapters) {
      if (selectedChapterIdx !== 'all' && Number(selectedChapterIdx) !== meta.idx) continue;
      const effColor = resolveChapterColor(
        courseIndex.color,
        meta.colorOverride,
        meta.detectedColor,
      );
      const lines = chapterProgressMap.get(meta.idx)?.lines ?? [];

      if (selectedChapterIdx !== 'all' && selectedLineId !== 'auto') {
        const picked = lines.find((l) => l.lineId === selectedLineId);
        if (picked) {
          candidates.push({
            courseId: selectedCourseId,
            line: picked,
            effectiveColor: effColor,
            startIndex: 0,
          });
        }
        continue;
      }

      for (const line of lines) {
        const item: TrainingQueueItem = {
          courseId: selectedCourseId,
          line,
          effectiveColor: effColor,
          startIndex: 0,
        };
        if (paramNodeId && line.nodes.some((n) => n.id === paramNodeId)) {
          candidates.unshift(item);
        } else if (practiceLearned || !learnedLineIds.has(line.lineId)) {
          candidates.push(item);
        }
      }
    }

    const finalQueue =
      selectedChapterIdx !== 'all' && selectedLineId !== 'auto'
        ? candidates.slice(0, 1)
        : candidates.slice(0, Math.max(1, settings.newLinesPerDay));

    setQueue(finalQueue);
    setBuiltBundleVersion(courseBundleVersion);
    setLoading(false);
    // Intentionally exclude learnedLineIds/chapters/chapterProgressMap from rebuilding mid-session when finishing a line
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    courseBundleVersion,
    selectedCourseId,
    selectedChapterIdx,
    selectedLineId,
    practiceLearned,
    settings.newLinesPerDay,
    paramNodeId,
  ]);

  const getRepertoireMap = useCallback(() => repertoireMap, [repertoireMap]);

  const isKnownPrefixEligible = useCallback(
    (item: TrainingQueueItem) => !practiceLearned && !learnedLineIds.has(item.line.lineId),
    [practiceLearned, learnedLineIds],
  );

  const handleCommitLine = useCallback(
    ({ item, updatedCards }: CommitLinePayload<TrainingQueueItem>) => {
      setLearnedLineIds((prev) => new Set(prev).add(item.line.lineId));
      setCardsMap((prev) => {
        const next = new Map(prev);
        for (const c of updatedCards) next.set(c.id, c);
        return next;
      });
      void trainingOutbox.enqueueCompleteLine({
        courseId: item.courseId,
        chapterIdx: item.line.chapterIdx,
        lineId: item.line.lineId,
        cards: updatedCards,
      });
    },
    [],
  );

  const isLoadingPage =
    loading ||
    !coursesLoaded ||
    (courses.length > 0 && courseBundleVersion !== builtBundleVersion && !error);

  const sessionStorageKey = selectedCourseId
    ? `om_session_learn_${selectedCourseId}_${selectedChapterIdx}`
    : undefined;

  const session = useTrainingSession({
    mode: 'learn',
    queue,
    sessionKey: `${builtBundleVersion}:${selectedChapterIdx}:${selectedLineId}:${practiceLearned}`,
    cardsMap,
    getRepertoireMap,
    isKnownPrefixEligible,
    sessionStorageKey,
    onCommitLine: handleCommitLine,
    optimisticCommit: true,
    paused: isLoadingPage || Boolean(error),
  });

  const renderFilters = (layout: 'inline' | 'stacked') => (
    <div
      className={
        layout === 'inline'
          ? 'grid grid-cols-3 gap-2.5'
          : 'space-y-3'
      }
    >
      <Select
        label="Course"
        aria-label="Select course"
        value={selectedCourseId}
        onChange={(e) => {
          setSelectedCourseId(e.target.value);
          setSelectedChapterIdx('all');
          setSelectedLineId('auto');
          setPracticeLearned(false);
        }}
      >
        {courses.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </Select>

      {courseIndex && (
        <Select
          label="Chapter"
          aria-label="Select chapter"
          value={selectedChapterIdx}
          onChange={(e) => {
            setSelectedChapterIdx(e.target.value);
            setSelectedLineId('auto');
            setPracticeLearned(false);
          }}
        >
          <option value="all">All chapters</option>
          {courseIndex.chapters.map((ch) => {
            const prog = chapterProgressMap.get(ch.idx);
            const countsLabel = prog ? ` (${prog.learned}/${prog.total})` : '';
            return (
              <option key={ch.id} value={String(ch.idx)}>
                {ch.idx + 1}. {ch.title}
                {countsLabel}
              </option>
            );
          })}
        </Select>
      )}

      {courseIndex && (
        <Select
          label="Line"
          aria-label="Select line"
          disabled={selectedChapterIdx === 'all' || selectedChapterLines.length === 0}
          value={selectedChapterIdx === 'all' ? 'auto' : selectedLineId}
          onChange={(e) => {
            setSelectedLineId(e.target.value);
            setPracticeLearned(false);
          }}
        >
          {selectedChapterIdx === 'all' ? (
            <option value="auto">Pick a chapter first</option>
          ) : selectedChapterLines.length === 0 ? (
            <option value="auto">No lines in chapter</option>
          ) : (
            <>
              <option value="auto">Auto (next unlearned)</option>
              {selectedChapterLines.map((line, i) => {
                const preview = line.nodes
                  .slice(0, 4)
                  .map((n) => n.san)
                  .join(' ');
                const doneMark = learnedLineIds.has(line.lineId) ? ' ✓' : '';
                return (
                  <option key={line.lineId} value={line.lineId}>
                    Line {i + 1}: {preview}
                    {line.nodes.length > 4 ? '…' : ''}
                    {doneMark}
                  </option>
                );
              })}
            </>
          )}
        </Select>
      )}
    </div>
  );

  if (isLoadingPage) {
    return <TrainerSkeleton label="Loading Learn mode..." />;
  }

  if (error) {
    return (
      <Card padding="lg" className="mx-auto max-w-lg text-center space-y-4">
        <FeedbackBanner kind="error">{error}</FeedbackBanner>
        <div className="flex justify-center gap-2.5">
          <Button
            variant="primary"
            onClick={() => {
              if (selectedCourseId) {
                void loadCourseData();
              } else {
                window.location.reload();
              }
            }}
          >
            Retry
          </Button>
          <Link to="/" className={buttonClasses({ variant: 'secondary' })}>
            Back to Library
          </Link>
        </div>
      </Card>
    );
  }

  if (courses.length === 0) {
    return (
      <Card padding="lg" className="mx-auto max-w-lg text-center space-y-3">
        <GraduationCap className="mx-auto h-10 w-10 text-accent-text" />
        <h1 className="text-xl font-bold text-fg">No courses imported yet</h1>
        <p className="text-sm text-fg-muted">
          Import a PGN course from the library to start learning lines.
        </p>
        <div className="pt-1">
          <Link to="/" className={buttonClasses({ variant: 'primary' })}>
            Go to Library
          </Link>
        </div>
      </Card>
    );
  }

  if (session.phase === 'done' || !session.currentItem || !session.currentLine || !session.currentNode) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <Card padding="md" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-base font-bold text-fg">Learn</h1>
            <Link to="/" className={buttonClasses({ variant: 'secondary', size: 'xs' })}>
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Library</span>
            </Link>
          </div>
          {renderFilters('stacked')}
        </Card>

        <Card padding="lg" className="text-center space-y-3">
          <CheckCircle2 className="mx-auto h-10 w-10 text-accent-text" />
          <h2 className="text-lg font-bold text-fg">
            {queue.length === 0
              ? 'All lines in this selection are learned! 🎉'
              : 'Learn session complete! 🎉'}
          </h2>
          <p className="text-sm text-fg-muted">
            Learned {learnedLineIds.size} {learnedLineIds.size === 1 ? 'line' : 'lines'} in this
            course.
          </p>
          <div className="flex flex-wrap justify-center gap-2 pt-2">
            {queue.length === 0 && !practiceLearned && (
              <Button variant="outline" onClick={() => setPracticeLearned(true)}>
                Practice Learned Lines
              </Button>
            )}
            <Link to="/" className={buttonClasses({ variant: 'secondary' })}>
              Back to Library
            </Link>
            <Link
              to={`/review?courseId=${selectedCourseId}`}
              className={buttonClasses({ variant: 'primary' })}
            >
              Go to Review
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  const { currentItem, currentLine, currentNode } = session;
  const turnColor = formatTurnColor(currentItem.effectiveColor, currentNode.turn);

  const statusBadge =
    session.phase === 'show' ? (
      <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2.5 py-0.5 text-xs font-semibold text-info-text">
        <Eye className="h-3 w-3" aria-hidden="true" />
        <span>Show</span>
      </span>
    ) : (
      <span
        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
          session.isUserNext
            ? 'bg-emerald-500/15 text-accent-text'
            : 'bg-surface-control text-fg-muted'
        }`}
      >
        <GraduationCap className="h-3 w-3" aria-hidden="true" />
        <span>{session.isUserNext ? `Your turn (${turnColor})` : 'Opponent...'}</span>
      </span>
    );

  const feedbackStrip =
    session.phase === 'show' ? (
      <Card padding="sm" className="space-y-1 min-h-[3.5rem]">
        {currentNode.ply > 0 && (
          <div className="text-sm font-semibold text-accent-text">
            {currentNode.san} {formatNags(currentNode.nags)}
          </div>
        )}
        <p className="text-xs text-fg-secondary leading-relaxed">
          {currentNode.comments.join(' ') || 'Tap the board or press Next Move to continue.'}
        </p>
      </Card>
    ) : session.feedback ? (
      <FeedbackBanner kind={session.feedback.kind} compact>
        {session.feedback.text}
      </FeedbackBanner>
    ) : session.isUserNext ? (
      <div className="rounded-xl border border-border bg-surface px-3 py-2 text-xs text-fg-muted">
        Your turn ({turnColor}) — play the repertoire move on the board.
      </div>
    ) : null;

  const actionBar =
    session.phase === 'show' ? (
      <div className="flex items-center justify-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={session.stepIdx === 0}
          onClick={session.handleShowPrev}
          aria-label="Previous move"
          title="Previous move (←)"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Prev</span>
        </Button>

        <Button
          variant="primary"
          size="sm"
          onClick={session.handleShowNext}
          title="Next move (→)"
          className="flex-1 sm:flex-initial"
        >
          <span>
            {session.stepIdx < currentLine.nodes.length ? 'Next Move' : 'Start Recall'}
          </span>
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Button>

        {session.stepIdx < currentLine.nodes.length && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => session.startRecall('Recall phase: play your side!')}
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">Skip to Recall</span>
            <span className="sm:hidden">Skip</span>
          </Button>
        )}

        <Button
          variant="secondary"
          size="icon"
          onClick={session.toggleBoardFlip}
          aria-label="Flip board"
          title="Flip board (F)"
        >
          <Repeat className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
    ) : (
      <div className="flex items-center justify-center gap-2">
        <Button
          variant="warn"
          size="sm"
          disabled={!session.isUserNext || session.saving}
          onClick={session.handleHint}
          title="Highlight the piece to move (H)"
        >
          <Lightbulb className="h-4 w-4" aria-hidden="true" />
          <span>Hint</span>
        </Button>

        <Button
          variant="secondary"
          size="sm"
          onClick={session.returnToShow}
          className="flex-1 sm:flex-initial"
        >
          <Eye className="h-4 w-4" aria-hidden="true" />
          <span>Review Line (Show)</span>
        </Button>

        <Button
          variant="secondary"
          size="sm"
          onClick={session.toggleBoardFlip}
          aria-label="Flip board"
          title="Flip board (F)"
        >
          <Repeat className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">Flip</span>
        </Button>
      </div>
    );

  const moveListText =
    currentLine.nodes
      .slice(0, Math.max(session.stepIdx, 0))
      .map((n, i) => (i % 2 === 0 ? `${Math.floor(i / 2) + 1}.${n.san}` : n.san))
      .join(' ') || 'Starting position';

  const sidePanel = (
    <Card padding="md" className="space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
            session.phase === 'show'
              ? 'bg-sky-500/15 text-info-text'
              : 'bg-emerald-500/15 text-accent-text'
          }`}
        >
          {session.phase === 'show' ? (
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{session.phase === 'show' ? 'Phase 1: Show' : 'Phase 2: Recall'}</span>
        </span>
        <span className="text-xs text-fg-muted">
          Line {session.queueIdx + 1} / {queue.length} · Move {session.stepIdx} /{' '}
          {currentLine.nodes.length}
        </span>
      </div>

      <div>
        <h2 className="text-sm font-semibold text-fg">{currentLine.chapterTitle}</h2>
        <p className="mt-1.5 text-xs text-fg-muted font-mono leading-relaxed">{moveListText}</p>
      </div>

      <div className="pt-2.5 border-t border-border flex justify-between items-center text-xs">
        <Link
          to={`/viewer/${selectedCourseId}?chapterIdx=${currentLine.chapterIdx}&nodeId=${encodeURIComponent(currentNode.id)}`}
          className="text-fg-muted hover:text-accent-text transition-colors"
        >
          Open in Viewer →
        </Link>
        {session.saving && <span className="text-accent-text font-medium">Saving progress...</span>}
      </div>
    </Card>
  );

  return (
    <TrainerLayout
      title="Learn"
      subtitle={currentLine.chapterTitle}
      progressText={`Line ${session.queueIdx + 1}/${queue.length} · ${session.stepIdx}/${currentLine.nodes.length}`}
      statusBadge={statusBadge}
      syncStatus={<SyncStatusPill />}
      filterTriggerLabel="Filters"
      filterContent={renderFilters('stacked')}
      desktopFilters={renderFilters('inline')}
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
          interactive={session.phase === 'recall' && session.isUserNext && !session.saving}
          lastMove={session.lastMove}
          arrows={session.arrows}
          highlights={session.highlights}
          hintSquare={session.hintSquare}
          wrongFlashKey={session.wrongFlashKey}
          snapbackKey={session.snapbackKey}
          onMove={session.handleMove}
          onTapBoard={session.phase === 'show' ? session.handleShowNext : undefined}
        />
      }
      feedbackStrip={feedbackStrip}
      actionBar={actionBar}
      sidePanel={sidePanel}
    />
  );
}
