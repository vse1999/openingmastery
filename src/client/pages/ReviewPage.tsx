import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Brain,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Lightbulb,
  Loader2,
  Repeat,
  RotateCcw,
} from 'lucide-react';
import { Rating, type Grade } from 'ts-fsrs';
import {
  hasValidSelectedCourses,
  parseReviewSelection,
} from '@shared/courseSelection';
import { scheduleCardReview } from '@shared/fsrs';
import { fixMojibake } from '@shared/text';
import { formatMoveAtPly, groupChaptersIntoSections } from '@shared/sections';
import { isUserTurn } from '@shared/training';
import type { CardRecord, CourseIndex, CourseSummary } from '@shared/types';
import { api, runPool } from '../api/client';
import { trainingOutbox } from '../api/outbox';

type CardRatingPayload = CardRecord & { rating: number; logId?: string };
import {
  trainingWorkerClient,
  type QueuedReviewItem,
} from '../workers/trainingWorkerClient';
import { ChessBoard } from '../components/ChessBoard';
import { CourseSelector } from '../components/CourseSelector';
import { MoveNoteCard } from '../components/MoveNoteCard';
import type { CommentLineStep } from '@shared/commentLines';
import { SyncStatusPill } from '../components/SyncStatusPill';
import { TrainerLayout } from '../components/TrainerLayout';
import {
  Badge,
  Button,
  buttonClasses,
  DataList,
  DataRow,
  EmptyState,
  FeedbackBanner,
  Kbd,
  PageHeader,
  Panel,
  Section,
  Select,
  Stat,
  StatBand,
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

  const {
    selectedCourseId: urlCourseId,
    hasSelection: urlHasSelection,
    isDrillMode,
    isLeechesMode,
  } = parseReviewSelection(searchParams);
  const paramCourseId = urlCourseId === 'all' ? '' : urlCourseId;
  const paramChapterIdx = searchParams.get('chapterIdx');
  const paramNodeId = searchParams.get('nodeId');

  const [courses, setCourses] = useState<CourseSummary[]>([]);
  const [coursesLoaded, setCoursesLoaded] = useState(false);
  const [selectedCourseId, setSelectedCourseId] = useState<string>(urlCourseId);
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
  const [blitzSeconds, setBlitzSeconds] = useState<0 | 5 | 10 | 15>(0);
  const [timeLeftSec, setTimeLeftSec] = useState<number>(0);
  const [lastCommitted, setLastCommitted] = useState<{
    courseId: string;
    cards: CardRatingPayload[];
    overridden?: number;
  } | null>(null);
  const [commentPreview, setCommentPreview] = useState<{
    steps: CommentLineStep[];
    stepIndex: number;
  } | null>(null);

  const loadSeqRef = useRef(0);

  useEffect(() => {
    setSelectedCourseId(urlCourseId);
    setSelectedChapterIdx('all');
  }, [urlCourseId]);

  useEffect(() => {
    let cancelled = false;
    api
      .getCourses()
      .then((res) => {
        if (cancelled) return;
        setCourses(res.courses);
        setCoursesLoaded(true);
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

  const hasValidSelection =
    urlHasSelection &&
    (isDrillMode ||
      isLeechesMode ||
      hasValidSelectedCourses(
        courses,
        selectedCourseId === 'all' ? [] : [selectedCourseId],
        selectedCourseId === 'all',
      ));

  const loadReviewQueue = useCallback(async () => {
    if (!coursesLoaded || !hasValidSelection) {
      loadSeqRef.current += 1;
      setLoading(false);
      setBackgroundLoading(false);
      return;
    }
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setBackgroundLoading(false);
    setError(null);
    setQueue([]);
    setRepertoireByCourse(new Map());

    try {
      const cardRes = await api.getReviewCards(
        selectedCourseId === 'all' ? undefined : selectedCourseId,
      );
      if (loadSeqRef.current !== seq) return;
      const courseRes = { courses };

      const nowMs = Date.now();
      const cMap = new Map(cardRes.cards.map((c) => [c.id, c]));
      setCardsMap(cMap);

      let targetCourses =
        selectedCourseId === 'all'
          ? courseRes.courses
          : courseRes.courses.filter((c) => c.id === selectedCourseId);

      if (!isDrillMode && !isLeechesMode) {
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
      } else if (isLeechesMode) {
        const leechCourseIds = new Set<string>();
        for (const card of cardRes.cards) {
          if (card.lapses >= 4) {
            leechCourseIds.add(card.courseId);
          }
        }
        targetCourses = targetCourses.filter((c) => leechCourseIds.has(c.id));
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
        const drill =
          isDrillMode && paramCourseId === course.id && paramChapterIdx !== null
            ? { chapterIdx: Number(paramChapterIdx), nodeId: paramNodeId }
            : undefined;

        if (drill) {
          const singleRes = await api.loadSingleChapter(idx, drill.chapterIdx);
          if (loadSeqRef.current !== seq) return;

          const prepared = await trainingWorkerClient.prepareReviewCourse({
            courseId: course.id,
            courseIndex: idx,
            chapters: [singleRes.chapter],
            nodeEdits: singleRes.nodeEdits,
            cards: [],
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
            hasShownFirst = true;
            setQueue(prepared.items.slice(0, settings.dailyReviewLimit));
            setQueueVersion((v) => v + 1);
            setLoading(false);
          }

          if (idx.chapters.length > 1) {
            void (async () => {
              try {
                const [allChapters, allEditsRes] = await Promise.all([
                  api.loadAllCourseChapters(idx),
                  api.getNodeEdits(course.id),
                ]);
                if (loadSeqRef.current !== seq) return;
                const fullPrepared = await trainingWorkerClient.prepareLearnCourse({
                  chapters: allChapters,
                  nodeEdits: allEditsRes.nodeEdits,
                });
                if (loadSeqRef.current !== seq) return;
                setRepertoireByCourse((prev) => {
                  const next = new Map(prev);
                  next.set(course.id, fullPrepared.repertoireMap);
                  return next;
                });
              } catch {
                // Keep single-chapter repertoire map if background hydration fails
              }
            })();
          }
          return;
        }

        const [rawChapters, editsRes] = await Promise.all([
          api.loadAllCourseChapters(idx),
          api.getNodeEdits(course.id),
        ]);
        if (loadSeqRef.current !== seq) return;

        const prepared = await trainingWorkerClient.prepareReviewCourse({
          courseId: course.id,
          courseIndex: idx,
          chapters: rawChapters,
          nodeEdits: editsRes.nodeEdits,
          cards: cardRes.cards.filter((c) => c.courseId === course.id),
          dailyReviewLimit: settings.dailyReviewLimit,
          nowMs,
          reviewStartMode: settings.reviewStartMode,
          leechesOnly: isLeechesMode,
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
    coursesLoaded,
    hasValidSelection,
    courses,
    selectedCourseId,
    isDrillMode,
    isLeechesMode,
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
      setLastCommitted({ courseId: item.courseId, cards: updatedCards });
      void trainingOutbox.enqueueCompleteReview({
        courseId: item.courseId,
        cards: updatedCards,
      });
    },
    [isDrillMode],
  );

  const handleOverrideLastRating = useCallback(
    (grade: Grade) => {
      if (!lastCommitted || lastCommitted.cards.length === 0) return;
      const now = new Date();
      const reRated: CardRatingPayload[] = lastCommitted.cards.map((c) => {
        const existing = cardsMap.get(c.id) ?? c;
        const { updatedCard, rating } = scheduleCardReview(
          existing,
          { id: c.id, courseId: c.courseId, fen: c.fen, uci: c.uci, san: c.san },
          grade,
          now,
          settings.desiredRetention,
        );
        return { ...updatedCard, rating };
      });
      setCardsMap((prev) => {
        const next = new Map(prev);
        for (const u of reRated) next.set(u.id, u);
        return next;
      });
      setLastCommitted({ courseId: lastCommitted.courseId, cards: reRated, overridden: grade });
      void trainingOutbox.enqueueCompleteReview({
        courseId: lastCommitted.courseId,
        cards: reRated,
      });
    },
    [lastCommitted, cardsMap, settings.desiredRetention],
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
    paused: loading || !hasValidSelection || Boolean(error),
  });

  useEffect(() => {
    setCommentPreview(null);
  }, [session.currentNode?.id, session.stepIdx, session.phase]);

  useEffect(() => {
    if (!commentPreview) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setCommentPreview(null);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setCommentPreview((p) => (p && p.stepIndex > 0 ? { ...p, stepIndex: p.stepIndex - 1 } : p));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setCommentPreview((p) =>
          p && p.stepIndex < p.steps.length - 1 ? { ...p, stepIndex: p.stepIndex + 1 } : p,
        );
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [commentPreview]);

  const currentAncestors = useMemo(() => {
    const line = session.currentLine;
    if (!line || session.stepIdx <= 0) return undefined;
    const list: Array<{ nodeId: string; fen: string; san?: string }> = [];
    for (let i = session.stepIdx - 2; i >= 0; i--) {
      const n = line.nodes[i];
      if (n) list.push({ nodeId: n.id, fen: n.fen, san: n.san });
    }
    list.push({
      nodeId: line.rootNode.id,
      fen: line.rootNode.fen,
      san: line.rootNode.san,
    });
    return list;
  }, [session.currentLine, session.stepIdx]);

  // Blitz timer countdown
  const { handleHint } = session;
  useEffect(() => {
    if (blitzSeconds <= 0 || session.phase !== 'recall' || !session.isUserNext || session.saving) {
      setTimeLeftSec(blitzSeconds);
      return;
    }
    setTimeLeftSec(blitzSeconds);
    const id = window.setInterval(() => {
      setTimeLeftSec((prev) => {
        if (prev <= 1) {
          handleHint();
          return blitzSeconds;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [blitzSeconds, session.phase, session.isUserNext, session.stepIdx, session.queueIdx, session.saving, handleHint]);

  const handleDrillMissedMoves = useCallback(() => {
    if (session.missedMoves.length === 0) return;
    const missedNodeIds = new Set(session.missedMoves.map((m) => m.nodeId));
    const missedLines = queue
      .filter((item) => item.line.nodes.some((n) => missedNodeIds.has(n.id)))
      .map((item) => ({ ...item, startIndex: 0 }));
    if (missedLines.length === 0) return;
    setQueue(missedLines);
    setQueueVersion((v) => v + 1);
  }, [session.missedMoves, queue]);

  const handleCourseChange = (nextId: string) => {
    setSelectedCourseId(nextId);
    setSelectedChapterIdx('all');
    if (nextId === 'all') setSelectedCourseIndex(null);
    setSearchParams({ courseId: nextId }, { replace: true });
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

  if (!coursesLoaded) {
    return <TrainerSkeleton label="Building review queue..." />;
  }

  if (error) {
    return (
      <Panel emphasis="default" padding="lg" className="mx-auto max-w-lg text-center space-y-4">
        <FeedbackBanner kind="error">{error}</FeedbackBanner>
        <div className="flex justify-center gap-2.5">
          <Button variant="primary" onClick={() => void loadReviewQueue()}>
            Retry
          </Button>
          <Link to="/" className={buttonClasses({ variant: 'secondary' })}>
            Back to Library
          </Link>
        </div>
      </Panel>
    );
  }

  if (courses.length === 0) {
    return (
      <div className="mx-auto max-w-lg py-6">
        <EmptyState
          icon={<Brain className="h-6 w-6" aria-hidden="true" />}
          title="No courses imported yet"
          description="Import a PGN course from the library to start reviewing lines."
          action={
            <Link to="/" className={buttonClasses({ variant: 'primary' })}>
              Go to Library
            </Link>
          }
        />
      </div>
    );
  }

  if (!hasValidSelection) {
    return (
      <CourseSelector
        mode="review"
        courses={courses}
        allowAll
        onSelectCourse={(id) => setSearchParams({ courseId: id })}
        onSelectAll={() => setSearchParams({ courseId: 'all' })}
      />
    );
  }

  if (loading) {
    return <TrainerSkeleton label="Building review queue..." />;
  }

  if (filteredQueue.length === 0) {
    return (
      <div className="om-enter mx-auto max-w-4xl space-y-6 style-console:space-y-3">
        <PageHeader
          title={isDrillMode ? 'Drill Line' : isLeechesMode ? 'Leech Drill' : 'Review'}
          description={
            isDrillMode
              ? 'Practice drill — FSRS schedules are not modified'
              : 'FSRS daily queue ordered by most overdue cards'
          }
          actions={courseFilter}
        />

        {isDrillMode ? (
          <EmptyState
            icon={<Brain className="h-6 w-6 text-warn-text" aria-hidden="true" />}
            title="No playable moves to drill"
            description="This chapter has no moves to practice yet."
            action={
              <Link
                to={`/viewer/${paramCourseId}?chapterIdx=${paramChapterIdx ?? 0}`}
                className={buttonClasses({ variant: 'primary' })}
              >
                Back to Viewer
              </Link>
            }
          />
        ) : (
          <EmptyState
            icon={<Brain className="h-6 w-6 text-accent-text" aria-hidden="true" />}
            title="No reviews due 🎉"
            description="You're caught up on all scheduled reviews. Learn new lines or solve puzzles!"
            action={
              <>
                <Link to="/learn" className={buttonClasses({ variant: 'primary' })}>
                  Learn New Lines
                </Link>
                <Link to="/puzzles" className={buttonClasses({ variant: 'secondary' })}>
                  Solve Puzzles
                </Link>
              </>
            }
          />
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
      <div className="om-enter mx-auto max-w-4xl space-y-6 style-console:space-y-3">
        <PageHeader
          title={isDrillMode ? 'Drill Complete' : isLeechesMode ? 'Leech Drill Complete' : 'Review Complete'}
          actions={
            <div className="flex flex-wrap items-end gap-2">
              <Link to="/" className={buttonClasses({ variant: 'secondary', size: 'xs' })}>
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Library</span>
              </Link>
              {courseFilter}
            </div>
          }
        />

        <Panel emphasis="hero" padding="lg" className="space-y-5">
          <div className="flex items-center gap-3">
            <CheckCircle2 className="h-8 w-8 shrink-0 text-accent-text" aria-hidden="true" />
            <div>
              <h2 className="om-display text-xl text-fg">
                {isDrillMode ? 'Drill Session Summary' : 'Review Session Summary'}
              </h2>
              <p className="text-sm text-fg-secondary">
                Reviewed <strong className="text-fg">{session.sessionReviewed}</strong> moves ·
                Accuracy: <strong className="text-fg">{accuracyPct}%</strong>
              </p>
            </div>
          </div>

          <StatBand
            columns={session.sessionHintsUsed > 0 ? 4 : 3}
            className="border-0 bg-transparent shadow-none"
          >
            <Stat label="Moves Reviewed" value={session.sessionReviewed} />
            <Stat
              label="Accuracy"
              value={`${accuracyPct}%`}
              tone={accuracyPct >= 80 ? 'accent' : 'warn'}
            />
            <Stat
              label="Moves Missed"
              value={session.missedMoves.length}
              tone={session.missedMoves.length > 0 ? 'danger' : 'default'}
            />
            {session.sessionHintsUsed > 0 && (
              <Stat label="Hints Used" value={session.sessionHintsUsed} tone="warn" />
            )}
          </StatBand>

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            {session.missedMoves.length > 0 && (
              <Button variant="warn" onClick={handleDrillMissedMoves}>
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                <span>Drill Missed Moves Only</span>
              </Button>
            )}
            <Button variant="secondary" onClick={() => void loadReviewQueue()}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              <span>{isDrillMode ? 'Drill Again' : 'Check Again'}</span>
            </Button>
            {isDrillMode && paramCourseId && (
              <Link
                to={`/viewer/${paramCourseId}?chapterIdx=${paramChapterIdx ?? 0}`}
                className={buttonClasses({ variant: 'secondary' })}
              >
                Back to Viewer
              </Link>
            )}
            <Link to="/" className={buttonClasses({ variant: 'primary' })}>
              Back to Library
            </Link>
          </div>
        </Panel>

        {session.missedMoves.length > 0 && (
          <Section
            index="01"
            title={`Moves Missed (${session.missedMoves.length})`}
          >
            <DataList className="max-h-72 overflow-y-auto">
              {session.missedMoves.map((m, i) => (
                <DataRow
                  key={`${m.nodeId}-${i}`}
                  title={
                    <span className="om-mono font-semibold text-danger-text">{m.expectedSan}</span>
                  }
                  subtitle={m.comment || undefined}
                  trailing={
                    <Link
                      to={`/viewer/${m.courseId}?chapterIdx=${m.chapterIdx}&nodeId=${encodeURIComponent(m.nodeId)}`}
                      className="text-xs font-medium text-accent-text hover:underline"
                    >
                      Open in Viewer
                    </Link>
                  }
                />
              ))}
            </DataList>
          </Section>
        )}
      </div>
    );
  }

  const { currentItem, currentLine, currentNode } = session;
  const turnColor = formatTurnColor(currentItem.effectiveColor, currentNode.turn);
  const currentCourseName =
    selectedCourseId === 'all'
      ? courses.find((c) => c.id === currentItem.courseId)?.name
      : undefined;

  const statusBadge =
    session.phase === 'line_complete' ? (
      <Badge tone="accent" size="sm">
        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
        <span>
          Line Complete{session.lineRepCount > 1 ? ` · ×${session.lineRepCount}` : ''}
        </span>
      </Badge>
    ) : (
      <div className="flex items-center gap-1.5">
        <Badge tone={session.isUserNext ? 'accent' : 'neutral'} size="sm">
          {session.isUserNext ? `Your turn (${turnColor})` : 'Opponent...'}
        </Badge>
        {blitzSeconds > 0 && session.isUserNext && (
          <Badge tone={timeLeftSec <= 3 ? 'danger' : 'warn'} size="sm">
            <Clock className="h-3 w-3" aria-hidden="true" />
            <span className="tabular-nums">{timeLeftSec}s</span>
          </Badge>
        )}
      </div>
    );

  const headerFilters = (
    <div className="hidden md:flex items-center gap-1.5 min-w-0">
      <select
        aria-label="Filter course for review"
        value={selectedCourseId}
        onChange={(e) => handleCourseChange(e.target.value)}
        className="max-w-[180px] rounded-control border border-border-strong bg-surface-control px-2.5 py-1 text-xs font-medium text-fg focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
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
          className="max-w-[200px] rounded-control border border-border-strong bg-surface-control px-2.5 py-1 text-xs font-medium text-fg focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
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

  const hasRecallNote =
    currentNode.ply > 0 &&
    Boolean(
      currentNode.comments.join(' ').trim() || currentNode.preComments.join(' ').trim(),
    );
  const hasFeedbackContent = Boolean(session.feedback) || hasRecallNote;

  const currentParentNode =
    session.stepIdx > 0
      ? session.stepIdx === 1
        ? currentLine.rootNode
        : (currentLine.nodes[session.stepIdx - 2] ?? null)
      : null;

  const previewStep = commentPreview
    ? (commentPreview.steps[commentPreview.stepIndex] ?? null)
    : null;
  const previewLastMove: [string, string] | null =
    previewStep && previewStep.uci.length >= 4 && !previewStep.isNullMove
      ? [previewStep.uci.slice(0, 2), previewStep.uci.slice(2, 4)]
      : null;
  const previewBanner =
    commentPreview && previewStep ? (
      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-control border border-info-text/35 bg-info-text/10 px-2 py-1 text-[11px] text-info-text">
        <span className="font-medium truncate">
          Previewing {previewStep.isWhite ? `${previewStep.fullmove}.` : `${previewStep.fullmove}...`}
          {previewStep.san} ({commentPreview.stepIndex + 1}/{commentPreview.steps.length})
        </span>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={commentPreview.stepIndex <= 0}
            onClick={() =>
              setCommentPreview((p) =>
                p && p.stepIndex > 0 ? { ...p, stepIndex: p.stepIndex - 1 } : p,
              )
            }
            aria-label="Previous preview move"
            className="rounded px-1.5 py-0.5 hover:bg-info-text/20 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
          >
            &lt;
          </button>
          <button
            type="button"
            disabled={commentPreview.stepIndex >= commentPreview.steps.length - 1}
            onClick={() =>
              setCommentPreview((p) =>
                p && p.stepIndex < p.steps.length - 1 ? { ...p, stepIndex: p.stepIndex + 1 } : p,
              )
            }
            aria-label="Next preview move"
            className="rounded px-1.5 py-0.5 hover:bg-info-text/20 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
          >
            &gt;
          </button>
          <button
            type="button"
            onClick={() => setCommentPreview(null)}
            className="rounded bg-surface/70 px-1.5 py-0.5 font-medium hover:bg-surface cursor-pointer"
          >
            Back to move
          </button>
        </div>
      </div>
    ) : undefined;

  const displayedBoardFen = previewStep ? previewStep.fen : currentNode.fen;
  const displayedBoardLastMove = previewStep ? previewLastMove : session.lastMove;
  const displayedBoardInteractive = previewStep
    ? false
    : session.isUserNext && !session.saving;

  const feedbackStrip = hasFeedbackContent ? (
    <div className="space-y-2">
      {session.feedback && (
        <FeedbackBanner kind={session.feedback.kind} compact>
          {session.feedback.text}
        </FeedbackBanner>
      )}
      {hasRecallNote && (
        <MoveNoteCard
          node={currentNode}
          parentNode={currentParentNode}
          ancestors={currentAncestors}
          startFen={currentLine.startFen}
          activeFen={displayedBoardFen}
          variant="recall"
          embedded={true}
          bodyMaxHeightClassName="md:max-h-[24svh]"
          previewBanner={previewBanner}
          onSelectCommentLine={(p) =>
            setCommentPreview({ steps: p.steps, stepIndex: p.stepIndex })
          }
        />
      )}
    </div>
  ) : undefined;

  const actionBar =
    session.phase === 'line_complete' ? (
      <div className="flex items-center justify-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={session.replayCurrentLine}
          title="Replay this variation from the start (R)"
          className="flex-1 sm:flex-initial"
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          <span>Replay Line</span>
          <Kbd>R</Kbd>
        </Button>

        <Button
          variant="primary"
          size="sm"
          onClick={session.advanceToNextLine}
          title={session.hasNextLine ? 'Continue to next variation (Enter)' : 'Finish drill (Enter)'}
          className="flex-1 sm:flex-initial"
        >
          <span>{session.hasNextLine ? 'Next Variation' : 'Finish Drill'}</span>
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
          <Kbd>Enter</Kbd>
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
          <Kbd>F</Kbd>
        </Button>
      </div>
    ) : (
      <div className="flex items-center justify-center gap-1.5 sm:gap-2">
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
          className="flex-1 sm:flex-initial px-2 sm:px-3"
        >
          <Lightbulb className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{isDrillMode ? 'Hint' : 'Hint (Hard)'}</span>
          <Kbd>H</Kbd>
        </Button>

        <Button
          variant="secondary"
          size="sm"
          disabled={!session.hasNextLine}
          onClick={session.advanceToNextLine}
          aria-label="Next line"
          title="Next line (N)"
          className="whitespace-nowrap px-2 sm:px-3"
        >
          <span className="sm:hidden">Next</span>
          <span className="hidden sm:inline">Next Line</span>
          <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
          <Kbd>N</Kbd>
        </Button>

        <Button
          variant="secondary"
          size="sm"
          onClick={session.toggleBoardFlip}
          aria-label="Flip board"
          title="Flip board (F)"
          className="px-2 sm:px-3 shrink-0"
        >
          <Repeat className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">Flip</span>
          <Kbd>F</Kbd>
        </Button>
      </div>
    );

  const playedNodes = currentLine.nodes.slice(0, session.stepIdx);
  const remainingCount = Math.max(0, currentLine.nodes.length - session.stepIdx);

  const sidePanel = (
    <div className="flex-1 min-h-0 flex flex-col justify-between gap-3 p-3.5 style-editorial:px-0 style-console:p-2.5">
      <div className="space-y-3 md:overflow-y-auto md:min-h-0">
        <div className="flex items-center justify-between gap-2 text-xs text-fg-muted">
          <span className="tabular-nums style-console:om-mono">
            Line {session.queueIdx + 1} / {filteredQueue.length} · Move {session.stepIdx} /{' '}
            {currentLine.nodes.length}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <Button
              variant="ghost"
              size="xs"
              disabled={session.queueIdx <= 0}
              onClick={session.goToPrevLine}
              aria-label="Previous line"
              title="Previous line"
              className="min-h-0 px-1.5 py-0.5"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Prev</span>
            </Button>
            <Button
              variant="ghost"
              size="xs"
              disabled={!session.hasNextLine}
              onClick={session.advanceToNextLine}
              aria-label="Next line"
              title="Next line (N)"
              className="min-h-0 px-1.5 py-0.5"
            >
              <span>Next</span>
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>

        <div className="hidden md:block">
          {currentCourseName && (
            <p className="om-eyebrow text-accent-text mb-0.5">{currentCourseName}</p>
          )}
          <h2 className="om-display text-sm text-fg style-editorial:text-base">
            {currentLine.chapterTitle}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {playedNodes.length === 0 ? (
            <span className="text-xs text-fg-muted">Starting position</span>
          ) : (
            playedNodes.map((n, idx) => {
              const parentNode = idx === 0 ? currentLine.rootNode : currentLine.nodes[idx - 1]!;
              const mine = isUserTurn(parentNode.turn, currentItem.effectiveColor);
              return (
                <span
                  key={n.id}
                  className={`rounded-chip px-1.5 py-0.5 text-xs om-mono ${
                    idx + 1 === session.stepIdx
                      ? 'bg-surface-control font-semibold text-fg'
                      : mine
                        ? 'text-accent-text'
                        : 'text-fg-muted'
                  }`}
                >
                  {formatMoveAtPly(n.san, n.ply, currentLine.startFen)}
                </span>
              );
            })
          )}
          {remainingCount > 0 && (
            <span className="px-1.5 text-xs text-fg-muted">••• {remainingCount} left</span>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/60">
          <label className="flex items-center gap-1.5 text-[11px] text-fg-muted">
            <Clock className="h-3 w-3" aria-hidden="true" />
            <span>Blitz Timer</span>
            <select
              aria-label="Blitz timer"
              value={blitzSeconds}
              onChange={(e) => setBlitzSeconds(Number(e.target.value) as 0 | 5 | 10 | 15)}
              className="rounded-control border border-border-strong bg-surface-control px-1.5 py-0.5 text-[11px] text-fg"
            >
              <option value={0}>Off</option>
              <option value={5}>5s</option>
              <option value={10}>10s</option>
              <option value={15}>15s</option>
            </select>
          </label>
        </div>

        {!isDrillMode && lastCommitted && (
          <div className="rounded-inset border border-border bg-surface-subtle/70 p-2 space-y-1.5">
            <div className="text-[11px] font-medium text-fg-muted">
              Override Last Rating
              {lastCommitted.overridden ? ' (Updated)' : ''}
            </div>
            <div className="grid grid-cols-4 gap-1">
              {(
                [
                  [Rating.Again, 'Again'],
                  [Rating.Hard, 'Hard'],
                  [Rating.Good, 'Good'],
                  [Rating.Easy, 'Easy'],
                ] as const
              ).map(([grade, label]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => handleOverrideLastRating(grade)}
                  className={`rounded-chip px-1.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                    lastCommitted.overridden === grade
                      ? 'bg-accent text-accent-fg'
                      : 'bg-surface-control text-fg hover:bg-surface-control-hover'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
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
    </div>
  );

  return (
    <TrainerLayout
      title={isDrillMode ? 'Drill Line' : isLeechesMode ? 'Leech Drill' : 'Review'}
      subtitle={fixMojibake(currentLine.chapterTitle)}
      progressText={`Line ${session.queueIdx + 1}/${filteredQueue.length} · ${session.stepIdx}/${currentLine.nodes.length}`}
      progressPct={Math.round(
        ((session.queueIdx + session.stepIdx / Math.max(1, currentLine.nodes.length)) /
          Math.max(1, filteredQueue.length)) *
          100,
      )}
      desktopFilters={headerFilters}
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
          fen={displayedBoardFen}
          orientation={session.orientation}
          interactive={displayedBoardInteractive}
          lastMove={displayedBoardLastMove}
          arrows={previewStep ? [] : session.arrows}
          hintSquare={previewStep ? null : session.hintSquare}
          wrongFlashKey={session.wrongFlashKey}
          snapbackKey={session.snapbackKey}
          maxSizeClassName="max-w-full"
          onMove={session.handleMove}
        />
      }
      feedbackStrip={feedbackStrip}
      actionBar={actionBar}
      sidePanel={sidePanel}
    />
  );
}
