import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Lightbulb,
  ListTree,
  Repeat,
  RotateCcw,
  Shuffle,
  Swords,
} from 'lucide-react';
import type { CommentLineStep } from '@shared/commentLines';
import {
  hasValidSelectedCourses,
  parseSingleCourseSelection,
} from '@shared/courseSelection';
import {
  buildDrillQueue,
  countDrillLinesByScope,
  type DrillOrder,
  type DrillQueueItem,
  type DrillScopeFilter,
} from '@shared/drill';
import {
  computeChapterAvgDepth,
  formatMoveAtPly,
  getChapterDisplayTitle,
  groupChaptersIntoSections,
} from '@shared/sections';
import { isUserTurn, type EnumeratedLine } from '@shared/training';
import type { CardRecord, CourseIndex, CourseSummary } from '@shared/types';
import { api } from '../api/client';
import { trainingWorkerClient } from '../workers/trainingWorkerClient';
import { ChapterNavigator, type ChapterNavigatorProgress } from '../components/ChapterNavigator';
import { ChessBoard } from '../components/ChessBoard';
import { CourseSelector } from '../components/CourseSelector';
import { MoveNoteCard } from '../components/MoveNoteCard';
import { TrainerLayout } from '../components/TrainerLayout';
import {
  Badge,
  BottomSheet,
  Button,
  buttonClasses,
  DataList,
  DataRow,
  EmptyState,
  FeedbackBanner,
  Kbd,
  PageHeader,
  Panel,
  PanelHeader,
  Section,
  SegmentedControl,
  segmentedItemClasses,
  Select,
  Stat,
  StatBand,
  TrainerSkeleton,
} from '../components/ui';
import { useTrainingSession, clearPersistedSession } from '../hooks/useTrainingSession';

const EMPTY_CARDS_MAP = new Map<string, CardRecord>();
const AUTO_ADVANCE_STORAGE_KEY = 'om_drill_auto_advance';

function readStoredAutoAdvance(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(AUTO_ADVANCE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeStoredAutoAdvance(enabled: boolean): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(AUTO_ADVANCE_STORAGE_KEY, enabled ? '1' : '0');
    }
  } catch {
    // Ignore storage errors (private mode / quota)
  }
}

function parseScopeParam(raw: string | null): DrillScopeFilter {
  if (raw === 'learned' || raw === 'unlearned' || raw === 'all') return raw;
  return 'all';
}

function formatTurnColor(
  effectiveColor: 'white' | 'black' | 'both',
  nodeTurn: 'w' | 'b',
): string {
  if (effectiveColor === 'black') return 'Black';
  if (effectiveColor === 'white') return 'White';
  return nodeTurn === 'b' ? 'Black' : 'White';
}

export function DrillPage() {
  const [searchParams, setSearchParams] = useSearchParams();

  const { courseId: paramCourseId, hasSelection: urlHasCourse } =
    parseSingleCourseSelection(searchParams);
  const paramChapterIdx = searchParams.get('chapterIdx') ?? 'all';
  const paramLineId = searchParams.get('lineId') ?? 'auto';
  const paramNodeId = searchParams.get('nodeId');
  const paramScope = parseScopeParam(searchParams.get('scope'));

  const [courses, setCourses] = useState<CourseSummary[]>([]);
  const [coursesLoaded, setCoursesLoaded] = useState(false);
  const [selectedCourseId, setSelectedCourseId] = useState<string>(paramCourseId);
  const [selectedChapterIdx, setSelectedChapterIdx] = useState<string>(paramChapterIdx);
  const [selectedLineId, setSelectedLineId] = useState<string>(paramLineId);
  const [activePinnedNodeId, setActivePinnedNodeId] = useState<string | null>(paramNodeId);
  const [scopeFilter, setScopeFilter] = useState<DrillScopeFilter>(paramScope);
  const [drillOrder, setDrillOrder] = useState<DrillOrder>('chapter');
  const [shuffleNonce, setShuffleNonce] = useState(0);
  const [drillMaxDepth, setDrillMaxDepth] = useState<number>(0);
  const [autoAdvance, setAutoAdvance] = useState<boolean>(readStoredAutoAdvance);
  const [blitzSeconds, setBlitzSeconds] = useState<0 | 5 | 10 | 15>(0);
  const [timeLeftSec, setTimeLeftSec] = useState<number>(0);
  const [customMissedQueue, setCustomMissedQueue] = useState<DrillQueueItem[] | null>(null);
  const [drillRunVersion, setDrillRunVersion] = useState(0);

  const [courseBundleVersion, setCourseBundleVersion] = useState(0);
  const [courseIndex, setCourseIndex] = useState<CourseIndex | null>(null);
  const [nodeEdits, setNodeEdits] = useState<Record<string, string>>({});
  const [chapterLinesMap, setChapterLinesMap] = useState<Map<number, EnumeratedLine[]>>(new Map());
  const [repertoireMap, setRepertoireMap] = useState<Map<string, Set<string>>>(new Map());
  const [learnedLineIds, setLearnedLineIds] = useState<Set<string>>(new Set());

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sideTab, setSideTab] = useState<'line' | 'chapters'>('line');
  const [chaptersSheetOpen, setChaptersSheetOpen] = useState(false);
  const [commentPreview, setCommentPreview] = useState<{
    steps: CommentLineStep[];
    stepIndex: number;
  } | null>(null);

  const loadSeqRef = useRef(0);

  // Sync URL params when navigating from Library, Viewer, Scanner, or back to /drill
  useEffect(() => {
    setSelectedCourseId(urlHasCourse ? paramCourseId : '');
    setSelectedChapterIdx(paramChapterIdx);
    setSelectedLineId(paramLineId);
    setActivePinnedNodeId(paramNodeId);
    setScopeFilter(paramScope);
    setCustomMissedQueue(null);
  }, [paramCourseId, urlHasCourse, paramChapterIdx, paramLineId, paramNodeId, paramScope]);

  useEffect(() => {
    let cancelled = false;
    api
      .getCourses()
      .then((res) => {
        if (cancelled) return;
        setCourses(res.courses);
        setCoursesLoaded(true);
        setLoading(false);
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
    urlHasCourse && hasValidSelectedCourses(courses, [selectedCourseId], false);

  const loadCourseData = useCallback(async () => {
    if (!coursesLoaded || !hasValidSelection || !selectedCourseId) {
      loadSeqRef.current += 1;
      setLoading(false);
      return;
    }
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    setCustomMissedQueue(null);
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

      setCourseIndex(idx);
      setNodeEdits(editsRes.nodeEdits);
      setLearnedLineIds(new Set(learnState.learnedLineIds));
      setChapterLinesMap(prepared.chapterLines);
      setRepertoireMap(prepared.repertoireMap);
      setCourseBundleVersion((v) => v + 1);
      setLoading(false);
    } catch (err) {
      if (loadSeqRef.current !== seq) return;
      setError(err instanceof Error ? err.message : 'Failed to load course');
      setLoading(false);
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

  const scopeCounts = useMemo(() => {
    if (!courseIndex) return { all: 0, learned: 0, unlearned: 0 };
    return countDrillLinesByScope(
      courseIndex.color,
      courseIndex.chapters,
      chapterLinesMap,
      learnedLineIds,
      selectedChapterIdx === 'all' ? 'all' : Number(selectedChapterIdx),
      drillMaxDepth,
    );
  }, [courseIndex, chapterLinesMap, learnedLineIds, selectedChapterIdx, drillMaxDepth]);

  const builtQueue = useMemo(() => {
    if (!courseIndex || !selectedCourseId || courseBundleVersion === 0) return [];
    // Reference shuffleNonce so reshuffling rebuilds the randomized order
    void shuffleNonce;
    return buildDrillQueue({
      courseId: selectedCourseId,
      courseColor: courseIndex.color,
      chapters: courseIndex.chapters,
      chapterLinesMap,
      learnedLineIds,
      selectedChapterIdx: selectedChapterIdx === 'all' ? 'all' : Number(selectedChapterIdx),
      selectedLineId,
      scopeFilter,
      order: drillOrder,
      maxDepth: drillMaxDepth,
      pinnedNodeId: activePinnedNodeId,
    });
  }, [
    courseBundleVersion,
    courseIndex,
    selectedCourseId,
    chapterLinesMap,
    learnedLineIds,
    selectedChapterIdx,
    selectedLineId,
    scopeFilter,
    drillOrder,
    shuffleNonce,
    drillMaxDepth,
    activePinnedNodeId,
  ]);

  const activeQueue = customMissedQueue ?? builtQueue;

  const getRepertoireMap = useCallback(() => repertoireMap, [repertoireMap]);

  const isLoadingPage = loading || !coursesLoaded;

  const sessionStorageKey =
    selectedCourseId && drillOrder !== 'shuffled' && !customMissedQueue
      ? `om_session_drill_${selectedCourseId}_${selectedChapterIdx}_${scopeFilter}`
      : undefined;

  const session = useTrainingSession({
    mode: 'drill',
    queue: activeQueue,
    sessionKey: `${courseBundleVersion}:${selectedChapterIdx}:${selectedLineId}:${scopeFilter}:${drillOrder}:${shuffleNonce}:${drillMaxDepth}:${customMissedQueue ? 'missed' : 'all'}:${drillRunVersion}`,
    cardsMap: EMPTY_CARDS_MAP,
    getRepertoireMap,
    sessionStorageKey,
    autoAdvanceDrill: autoAdvance,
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
  }, [
    blitzSeconds,
    session.phase,
    session.isUserNext,
    session.stepIdx,
    session.queueIdx,
    session.saving,
    handleHint,
  ]);

  const handleToggleAutoAdvance = (next: boolean) => {
    setAutoAdvance(next);
    writeStoredAutoAdvance(next);
  };

  const handleSelectCourse = (courseId: string) => {
    setSelectedCourseId(courseId);
    setSelectedChapterIdx('all');
    setSelectedLineId('auto');
    setActivePinnedNodeId(null);
    setCustomMissedQueue(null);
    setSearchParams({ courseId }, { replace: true });
  };

  const handleSelectChapterFromNav = (idx: number | 'all') => {
    setSelectedChapterIdx(idx === 'all' ? 'all' : String(idx));
    setSelectedLineId('auto');
    setActivePinnedNodeId(null);
    setCustomMissedQueue(null);
    setChaptersSheetOpen(false);
    setSideTab('line');
  };

  const handleSelectLineFromNav = (chapterIdx: number, lineId: string) => {
    setSelectedChapterIdx(String(chapterIdx));
    setSelectedLineId(lineId);
    setActivePinnedNodeId(null);
    setCustomMissedQueue(null);
    setChaptersSheetOpen(false);
    setSideTab('line');
  };

  const handleScopeChange = (nextScope: DrillScopeFilter) => {
    setScopeFilter(nextScope);
    setSelectedLineId('auto');
    setActivePinnedNodeId(null);
    setCustomMissedQueue(null);
  };

  const handleOrderChange = (nextOrder: DrillOrder) => {
    setDrillOrder(nextOrder);
    setActivePinnedNodeId(null);
    setCustomMissedQueue(null);
    if (nextOrder === 'shuffled') {
      setShuffleNonce((n) => n + 1);
    }
  };

  const handleDepthChange = (nextDepth: number) => {
    setDrillMaxDepth(nextDepth);
    setCustomMissedQueue(null);
  };

  const handleDrillAgain = useCallback(() => {
    if (sessionStorageKey) {
      clearPersistedSession(sessionStorageKey);
    }
    setCustomMissedQueue(null);
    setDrillRunVersion((v) => v + 1);
  }, [sessionStorageKey]);

  const handleShuffleAndDrillAgain = useCallback(() => {
    if (sessionStorageKey) {
      clearPersistedSession(sessionStorageKey);
    }
    setCustomMissedQueue(null);
    setActivePinnedNodeId(null);
    setDrillOrder('shuffled');
    setShuffleNonce((n) => n + 1);
    setDrillRunVersion((v) => v + 1);
  }, [sessionStorageKey]);

  const handleDrillMissedLines = useCallback(() => {
    if (session.missedMoves.length === 0) return;
    const missedNodeIds = new Set(session.missedMoves.map((m) => m.nodeId));
    const missedLines = activeQueue.filter((item) =>
      item.line.nodes.some((n) => missedNodeIds.has(n.id)),
    );
    if (missedLines.length === 0) return;
    setCustomMissedQueue(missedLines);
    setDrillRunVersion((v) => v + 1);
  }, [session.missedMoves, activeQueue]);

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
    return <TrainerSkeleton label="Loading Drill mode..." />;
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
          icon={<Swords className="h-6 w-6" aria-hidden="true" />}
          title="No courses imported yet"
          description="Import a PGN course from the library to start drilling lines."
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
        mode="drill"
        courses={courses}
        onSelectCourse={(id) => setSearchParams({ courseId: id })}
      />
    );
  }

  if (isLoadingPage) {
    return <TrainerSkeleton label="Loading Drill mode..." />;
  }

  if (activeQueue.length === 0) {
    const emptyTitle =
      scopeFilter === 'learned'
        ? 'No learned lines to drill here'
        : scopeFilter === 'unlearned'
          ? 'No unlearned lines in this selection'
          : 'No playable lines found';
    const emptyDesc =
      scopeFilter !== 'all'
        ? 'Switch the filter to All lines or choose another chapter below.'
        : 'This selection has no playable moves for your side. Choose another chapter or course below.';

    return (
      <div className="om-enter mx-auto max-w-4xl space-y-6 style-console:space-y-3">
        <PageHeader
          title="Drill"
          description="Pure practice across your lines — FSRS schedules and learned status are never modified."
          actions={
            <Link to="/" className={buttonClasses({ variant: 'secondary', size: 'xs' })}>
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Library</span>
            </Link>
          }
        />

        <EmptyState
          icon={<Swords className="h-6 w-6 text-accent-text" aria-hidden="true" />}
          title={emptyTitle}
          description={emptyDesc}
          action={
            <>
              {scopeFilter !== 'all' && (
                <Button variant="primary" onClick={() => handleScopeChange('all')}>
                  Show All Lines ({scopeCounts.all})
                </Button>
              )}
              <Link to="/" className={buttonClasses({ variant: 'secondary' })}>
                Back to Library
              </Link>
            </>
          }
        />

        <Panel
          emphasis="default"
          padding="md"
          header={<PanelHeader title="Choose Chapter or Variation" />}
        >
          {renderChapterBrowser(false, 'max-h-[45vh]')}
        </Panel>
      </div>
    );
  }

  if (
    session.phase === 'done' ||
    !session.currentItem ||
    !session.currentLine ||
    !session.currentNode
  ) {
    const accuracyPct =
      session.sessionReviewed > 0
        ? Math.round((session.sessionCorrectFirstTry / session.sessionReviewed) * 100)
        : 100;

    return (
      <div className="om-enter mx-auto max-w-4xl space-y-6 style-console:space-y-3">
        <PageHeader
          title="Drill Complete"
          description="Pure practice — FSRS schedules and learned status were not modified."
          actions={
            <Link to="/" className={buttonClasses({ variant: 'secondary', size: 'xs' })}>
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Library</span>
            </Link>
          }
        />

        <Panel emphasis="hero" padding="lg" className="space-y-5">
          <div className="flex items-center gap-3">
            <CheckCircle2 className="h-8 w-8 shrink-0 text-accent-text" aria-hidden="true" />
            <div>
              <h2 className="om-display text-xl text-fg">Drill Session Summary</h2>
              <p className="text-sm text-fg-secondary">
                Drilled <strong className="text-fg">{activeQueue.length}</strong>{' '}
                {activeQueue.length === 1 ? 'line' : 'lines'} ·{' '}
                <strong className="text-fg">{session.sessionReviewed}</strong> moves · Accuracy:{' '}
                <strong className="text-fg">{accuracyPct}%</strong>
              </p>
            </div>
          </div>

          <StatBand
            columns={session.sessionHintsUsed > 0 ? 4 : 3}
            className="border-0 bg-transparent shadow-none"
          >
            <Stat label="Moves Drilled" value={session.sessionReviewed} />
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
              <Button variant="warn" onClick={handleDrillMissedLines}>
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                <span>Drill Missed Lines Only</span>
              </Button>
            )}
            <Button variant="secondary" onClick={handleShuffleAndDrillAgain}>
              <Shuffle className="h-4 w-4" aria-hidden="true" />
              <span>Shuffle &amp; Drill Again</span>
            </Button>
            <Button variant="primary" onClick={handleDrillAgain}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              <span>Drill Again</span>
            </Button>
            <Link to="/" className={buttonClasses({ variant: 'secondary' })}>
              Back to Library
            </Link>
          </div>
        </Panel>

        {session.missedMoves.length > 0 && (
          <Section index="01" title={`Moves Missed (${session.missedMoves.length})`}>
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

        <Panel
          emphasis="default"
          padding="md"
          header={<PanelHeader title="Choose Next Chapter or Variation" />}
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
          <Swords className="h-3 w-3" aria-hidden="true" />
          <span>{session.isUserNext ? `Your turn (${turnColor})` : 'Opponent...'}</span>
        </Badge>
        {blitzSeconds > 0 && session.isUserNext && (
          <Badge tone={timeLeftSec <= 3 ? 'danger' : 'warn'} size="sm">
            <Clock className="h-3 w-3" aria-hidden="true" />
            <span className="tabular-nums">{timeLeftSec}s</span>
          </Badge>
        )}
      </div>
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

  const hasRecallNote =
    currentNode.ply > 0 &&
    Boolean(
      (nodeEdits[currentNode.id] !== undefined
        ? nodeEdits[currentNode.id]!.trim()
        : currentNode.comments.join(' ').trim()) ||
        (nodeEdits[currentNode.id] === undefined && currentNode.preComments.join(' ').trim()),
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
    : session.phase === 'recall' && session.isUserNext && !session.saving;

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
          editedComment={nodeEdits[currentNode.id]}
          activeFen={displayedBoardFen}
          variant="recall"
          editable={false}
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
          title="Replay this line from the start (R)"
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
          title={session.hasNextLine ? 'Continue to next line (Enter)' : 'Finish drill (Enter)'}
          className="flex-1 sm:flex-initial"
        >
          <span>{session.hasNextLine ? 'Next Line' : 'Finish Drill'}</span>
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
      <div className="flex items-center justify-center gap-2">
        <Button
          variant="warn"
          size="sm"
          disabled={!session.isUserNext || session.saving}
          onClick={session.handleHint}
          title="Highlight the piece to move (H)"
          className="flex-1 sm:flex-initial"
        >
          <Lightbulb className="h-4 w-4" aria-hidden="true" />
          <span>Hint</span>
          <Kbd>H</Kbd>
        </Button>

        <Button
          variant="secondary"
          size="sm"
          onClick={session.replayCurrentLine}
          title="Restart current line"
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">Restart</span>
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
          size="icon"
          onClick={session.toggleBoardFlip}
          aria-label="Flip board"
          title="Flip board (F)"
        >
          <Repeat className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
    );

  const lineProgressPct =
    currentLine.nodes.length > 0
      ? Math.round((session.stepIdx / currentLine.nodes.length) * 100)
      : 0;
  const playedNodes = currentLine.nodes.slice(0, session.stepIdx);
  const remainingCount = Math.max(0, currentLine.nodes.length - session.stepIdx);

  const drillOptionsControls = (
    <div className="space-y-3 text-xs">
      <div className="space-y-1">
        <span className="text-[11px] font-medium text-fg-muted">Lines</span>
        <SegmentedControl role="group" aria-label="Filter lines to drill" fullWidth>
          <button
            type="button"
            onClick={() => handleScopeChange('all')}
            className={segmentedItemClasses(scopeFilter === 'all', 'text-[11px] px-1.5 py-1.5')}
          >
            All ({scopeCounts.all})
          </button>
          <button
            type="button"
            onClick={() => handleScopeChange('learned')}
            className={segmentedItemClasses(scopeFilter === 'learned', 'text-[11px] px-1.5 py-1.5')}
          >
            Learned ({scopeCounts.learned})
          </button>
          <button
            type="button"
            onClick={() => handleScopeChange('unlearned')}
            className={segmentedItemClasses(scopeFilter === 'unlearned', 'text-[11px] px-1.5 py-1.5')}
          >
            Unlearned ({scopeCounts.unlearned})
          </button>
        </SegmentedControl>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-[11px] text-fg-muted">
          <span>Order</span>
          <select
            aria-label="Drill order"
            value={drillOrder}
            onChange={(e) => handleOrderChange(e.target.value as DrillOrder)}
            className="rounded-control border border-border-strong bg-surface-control px-1.5 py-1.5 text-[11px] text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
          >
            <option value="chapter">In order</option>
            <option value="shuffled">Shuffled</option>
            <option value="shortest">Shortest</option>
          </select>
        </label>

        {drillOrder === 'shuffled' && (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              setCustomMissedQueue(null);
              setShuffleNonce((n) => n + 1);
            }}
          >
            <Shuffle className="h-3 w-3" aria-hidden="true" />
            <span>Reshuffle</span>
          </Button>
        )}

        <label className="flex items-center gap-1.5 text-[11px] text-fg-muted">
          <span>Depth</span>
          <select
            aria-label="Max drill depth"
            value={drillMaxDepth}
            onChange={(e) => handleDepthChange(Number(e.target.value))}
            className="rounded-control border border-border-strong bg-surface-control px-1.5 py-1.5 text-[11px] text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
          >
            <option value={0}>Full</option>
            <option value={5}>5 moves</option>
            <option value={8}>8 moves</option>
            <option value={10}>10 moves</option>
            <option value={12}>12 moves</option>
          </select>
        </label>

        <label className="flex items-center gap-1.5 text-[11px] text-fg-muted">
          <Clock className="h-3 w-3" aria-hidden="true" />
          <span>Blitz</span>
          <select
            aria-label="Blitz timer"
            value={blitzSeconds}
            onChange={(e) => setBlitzSeconds(Number(e.target.value) as 0 | 5 | 10 | 15)}
            className="rounded-control border border-border-strong bg-surface-control px-1.5 py-1.5 text-[11px] text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
          >
            <option value={0}>Off</option>
            <option value={5}>5s</option>
            <option value={10}>10s</option>
            <option value={15}>15s</option>
          </select>
        </label>
      </div>

      <label className="flex items-center gap-2 text-xs text-fg-secondary cursor-pointer select-none">
        <input
          type="checkbox"
          checked={autoAdvance}
          onChange={(e) => handleToggleAutoAdvance(e.target.checked)}
          className="h-4 w-4 rounded border-border-strong accent-accent"
        />
        <span>Auto-advance to next line</span>
      </label>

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
        aria-label="Drill panel view"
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
          {/* Queue position & stepper */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-medium text-fg-muted tabular-nums style-console:om-mono">
                Line {session.queueIdx + 1} / {activeQueue.length}
              </span>
              {customMissedQueue && (
                <Badge tone="warn" size="xs">
                  Missed Lines
                </Badge>
              )}
            </div>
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
                title="Next line"
                className="min-h-0 px-1.5 py-0.5"
              >
                <span>Next</span>
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>

          <div className="hidden md:block">
            <h2 className="om-display text-sm text-fg style-editorial:text-base">
              {displayChapterTitle}
            </h2>
          </div>

          {/* Line Progress Bar */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-fg-muted">
              <span>
                Move {session.stepIdx} / {currentLine.nodes.length}
              </span>
              <span className="tabular-nums font-medium style-console:om-mono">
                {lineProgressPct}%
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full style-editorial:rounded-none style-console:rounded-none style-arena:rounded-none bg-surface-control">
              <div
                className="h-full bg-accent transition-[width] duration-200"
                style={{ width: `${lineProgressPct}%` }}
              />
            </div>
          </div>

          {/* Played Moves Strip */}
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
        </div>

        {/* Drill Controls (desktop inline; mobile uses Options BottomSheet) */}
        <div className="hidden md:block pt-2.5 border-t border-border space-y-2.5 text-xs shrink-0">
          {/* Scope Filter */}
          <div className="space-y-1">
            <span className="text-[11px] font-medium text-fg-muted">Lines</span>
            <SegmentedControl role="group" aria-label="Filter lines to drill" fullWidth>
              <button
                type="button"
                onClick={() => handleScopeChange('all')}
                className={segmentedItemClasses(scopeFilter === 'all', 'text-[11px] px-1.5 py-1')}
              >
                All ({scopeCounts.all})
              </button>
              <button
                type="button"
                onClick={() => handleScopeChange('learned')}
                className={segmentedItemClasses(
                  scopeFilter === 'learned',
                  'text-[11px] px-1.5 py-1',
                )}
              >
                Learned ({scopeCounts.learned})
              </button>
              <button
                type="button"
                onClick={() => handleScopeChange('unlearned')}
                className={segmentedItemClasses(
                  scopeFilter === 'unlearned',
                  'text-[11px] px-1.5 py-1',
                )}
              >
                Unlearned ({scopeCounts.unlearned})
              </button>
            </SegmentedControl>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-fg-muted">
              <span>Order</span>
              <select
                aria-label="Drill order"
                value={drillOrder}
                onChange={(e) => handleOrderChange(e.target.value as DrillOrder)}
                className="rounded-control border border-border-strong bg-surface-control px-1.5 py-0.5 text-[11px] text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <option value="chapter">In order</option>
                <option value="shuffled">Shuffled</option>
                <option value="shortest">Shortest</option>
              </select>
            </label>

            {drillOrder === 'shuffled' && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  setCustomMissedQueue(null);
                  setShuffleNonce((n) => n + 1);
                }}
                className="min-h-0 px-1.5 py-0.5 text-[11px]"
              >
                <Shuffle className="h-3 w-3" aria-hidden="true" />
                <span>Reshuffle</span>
              </Button>
            )}

            <label className="flex items-center gap-1.5 text-[11px] text-fg-muted">
              <span>Depth</span>
              <select
                aria-label="Max drill depth"
                value={drillMaxDepth}
                onChange={(e) => handleDepthChange(Number(e.target.value))}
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
              <Clock className="h-3 w-3" aria-hidden="true" />
              <span>Blitz</span>
              <select
                aria-label="Blitz timer"
                value={blitzSeconds}
                onChange={(e) => setBlitzSeconds(Number(e.target.value) as 0 | 5 | 10 | 15)}
                className="rounded-control border border-border-strong bg-surface-control px-1.5 py-0.5 text-[11px] text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <option value={0}>Off</option>
                <option value={5}>5s</option>
                <option value={10}>10s</option>
                <option value={15}>15s</option>
              </select>
            </label>
          </div>

          <label className="flex items-center gap-2 text-[11px] text-fg-secondary cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoAdvance}
              onChange={(e) => handleToggleAutoAdvance(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-border-strong accent-accent"
            />
            <span>Auto-advance to next line</span>
          </label>

          <div className="pt-2 border-t border-border/60 flex flex-wrap justify-between items-center gap-2">
            <span className="text-[11px] text-fg-muted">Pure practice · FSRS unchanged</span>
            <Link
              to={`/viewer/${selectedCourseId}?chapterIdx=${currentLine.chapterIdx}&nodeId=${encodeURIComponent(currentNode.id)}`}
              className="text-fg-muted hover:text-accent-text transition-colors"
            >
              Open in Viewer →
            </Link>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <TrainerLayout
        title="Drill"
        progressText={`Line ${session.queueIdx + 1}/${activeQueue.length} · ${session.stepIdx}/${currentLine.nodes.length}`}
        progressPct={Math.round(
          ((session.queueIdx + session.stepIdx / Math.max(1, currentLine.nodes.length)) /
            Math.max(1, activeQueue.length)) *
            100,
        )}
        headerContext={headerContext}
        statusBadge={statusBadge}
        filterTriggerLabel="Options"
        filterContent={drillOptionsControls}
        desktopFilters={<span className="hidden" />}
        hideFeedbackOnDesktop={sideTab === 'chapters'}
        expandFeedbackOnDesktop={false}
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
