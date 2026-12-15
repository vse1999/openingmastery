import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Eye,
  GraduationCap,
  Lightbulb,
  ListTree,
  Repeat,
  RotateCcw,
} from 'lucide-react';
import { resolveChapterColor } from '@shared/colorDetect';
import {
  computeChapterAvgDepth,
  getChapterDisplayTitle,
  groupChaptersIntoSections,
} from '@shared/sections';
import { isUserTurn, type EnumeratedLine } from '@shared/training';
import type { CardRecord, CourseIndex, CourseSummary } from '@shared/types';
import { api } from '../api/client';
import { trainingOutbox } from '../api/outbox';
import { trainingWorkerClient } from '../workers/trainingWorkerClient';
import { ChapterNavigator, type ChapterNavigatorProgress } from '../components/ChapterNavigator';
import { ChessBoard } from '../components/ChessBoard';
import { MoveNoteCard } from '../components/MoveNoteCard';
import { SyncStatusPill } from '../components/SyncStatusPill';
import { TrainerLayout } from '../components/TrainerLayout';
import {
  BottomSheet,
  Button,
  buttonClasses,
  Card,
  FeedbackBanner,
  Select,
  TrainerSkeleton,
} from '../components/ui';
import { useBoardSwipe } from '../hooks/useBoardSwipe';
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
  const [nodeEdits, setNodeEdits] = useState<Record<string, string>>({});
  const [chapterLinesMap, setChapterLinesMap] = useState<Map<number, EnumeratedLine[]>>(new Map());
  const [repertoireMap, setRepertoireMap] = useState<Map<string, Set<string>>>(new Map());
  const [learnedLineIds, setLearnedLineIds] = useState<Set<string>>(new Set());
  const [cardsMap, setCardsMap] = useState<Map<string, CardRecord>>(new Map());
  const [queue, setQueue] = useState<TrainingQueueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sideTab, setSideTab] = useState<'line' | 'chapters'>('line');
  const [chaptersSheetOpen, setChaptersSheetOpen] = useState(false);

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
      setNodeEdits(editsRes.nodeEdits);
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
    const map = new Map<number, ChapterNavigatorProgress>();
    for (const [chIdx, lines] of chapterLinesMap) {
      let learnedCount = 0;
      for (const l of lines) {
        if (learnedLineIds.has(l.lineId)) learnedCount++;
      }
      map.set(chIdx, {
        total: lines.length,
        learned: learnedCount,
        avgDepth: computeChapterAvgDepth(lines),
        lines,
      });
    }
    return map;
  }, [chapterLinesMap, learnedLineIds]);

  const sectionTitleByChapterIdx = useMemo(() => {
    const map = new Map<number, string>();
    if (!courseIndex) return map;
    const groups = groupChaptersIntoSections(courseIndex.chapters);
    for (const g of groups) {
      if (g.isCollapsible) {
        for (const ch of g.chapters) {
          map.set(ch.idx, g.title);
        }
      }
    }
    return map;
  }, [courseIndex]);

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
      if (practiceLearned && learnedLineIds.has(item.line.lineId)) {
        // Non-destructive practice: preserve line_progress.learned_at and mature FSRS intervals;
        // only record cards where the user actually made a mistake (rating === 1).
        const missedCards = updatedCards.filter((c) => c.rating === 1);
        if (missedCards.length > 0) {
          setCardsMap((prev) => {
            const next = new Map(prev);
            for (const c of missedCards) next.set(c.id, c);
            return next;
          });
          void trainingOutbox.enqueueCompleteReview({
            courseId: item.courseId,
            cards: missedCards,
          });
        }
        return;
      }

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
    [practiceLearned, learnedLineIds],
  );

  const handleSaveNote = useCallback(
    async (nodeId: string, chapterIdx: number, comment: string) => {
      if (!selectedCourseId) return;
      await api.saveNodeEdit(selectedCourseId, nodeId, chapterIdx, comment);
      setNodeEdits((prev) => ({ ...prev, [nodeId]: comment }));
    },
    [selectedCourseId],
  );

  const handleSelectCourse = (courseId: string) => {
    setSelectedCourseId(courseId);
    setSelectedChapterIdx('all');
    setSelectedLineId('auto');
    setPracticeLearned(false);
  };

  const handleSelectChapterFromNav = (idx: number | 'all') => {
    setSelectedChapterIdx(idx === 'all' ? 'all' : String(idx));
    setSelectedLineId('auto');
    setPracticeLearned(false);
    setChaptersSheetOpen(false);
    setSideTab('line');
  };

  const handleSelectLineFromNav = (chapterIdx: number, lineId: string) => {
    setSelectedChapterIdx(String(chapterIdx));
    setSelectedLineId(lineId);
    setPracticeLearned(false);
    setChaptersSheetOpen(false);
    setSideTab('line');
  };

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

  const showSwipeHandlers = useBoardSwipe(session.handleShowNext, session.handleShowPrev);

  const renderChapterBrowser = (fillHeight = false, maxHeightClassName = 'max-h-[55vh]') => (
    <div className={fillHeight ? 'flex flex-col min-h-0 h-full gap-2.5' : 'space-y-3'}>
      {courses.length > 1 && (
        <Select
          label="Course"
          aria-label="Select course"
          value={selectedCourseId}
          onChange={(e) => handleSelectCourse(e.target.value)}
          wrapperClassName="shrink-0"
        >
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      )}
      {courseIndex && (
        <ChapterNavigator
          courseIndex={courseIndex}
          activeChapterIdx={selectedChapterIdx === 'all' ? 'all' : Number(selectedChapterIdx)}
          activeLineId={selectedLineId}
          chapterProgressMap={chapterProgressMap}
          learnedLineIds={learnedLineIds}
          allowAllChapters={true}
          allowExpandVariations={true}
          fillHeight={fillHeight}
          onSelectChapter={handleSelectChapterFromNav}
          onSelectLine={handleSelectLineFromNav}
          maxHeightClassName={maxHeightClassName}
        />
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
        <Card padding="lg" className="text-center space-y-3">
          <CheckCircle2 className="mx-auto h-10 w-10 text-accent-text" />
          <h1 className="text-lg font-bold text-fg">
            {queue.length === 0
              ? 'All lines in this selection are learned! 🎉'
              : 'Learn session complete! 🎉'}
          </h1>
          <p className="text-sm text-fg-muted">
            Learned {learnedLineIds.size} {learnedLineIds.size === 1 ? 'line' : 'lines'} in{' '}
            <strong className="text-fg">{courseIndex?.name ?? 'this course'}</strong>.
            {practiceLearned && (
              <span className="block mt-1 text-xs text-accent-text">
                Practice mode — existing FSRS intervals preserved.
              </span>
            )}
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

        <Card padding="md" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-fg">Choose Next Chapter or Variation</h2>
            <Link to="/" className={buttonClasses({ variant: 'secondary', size: 'xs' })}>
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Library</span>
            </Link>
          </div>
          {renderChapterBrowser(false, 'max-h-[45vh]')}
        </Card>
      </div>
    );
  }

  const { currentItem, currentLine, currentNode } = session;
  const turnColor = formatTurnColor(currentItem.effectiveColor, currentNode.turn);
  const currentSectionTitle = sectionTitleByChapterIdx.get(currentLine.chapterIdx) ?? null;
  const displayChapterTitle = getChapterDisplayTitle(
    { title: currentLine.chapterTitle, headers: {} },
    currentSectionTitle,
  );
  const activeChapterProg = chapterProgressMap.get(currentLine.chapterIdx);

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
            ? 'bg-accent/15 text-accent-text'
            : 'bg-surface-control text-fg-muted'
        }`}
      >
        <GraduationCap className="h-3 w-3" aria-hidden="true" />
        <span>{session.isUserNext ? `Your turn (${turnColor})` : 'Opponent...'}</span>
      </span>
    );

  const headerContext = (
    <div className="flex items-center justify-between gap-2 min-w-0 flex-1 rounded-xl border border-border bg-surface px-2.5 py-1">
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {courses.length > 1 && (
          <select
            aria-label="Select course"
            value={selectedCourseId}
            onChange={(e) => handleSelectCourse(e.target.value)}
            className="hidden lg:block max-w-[160px] rounded-lg border border-border-strong bg-surface-control px-2 py-0.5 text-xs font-medium text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
          >
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}

        <button
          type="button"
          onClick={() => {
            if (window.matchMedia('(min-width: 768px)').matches) {
              setSideTab((t) => (t === 'chapters' ? 'line' : 'chapters'));
            } else {
              setChaptersSheetOpen(true);
            }
          }}
          title={
            currentSectionTitle
              ? `${currentSectionTitle} › ${displayChapterTitle}`
              : displayChapterTitle
          }
          className="flex items-center gap-1.5 min-w-0 text-left rounded-lg px-1 py-0.5 hover:bg-surface-control transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
        >
          <BookOpen className="h-3.5 w-3.5 shrink-0 text-accent-text" aria-hidden="true" />
          <span className="flex items-center gap-1 text-xs text-fg min-w-0 truncate">
            {currentSectionTitle && (
              <>
                <span className="hidden xl:inline font-medium text-fg-muted truncate max-w-[160px]">
                  {currentSectionTitle}
                </span>
                <ChevronRight
                  className="hidden xl:inline h-3 w-3 shrink-0 text-fg-muted"
                  aria-hidden="true"
                />
              </>
            )}
            <span className="font-semibold truncate">{displayChapterTitle}</span>
          </span>
        </button>
      </div>

      <Button
        variant="ghost"
        size="xs"
        aria-label="Browse chapters"
        onClick={() => {
          if (window.matchMedia('(min-width: 768px)').matches) {
            setSideTab((t) => (t === 'chapters' ? 'line' : 'chapters'));
          } else {
            setChaptersSheetOpen(true);
          }
        }}
        className="shrink-0 min-h-0 px-2 py-0.5 text-xs"
      >
        <ListTree className="h-3.5 w-3.5" aria-hidden="true" />
        <span className="hidden sm:inline">Chapters</span>
      </Button>
    </div>
  );

  const hasActiveRecallNote =
    currentNode.ply > 0 &&
    Boolean(
      (nodeEdits[currentNode.id] !== undefined
        ? nodeEdits[currentNode.id]!.trim()
        : currentNode.comments.join(' ').trim()) ||
        (nodeEdits[currentNode.id] === undefined && currentNode.preComments.join(' ').trim()),
    );

  const showRecallStrip = Boolean(session.feedback) || hasActiveRecallNote;

  // Single, non-duplicated note & feedback strip directly under the board on mobile,
  // and at the top of the right column beside the board on desktop
  const feedbackStrip =
    session.phase === 'show' ? (
      <MoveNoteCard
        node={currentNode}
        startFen={currentLine.startFen}
        editedComment={nodeEdits[currentNode.id]}
        variant="show"
        editable={true}
        bodyMaxHeightClassName="max-h-[144px] sm:max-h-[175px] md:max-h-[28svh]"
        emptyMessage="Study this move, then tap the board or press Next Move."
        onSaveNote={(text) => handleSaveNote(currentNode.id, currentLine.chapterIdx, text)}
      />
    ) : showRecallStrip ? (
      <div className="flex flex-col gap-2 min-h-0">
        {session.feedback && (
          <FeedbackBanner kind={session.feedback.kind} compact>
            {session.feedback.text}
          </FeedbackBanner>
        )}
        {currentNode.ply > 0 && (
          <MoveNoteCard
            node={currentNode}
            startFen={currentLine.startFen}
            editedComment={nodeEdits[currentNode.id]}
            variant="recall"
            editable={true}
            bodyMaxHeightClassName="max-h-[144px] sm:max-h-[175px] md:max-h-[24svh]"
            onSaveNote={(text) => handleSaveNote(currentNode.id, currentLine.chapterIdx, text)}
          />
        )}
      </div>
    ) : undefined;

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

  const lineProgressPct =
    currentLine.nodes.length > 0
      ? Math.round((session.stepIdx / currentLine.nodes.length) * 100)
      : 0;

  const visibleMoveNodes =
    session.phase === 'show'
      ? currentLine.nodes
      : currentLine.nodes.slice(0, Math.max(session.stepIdx, 0));

  const remainingRecallMoves =
    session.phase === 'recall' ? Math.max(0, currentLine.nodes.length - session.stepIdx) : 0;

  const sidePanel = (
    <Card
      padding="md"
      className="flex-1 min-h-0 flex flex-col justify-between gap-2.5"
    >
      {/* Desktop-only sidePanel tabs (Current Line | Chapters) */}
      <div
        role="tablist"
        aria-label="Learn panel view"
        className="hidden md:grid grid-cols-2 gap-1 rounded-xl border border-border bg-surface-subtle p-1 text-xs font-medium shrink-0"
      >
        <button
          type="button"
          role="tab"
          aria-selected={sideTab === 'line'}
          onClick={() => setSideTab('line')}
          className={`rounded-lg py-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
            sideTab === 'line'
              ? 'bg-accent text-accent-fg font-semibold'
              : 'text-fg-muted hover:text-fg'
          }`}
        >
          Current Line
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={sideTab === 'chapters'}
          onClick={() => setSideTab('chapters')}
          className={`rounded-lg py-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
            sideTab === 'chapters'
              ? 'bg-accent text-accent-fg font-semibold'
              : 'text-fg-muted hover:text-fg'
          }`}
        >
          Chapters ({courseIndex?.chapters.length ?? 0})
        </button>
      </div>

      {sideTab === 'chapters' ? (
        <div className="hidden md:flex md:flex-col md:flex-1 md:min-h-0">
          {renderChapterBrowser(true)}
        </div>
      ) : null}

      <div
        className={
          sideTab === 'chapters'
            ? 'md:hidden flex-1 min-h-0 flex flex-col justify-between gap-2.5'
            : 'min-h-0 flex-1 flex flex-col justify-between gap-2.5 overflow-y-auto'
        }
      >
        <div className="space-y-3">
          {/* Desktop-only phase & chapter summary */}
          <div className="hidden md:flex flex-wrap items-center justify-between gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                session.phase === 'show'
                  ? 'bg-sky-500/15 text-info-text'
                  : 'bg-accent/15 text-accent-text'
              }`}
            >
              {session.phase === 'show' ? (
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{session.phase === 'show' ? 'Phase 1: Study' : 'Phase 2: Recall'}</span>
            </span>
            {activeChapterProg && (
              <span className="text-xs text-fg-muted tabular-nums">
                {activeChapterProg.learned}/{activeChapterProg.total} learned
              </span>
            )}
          </div>

          {/* Line Progress Bar */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-fg-muted">
              <span>
                {session.phase === 'show'
                  ? 'Study moves — tap any move to inspect'
                  : 'Recall progress'}
              </span>
              <span className="tabular-nums font-medium">{lineProgressPct}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-control">
              <div
                className={`h-full transition-all duration-200 ${
                  session.phase === 'show' ? 'bg-sky-500' : 'bg-accent'
                }`}
                style={{ width: `${lineProgressPct}%` }}
              />
            </div>
          </div>

          {/* Interactive Move Strip */}
          <div className="flex flex-wrap items-center gap-1">
            {session.phase === 'show' && (
              <button
                type="button"
                onClick={() => session.jumpToShowStep(0)}
                className={`rounded-md px-2 py-0.5 text-xs font-medium transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
                  session.stepIdx === 0
                    ? 'bg-accent text-accent-fg'
                    : 'bg-surface-control text-fg-muted hover:text-fg'
                }`}
              >
                Start
              </button>
            )}

            {visibleMoveNodes.length === 0 && session.phase === 'recall' ? (
              <span className="text-xs text-fg-muted">Starting position</span>
            ) : (
              visibleMoveNodes.map((n, idx) => {
                const parentNode = idx === 0 ? currentLine.rootNode : currentLine.nodes[idx - 1]!;
                const mine = isUserTurn(parentNode.turn, currentItem.effectiveColor);
                const isActive = idx + 1 === session.stepIdx;
                const moveNum = Math.floor(idx / 2) + 1;
                const prefix = idx % 2 === 0 ? `${moveNum}.` : '';
                const hasNote =
                  (nodeEdits[n.id] !== undefined
                    ? nodeEdits[n.id]!.trim().length > 0
                    : n.comments.length > 0) || n.preComments.length > 0;

                if (session.phase === 'show') {
                  return (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => session.jumpToShowStep(idx + 1)}
                      className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-mono transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
                        isActive
                          ? 'bg-accent text-accent-fg font-semibold'
                          : mine
                            ? 'bg-accent/12 text-fg hover:bg-accent/20'
                            : 'text-fg-muted hover:bg-surface-control hover:text-fg'
                      }`}
                    >
                      <span>
                        {prefix}
                        {n.san}
                      </span>
                      {hasNote && (
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 rounded-full ${
                            isActive ? 'bg-current opacity-85' : 'bg-sky-400'
                          }`}
                        />
                      )}
                    </button>
                  );
                }

                return (
                  <span
                    key={n.id}
                    className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-xs font-mono ${
                      isActive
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

            {remainingRecallMoves > 0 && (
              <span className="px-1.5 text-xs text-fg-muted">
                ••• {remainingRecallMoves} left
              </span>
            )}
          </div>
        </div>

        <div className="pt-2.5 border-t border-border flex flex-wrap justify-between items-center gap-2 text-xs shrink-0">
          <Link
            to={`/viewer/${selectedCourseId}?chapterIdx=${currentLine.chapterIdx}&nodeId=${encodeURIComponent(currentNode.id)}`}
            className="text-fg-muted hover:text-accent-text transition-colors"
          >
            Open in Viewer →
          </Link>
          {session.saving && (
            <span className="text-accent-text font-medium">Saving progress...</span>
          )}
        </div>
      </div>
    </Card>
  );

  return (
    <>
      <TrainerLayout
        title="Learn"
        progressText={`Line ${session.queueIdx + 1}/${queue.length} · ${session.stepIdx}/${currentLine.nodes.length}`}
        headerContext={headerContext}
        statusBadge={statusBadge}
        syncStatus={<SyncStatusPill />}
        hideFeedbackOnDesktop={sideTab === 'chapters'}
        expandFeedbackOnDesktop={false}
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
          <div {...(session.phase === 'show' ? showSwipeHandlers : {})}>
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
              maxSizeClassName="max-w-[min(100%,50svh,460px)] sm:max-w-[min(100%,54svh,480px)] md:max-w-[min(100%,calc(100svh-10.5rem),560px)]"
              onMove={session.handleMove}
              onTapBoard={session.phase === 'show' ? session.handleShowNext : undefined}
            />
          </div>
        }
        feedbackStrip={feedbackStrip}
        actionBar={actionBar}
        sidePanel={sidePanel}
      />

      <BottomSheet
        open={chaptersSheetOpen}
        onClose={() => setChaptersSheetOpen(false)}
        title="Chapters & Variations"
      >
        {renderChapterBrowser(false, 'max-h-[60vh]')}
      </BottomSheet>
    </>
  );
}
