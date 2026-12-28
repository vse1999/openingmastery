import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Ban,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  GraduationCap,
  Lightbulb,
  ListTree,
  Repeat,
  RotateCcw,
} from 'lucide-react';
import { Rating } from 'ts-fsrs';
import { resolveChapterColor } from '@shared/colorDetect';
import {
  hasValidSelectedCourses,
  parseSingleCourseSelection,
} from '@shared/courseSelection';
import { scheduleCardReview } from '@shared/fsrs';
import {
  computeChapterAvgDepth,
  getChapterDisplayTitle,
  groupChaptersIntoSections,
} from '@shared/sections';
import {
  extractUserMovesForLine,
  isUserTurn,
  truncateLinesToDepth,
  type EnumeratedLine,
} from '@shared/training';
import type { CardRecord, CourseIndex, CourseSummary } from '@shared/types';
import { api } from '../api/client';
import { trainingOutbox } from '../api/outbox';
import { trainingWorkerClient } from '../workers/trainingWorkerClient';
import { ChapterNavigator, type ChapterNavigatorProgress } from '../components/ChapterNavigator';
import { ChessBoard } from '../components/ChessBoard';
import { CourseSelector } from '../components/CourseSelector';
import { MoveNoteCard } from '../components/MoveNoteCard';
import type { CommentLineStep } from '@shared/commentLines';
import { SyncStatusPill } from '../components/SyncStatusPill';
import { TrainerLayout } from '../components/TrainerLayout';
import {
  Badge,
  BottomSheet,
  Button,
  buttonClasses,
  EmptyState,
  FeedbackBanner,
  Kbd,
  Panel,
  PanelHeader,
  SegmentedControl,
  segmentedItemClasses,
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

type LearnLoadState =
  | { kind: 'loading_courses' }
  | { kind: 'loading_course' }
  | { kind: 'ready'; builtVersion: number }
  | { kind: 'error'; message: string };

function formatTurnColor(
  effectiveColor: 'white' | 'black' | 'both',
  nodeTurn: 'w' | 'b',
): string {
  if (effectiveColor === 'black') return 'Black';
  if (effectiveColor === 'white') return 'White';
  return nodeTurn === 'b' ? 'Black' : 'White';
}

export function LearnPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { settings } = useSettings();

  const { courseId: paramCourseId, hasSelection: urlHasCourse } =
    parseSingleCourseSelection(searchParams);
  const paramChapterIdx = searchParams.get('chapterIdx') ?? 'all';
  const paramNodeId = searchParams.get('nodeId');

  const [courses, setCourses] = useState<CourseSummary[]>([]);
  const [coursesLoaded, setCoursesLoaded] = useState(false);
  const [selectedCourseId, setSelectedCourseId] = useState<string>(paramCourseId);
  const [selectedChapterIdx, setSelectedChapterIdx] = useState<string>(paramChapterIdx);
  const [selectedLineId, setSelectedLineId] = useState<string>('auto');
  const [practiceLearned, setPracticeLearned] = useState(false);
  const [courseBundleVersion, setCourseBundleVersion] = useState(0);
  const [courseIndex, setCourseIndex] = useState<CourseIndex | null>(null);
  const [nodeEdits, setNodeEdits] = useState<Record<string, string>>({});
  const [chapterLinesMap, setChapterLinesMap] = useState<Map<number, EnumeratedLine[]>>(new Map());
  const [repertoireMap, setRepertoireMap] = useState<Map<string, Set<string>>>(new Map());
  const [learnedLineIds, setLearnedLineIds] = useState<Set<string>>(new Set());
  const [suspendedLineIds, setSuspendedLineIds] = useState<Set<string>>(new Set());
  const [learnMaxDepth, setLearnMaxDepth] = useState<number>(settings.learnMaxDepth ?? 0);
  const [learnOrder, setLearnOrder] = useState<'chapter' | 'shortest'>('chapter');
  const [lineActionPending, setLineActionPending] = useState(false);
  const [cardsMap, setCardsMap] = useState<Map<string, CardRecord>>(new Map());
  const [queue, setQueue] = useState<TrainingQueueItem[]>([]);
  const [loadState, setLoadState] = useState<LearnLoadState>({ kind: 'loading_courses' });
  const [sideTab, setSideTab] = useState<'line' | 'chapters'>('line');
  const [chaptersSheetOpen, setChaptersSheetOpen] = useState(false);
  const [commentPreview, setCommentPreview] = useState<{
    steps: CommentLineStep[];
    stepIndex: number;
  } | null>(null);

  const loadSeqRef = useRef(0);

  // Sync URL params when navigating from Viewer, selector, or back to /learn
  useEffect(() => {
    setSelectedCourseId(urlHasCourse ? paramCourseId : '');
    setSelectedLineId('auto');
    setPracticeLearned(false);
    setSelectedChapterIdx(paramChapterIdx);
  }, [paramCourseId, urlHasCourse, paramChapterIdx]);

  useEffect(() => {
    let cancelled = false;
    api
      .getCourses()
      .then((res) => {
        if (cancelled) return;
        setCourses(res.courses);
        setCoursesLoaded(true);
        setLoadState({ kind: 'ready', builtVersion: 0 });
      })
      .catch((err) => {
        if (cancelled) return;
        setCoursesLoaded(true);
        setLoadState({
          kind: 'error',
          message: err instanceof Error ? err.message : 'Failed to load courses',
        });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const hasValidSelection =
    urlHasCourse && hasValidSelectedCourses(courses, [selectedCourseId], false);

  const loadCourseData = useCallback(async () => {
    if (!coursesLoaded || !hasValidSelection || !selectedCourseId) {
      loadSeqRef.current += 1;
      setQueue([]);
      return;
    }
    const seq = ++loadSeqRef.current;
    setLoadState({ kind: 'loading_course' });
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
      const suspended = new Set(learnState.suspendedLineIds ?? []);
      setCourseIndex(idx);
      setNodeEdits(editsRes.nodeEdits);
      setLearnedLineIds(learned);
      setSuspendedLineIds(suspended);
      setCardsMap(new Map(learnState.cards.map((c) => [c.id, c])));
      setChapterLinesMap(prepared.chapterLines);
      setRepertoireMap(prepared.repertoireMap);
      setCourseBundleVersion((v) => v + 1);
    } catch (err) {
      if (loadSeqRef.current !== seq) return;
      setLoadState({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Failed to load course',
      });
    }
  }, [coursesLoaded, hasValidSelection, selectedCourseId]);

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

  useEffect(() => {
    setLearnMaxDepth(settings.learnMaxDepth ?? 0);
  }, [settings.learnMaxDepth]);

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
      const rawLines = chapterProgressMap.get(meta.idx)?.lines ?? [];

      if (selectedChapterIdx !== 'all' && selectedLineId !== 'auto') {
        const picked = rawLines.find((l) => l.lineId === selectedLineId);
        if (picked) {
          const [capped] = truncateLinesToDepth([picked], learnMaxDepth);
          if (capped) {
            candidates.push({
              courseId: selectedCourseId,
              line: capped,
              effectiveColor: effColor,
              startIndex: 0,
            });
          }
        }
        continue;
      }

      const activeLines = rawLines.filter((l) => !suspendedLineIds.has(l.lineId));
      const lines = truncateLinesToDepth(activeLines, learnMaxDepth);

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

    if (learnOrder === 'shortest' && candidates.length > 1) {
      const pinned =
        paramNodeId && candidates[0]?.line.nodes.some((n) => n.id === paramNodeId)
          ? candidates[0]
          : null;
      const rest = pinned ? candidates.slice(1) : candidates;
      rest.sort((a, b) => a.line.nodes.length - b.line.nodes.length);
      if (pinned) {
        candidates.splice(0, candidates.length, pinned, ...rest);
      }
    }

    const finalQueue =
      selectedChapterIdx !== 'all' && selectedLineId !== 'auto'
        ? candidates.slice(0, 1)
        : candidates.slice(0, Math.max(1, settings.newLinesPerDay));

    setQueue(finalQueue);
    setLoadState({ kind: 'ready', builtVersion: courseBundleVersion });
    // Intentionally exclude learnedLineIds/chapters/chapterProgressMap from rebuilding mid-session when finishing a line
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    courseBundleVersion,
    selectedCourseId,
    selectedChapterIdx,
    selectedLineId,
    practiceLearned,
    learnMaxDepth,
    learnOrder,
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
    setSearchParams({ courseId }, { replace: true });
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

  const error = loadState.kind === 'error' ? loadState.message : null;
  const builtBundleVersion = loadState.kind === 'ready' ? loadState.builtVersion : 0;
  const isLoadingPage =
    !coursesLoaded ||
    loadState.kind === 'loading_courses' ||
    loadState.kind === 'loading_course' ||
    (hasValidSelection && loadState.kind === 'ready' && courseBundleVersion !== loadState.builtVersion);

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
    paused: isLoadingPage || !hasValidSelection || Boolean(error),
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

  const handleMarkKnown = useCallback(async () => {
    if (!selectedCourseId || !session.currentLine || !session.currentItem || lineActionPending) return;
    const line = session.currentLine;
    const effectiveColor = session.currentItem.effectiveColor;
    const userMoves = extractUserMovesForLine(selectedCourseId, line, effectiveColor);
    const now = new Date();
    const updatedCards = userMoves.map((m) => {
      const existing = cardsMap.get(m.cardId);
      const { updatedCard, rating } = scheduleCardReview(
        existing,
        {
          id: m.cardId,
          courseId: selectedCourseId,
          fen: m.fenKey,
          uci: m.uci,
          san: m.san,
        },
        Rating.Easy,
        now,
        settings.desiredRetention,
      );
      return { ...updatedCard, rating };
    });

    setLineActionPending(true);
    try {
      await api.markLineKnown({
        courseId: selectedCourseId,
        chapterIdx: line.chapterIdx,
        lineId: line.lineId,
        cards: updatedCards,
      });
      setLearnedLineIds((prev) => new Set(prev).add(line.lineId));
      setSuspendedLineIds((prev) => {
        if (!prev.has(line.lineId)) return prev;
        const next = new Set(prev);
        next.delete(line.lineId);
        return next;
      });
      setCardsMap((prev) => {
        const next = new Map(prev);
        for (const c of updatedCards) next.set(c.id, c);
        return next;
      });
      setCourseBundleVersion((v) => v + 1);
    } catch (err) {
      setLoadState({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Failed to mark line as known',
      });
    } finally {
      setLineActionPending(false);
    }
  }, [
    selectedCourseId,
    session.currentLine,
    session.currentItem,
    lineActionPending,
    cardsMap,
    settings.desiredRetention,
  ]);

  const handleToggleSuspend = useCallback(
    async (suspend: boolean) => {
      if (!selectedCourseId || !session.currentLine || lineActionPending) return;
      const line = session.currentLine;
      setLineActionPending(true);
      try {
        await api.suspendLine({
          courseId: selectedCourseId,
          chapterIdx: line.chapterIdx,
          lineId: line.lineId,
          suspended: suspend,
        });
        setSuspendedLineIds((prev) => {
          const next = new Set(prev);
          if (suspend) next.add(line.lineId);
          else next.delete(line.lineId);
          return next;
        });
        setCourseBundleVersion((v) => v + 1);
      } catch (err) {
        setLoadState({
          kind: 'error',
          message: err instanceof Error ? err.message : 'Failed to update line suspension',
        });
      } finally {
        setLineActionPending(false);
      }
    },
    [selectedCourseId, session.currentLine, lineActionPending],
  );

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

  if (!coursesLoaded) {
    return <TrainerSkeleton label="Loading Learn mode..." />;
  }

  if (error) {
    return (
      <Panel emphasis="default" padding="lg" className="mx-auto max-w-lg text-center space-y-4">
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
      </Panel>
    );
  }

  if (courses.length === 0) {
    return (
      <div className="mx-auto max-w-lg py-6">
        <EmptyState
          icon={<GraduationCap className="h-6 w-6" aria-hidden="true" />}
          title="No courses imported yet"
          description="Import a PGN course from the library to start learning lines."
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
        mode="learn"
        courses={courses}
        onSelectCourse={(id) => setSearchParams({ courseId: id })}
      />
    );
  }

  if (isLoadingPage) {
    return <TrainerSkeleton label="Loading Learn mode..." />;
  }

  if (session.phase === 'done' || !session.currentItem || !session.currentLine || !session.currentNode) {
    return (
      <div className="om-enter mx-auto max-w-4xl space-y-6 style-console:space-y-3">
        <Panel emphasis="hero" padding="lg" className="text-center space-y-3">
          <CheckCircle2 className="mx-auto h-10 w-10 text-accent-text" aria-hidden="true" />
          <h1 className="om-display text-xl sm:text-2xl text-fg">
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
        </Panel>

        <Panel
          emphasis="default"
          padding="md"
          header={
            <PanelHeader
              title="Choose Next Chapter or Variation"
              actions={
                <Link to="/" className={buttonClasses({ variant: 'secondary', size: 'xs' })}>
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Library</span>
                </Link>
              }
            />
          }
        >
          {renderChapterBrowser(false, 'max-h-[45vh]')}
        </Panel>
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
      <Badge tone="info" size="sm">
        <Eye className="h-3 w-3" aria-hidden="true" />
        <span>Show</span>
      </Badge>
    ) : (
      <Badge tone={session.isUserNext ? 'accent' : 'neutral'} size="sm">
        <GraduationCap className="h-3 w-3" aria-hidden="true" />
        <span>{session.isUserNext ? `Your turn (${turnColor})` : 'Opponent...'}</span>
      </Badge>
    );

  const headerContext = (
    <div className="flex items-center justify-between gap-2 min-w-0 flex-1 rounded-control border border-border bg-surface-subtle/80 px-2.5 py-1 style-editorial:border-0 style-editorial:bg-transparent style-editorial:px-0">
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {courses.length > 1 && (
          <select
            aria-label="Select course"
            value={selectedCourseId}
            onChange={(e) => handleSelectCourse(e.target.value)}
            className="hidden lg:block max-w-[160px] rounded-control border border-border-strong bg-surface-control px-2 py-0.5 text-xs font-medium text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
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
          className="flex items-center gap-1.5 min-w-0 text-left rounded-chip px-1 py-0.5 hover:bg-surface-control transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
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
    : session.phase === 'recall' && session.isUserNext && !session.saving;

  // Single, non-duplicated note & feedback strip directly under the board on mobile,
  // and at the top of the right column beside the board on desktop
  const feedbackStrip =
    session.phase === 'show' ? (
      <MoveNoteCard
        node={currentNode}
        parentNode={currentParentNode}
        ancestors={currentAncestors}
        startFen={currentLine.startFen}
        editedComment={nodeEdits[currentNode.id]}
        activeFen={displayedBoardFen}
        variant="show"
        editable={true}
        embedded={true}
        bodyMaxHeightClassName="md:max-h-[28svh]"
        emptyMessage="Study this move, then tap the board or press Next Move."
        previewBanner={previewBanner}
        onSelectCommentLine={(p) =>
          setCommentPreview({ steps: p.steps, stepIndex: p.stepIndex })
        }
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
            parentNode={currentParentNode}
            ancestors={currentAncestors}
            startFen={currentLine.startFen}
            editedComment={nodeEdits[currentNode.id]}
            activeFen={displayedBoardFen}
            variant="recall"
            editable={true}
            embedded={true}
            bodyMaxHeightClassName="md:max-h-[24svh]"
            previewBanner={previewBanner}
            onSelectCommentLine={(p) =>
              setCommentPreview({ steps: p.steps, stepIndex: p.stepIndex })
            }
            onSaveNote={(text) => handleSaveNote(currentNode.id, currentLine.chapterIdx, text)}
          />
        )}
      </div>
    ) : undefined;

  const actionBar =
    session.phase === 'show' ? (
      <div className="flex items-center justify-center gap-1.5 sm:gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={session.stepIdx === 0}
          onClick={session.handleShowPrev}
          aria-label="Previous move"
          title="Previous move (←)"
          className="px-2 sm:px-3"
        >
          <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">Prev</span>
          <Kbd>←</Kbd>
        </Button>

        <Button
          variant="primary"
          size="sm"
          onClick={session.handleShowNext}
          title="Next move (→)"
          className="flex-1 sm:flex-initial whitespace-nowrap px-2.5 sm:px-3"
        >
          <span>
            {session.stepIdx < currentLine.nodes.length ? 'Next Move' : 'Start Recall'}
          </span>
          <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
          <Kbd>→</Kbd>
        </Button>

        {session.stepIdx < currentLine.nodes.length && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => session.startRecall('Recall phase: play your side!')}
            className="whitespace-nowrap px-2 sm:px-3"
          >
            <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Skip to Recall</span>
            <span className="sm:hidden">Recall</span>
          </Button>
        )}

        <Button
          variant="secondary"
          size="sm"
          disabled={!session.hasNextLine}
          onClick={session.advanceToNextLine}
          aria-label="Next line"
          title="Next variation (N)"
          className="whitespace-nowrap px-2 sm:px-3"
        >
          <span className="sm:hidden">Next</span>
          <span className="hidden sm:inline">Next Line</span>
          <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
          <Kbd>N</Kbd>
        </Button>

        <Button
          variant="secondary"
          size="icon"
          onClick={session.toggleBoardFlip}
          aria-label="Flip board"
          title="Flip board (F)"
          className="shrink-0"
        >
          <Repeat className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
    ) : (
      <div className="flex items-center justify-center gap-1.5 sm:gap-2">
        <Button
          variant="warn"
          size="sm"
          disabled={!session.isUserNext || session.saving}
          onClick={session.handleHint}
          title="Highlight the piece to move (H)"
          className="px-2 sm:px-3"
        >
          <Lightbulb className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Hint</span>
          <Kbd>H</Kbd>
        </Button>

        <Button
          variant="secondary"
          size="sm"
          onClick={session.returnToShow}
          className="flex-1 sm:flex-initial whitespace-nowrap px-2 sm:px-3"
        >
          <Eye className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">Review Line (Show)</span>
          <span className="sm:hidden">Show</span>
        </Button>

        <Button
          variant="secondary"
          size="sm"
          disabled={!session.hasNextLine}
          onClick={session.advanceToNextLine}
          aria-label="Next line"
          title="Next variation (N)"
          className="whitespace-nowrap px-2 sm:px-3"
        >
          <span className="sm:hidden">Next</span>
          <span className="hidden sm:inline">Next Line</span>
          <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
          <Kbd>N</Kbd>
        </Button>

        <Button
          variant="secondary"
          size="icon"
          onClick={session.toggleBoardFlip}
          aria-label="Flip board"
          title="Flip board (F)"
          className="shrink-0"
        >
          <Repeat className="h-4 w-4" aria-hidden="true" />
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

  const learnOptionsControls = (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-[11px] text-fg-muted">
          <span>Depth</span>
          <select
            aria-label="Max learn depth"
            value={learnMaxDepth}
            onChange={(e) => setLearnMaxDepth(Number(e.target.value))}
            className="rounded-control border border-border-strong bg-surface-control px-1.5 py-0.5 [@media(pointer:coarse)]:py-1.5 text-[11px] text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
          >
            <option value={0}>Full</option>
            <option value={5}>5 moves</option>
            <option value={8}>8 moves</option>
            <option value={10}>10 moves</option>
            <option value={12}>12 moves</option>
          </select>
        </label>

        <label className="flex items-center gap-1.5 text-[11px] text-fg-muted">
          <span>Order</span>
          <select
            aria-label="Learn order"
            value={learnOrder}
            onChange={(e) => setLearnOrder(e.target.value as 'chapter' | 'shortest')}
            className="rounded-control border border-border-strong bg-surface-control px-1.5 py-0.5 [@media(pointer:coarse)]:py-1.5 text-[11px] text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
          >
            <option value="chapter">Chapter</option>
            <option value="shortest">Shortest first</option>
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          variant="secondary"
          size="xs"
          disabled={lineActionPending}
          onClick={() => void handleMarkKnown()}
          title="Mark this line as already known (schedules Easy)"
        >
          <Check className="h-3 w-3" aria-hidden="true" />
          <span>Already Known</span>
        </Button>
        <Button
          variant="ghost"
          size="xs"
          disabled={lineActionPending}
          onClick={() => void handleToggleSuspend(!suspendedLineIds.has(currentLine.lineId))}
          title={
            suspendedLineIds.has(currentLine.lineId)
              ? 'Unsuspend this line'
              : 'Suspend this line from Learn & Review'
          }
        >
          <Ban className="h-3 w-3" aria-hidden="true" />
          <span>{suspendedLineIds.has(currentLine.lineId) ? 'Unsuspend' : 'Suspend'}</span>
        </Button>
      </div>

      <Link
        to={`/viewer/${selectedCourseId}?chapterIdx=${currentLine.chapterIdx}&nodeId=${encodeURIComponent(currentNode.id)}`}
        className="inline-block text-accent-text hover:underline"
      >
        Open in Viewer →
      </Link>
    </div>
  );

  const sidePanel = (
    <div className="flex-1 min-h-0 flex flex-col justify-between gap-2.5 p-3.5 style-editorial:px-0 style-console:p-2.5">
      {/* Desktop-only sidePanel tabs (Current Line | Chapters) */}
      <SegmentedControl
        role="tablist"
        aria-label="Learn panel view"
        fullWidth
        className="hidden md:grid grid-cols-2 shrink-0"
      >
        <button
          type="button"
          role="tab"
          aria-selected={sideTab === 'line'}
          onClick={() => setSideTab('line')}
          className={segmentedItemClasses(sideTab === 'line')}
        >
          Current Line
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={sideTab === 'chapters'}
          onClick={() => setSideTab('chapters')}
          className={segmentedItemClasses(sideTab === 'chapters')}
        >
          Chapters ({courseIndex?.chapters.length ?? 0})
        </button>
      </SegmentedControl>

      {sideTab === 'chapters' ? (
        <div className="hidden md:flex md:flex-col md:flex-1 md:min-h-0">
          {renderChapterBrowser(true)}
        </div>
      ) : null}

      <div
        className={
          sideTab === 'chapters'
            ? 'md:hidden flex-1 min-h-0 flex flex-col justify-between gap-2.5'
            : 'min-h-0 flex-1 flex flex-col justify-between gap-2.5 md:overflow-y-auto'
        }
      >
        <div className="space-y-3">
          {/* Line stepper */}
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-fg-muted tabular-nums style-console:om-mono">
              Line {session.queueIdx + 1} / {queue.length}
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

          {/* Desktop-only phase & chapter summary */}
          <div className="hidden md:flex flex-wrap items-center justify-between gap-2">
            <Badge tone={session.phase === 'show' ? 'info' : 'accent'} size="sm">
              {session.phase === 'show' ? (
                <Eye className="h-3 w-3" aria-hidden="true" />
              ) : (
                <GraduationCap className="h-3 w-3" aria-hidden="true" />
              )}
              <span>{session.phase === 'show' ? 'Phase 1: Study' : 'Phase 2: Recall'}</span>
            </Badge>
            {activeChapterProg && (
              <span className="text-xs text-fg-muted tabular-nums style-console:om-mono">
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
              <span className="tabular-nums font-medium style-console:om-mono">
                {lineProgressPct}%
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full style-editorial:rounded-none style-console:rounded-none style-arena:rounded-none bg-surface-control">
              <div
                className={`h-full transition-[width] duration-200 ${
                  session.phase === 'show' ? 'bg-info-text' : 'bg-accent'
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
                className={`rounded-chip px-2 py-0.5 text-xs font-medium transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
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
                      className={`inline-flex items-center gap-1 rounded-chip px-1.5 py-0.5 text-xs om-mono transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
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
                            isActive ? 'bg-current opacity-85' : 'bg-info-text'
                          }`}
                        />
                      )}
                    </button>
                  );
                }

                return (
                  <span
                    key={n.id}
                    className={`inline-flex items-center rounded-chip px-1.5 py-0.5 text-xs om-mono ${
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

        <div className="hidden md:block pt-2.5 border-t border-border space-y-2 text-xs shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-fg-muted">
              <span>Depth</span>
              <select
                aria-label="Max learn depth"
                value={learnMaxDepth}
                onChange={(e) => setLearnMaxDepth(Number(e.target.value))}
                className="rounded-control border border-border-strong bg-surface-control px-1.5 py-0.5 text-[11px] text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <option value={0}>Full</option>
                <option value={5}>5 moves</option>
                <option value={8}>8 moves</option>
                <option value={10}>10 moves</option>
                <option value={12}>12 moves</option>
              </select>
            </label>

            <label className="flex items-center gap-1.5 text-[11px] text-fg-muted">
              <span>Order</span>
              <select
                aria-label="Learn order"
                value={learnOrder}
                onChange={(e) => setLearnOrder(e.target.value as 'chapter' | 'shortest')}
                className="rounded-control border border-border-strong bg-surface-control px-1.5 py-0.5 text-[11px] text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <option value="chapter">Chapter</option>
                <option value="shortest">Shortest first</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap justify-between items-center gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                variant="secondary"
                size="xs"
                disabled={lineActionPending}
                onClick={() => void handleMarkKnown()}
                title="Mark this line as already known (schedules Easy)"
              >
                <Check className="h-3 w-3" aria-hidden="true" />
                <span>Already Known</span>
              </Button>
              <Button
                variant="ghost"
                size="xs"
                disabled={lineActionPending}
                onClick={() => void handleToggleSuspend(!suspendedLineIds.has(currentLine.lineId))}
                title={
                  suspendedLineIds.has(currentLine.lineId)
                    ? 'Unsuspend this line'
                    : 'Suspend this line from Learn & Review'
                }
              >
                <Ban className="h-3 w-3" aria-hidden="true" />
                <span>{suspendedLineIds.has(currentLine.lineId) ? 'Unsuspend' : 'Suspend'}</span>
              </Button>
            </div>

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
      </div>
    </div>
  );

  return (
    <>
      <TrainerLayout
        title="Learn"
        progressText={`Line ${session.queueIdx + 1}/${queue.length} · ${session.stepIdx}/${currentLine.nodes.length}`}
        progressPct={Math.round(
          ((session.queueIdx + session.stepIdx / Math.max(1, currentLine.nodes.length)) /
            Math.max(1, queue.length)) *
            100,
        )}
        headerContext={headerContext}
        statusBadge={statusBadge}
        syncStatus={<SyncStatusPill />}
        filterTriggerLabel="Options"
        filterContent={learnOptionsControls}
        desktopFilters={<span className="hidden" />}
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
              fen={displayedBoardFen}
              orientation={session.orientation}
              interactive={displayedBoardInteractive}
              lastMove={displayedBoardLastMove}
              arrows={previewStep ? [] : session.arrows}
              highlights={previewStep ? [] : session.highlights}
              hintSquare={previewStep ? null : session.hintSquare}
              wrongFlashKey={session.wrongFlashKey}
              snapbackKey={session.snapbackKey}
              maxSizeClassName="max-w-full"
              onMove={session.handleMove}
              onTapBoard={
                !previewStep && session.phase === 'show' ? session.handleShowNext : undefined
              }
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
