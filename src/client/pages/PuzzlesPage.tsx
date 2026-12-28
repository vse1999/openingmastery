import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  Clock,
  Cpu,
  Eye,
  Flag,
  Flame,
  Lightbulb,
  Loader2,
  Puzzle,
  Repeat,
  RotateCcw,
  Trophy,
  XCircle,
  Zap,
} from 'lucide-react';
import { normalizeCastlingUci } from '@shared/analysis';
import type { CommentLineStep } from '@shared/commentLines';
import {
  hasValidSelectedCourses,
  parsePuzzlesSelection,
} from '@shared/courseSelection';
import { Rating } from '@shared/fsrs';
import { formatNags } from '@shared/nags';
import { cleanCommentText, fixMojibake } from '@shared/pgn';
import {
  computeFindMoveWeight,
  pickNextWeightedExerciseIdx,
  sampleWeightedPuzzle,
  type ExercisePuzzle,
  type FindTheMovePuzzle,
} from '@shared/puzzles';
import {
  SYSTEM_MISTAKES_COURSE_ID,
  type BoardArrow,
  type ChapterData,
  type CourseIndex,
  type CourseSummary,
  type PuzzleStats,
} from '@shared/types';
import { api, runPool } from '../api/client';
import { trainingOutbox } from '../api/outbox';
import {
  trainingWorkerClient,
  type PreparedPuzzlesCourse,
} from '../workers/trainingWorkerClient';
import { ChessBoard } from '../components/ChessBoard';
import { CommentText } from '../components/CommentText';
import { CourseSelector } from '../components/CourseSelector';
import { EnginePanel } from '../components/EnginePanel';
import { EvalBar } from '../components/EvalBar';
import { SyncStatusPill } from '../components/SyncStatusPill';
import { TrainerLayout } from '../components/TrainerLayout';
import {
  Badge,
  Button,
  buttonClasses,
  EmptyState,
  FeedbackBanner,
  Kbd,
  PageHeader,
  Panel,
  SegmentedControl,
  segmentedItemClasses,
  Select,
  Stat,
  StatBand,
  TrainerSkeleton,
} from '../components/ui';
import { isModalOpen } from '../hooks/useModalDialog';
import { useSettings } from '../hooks/useSettings';
import { useSound } from '../hooks/useSound';
import { useStockfish } from '../hooks/useStockfish';
import { initialPuzzleSessionState, puzzleSessionReducer } from './puzzlesState';

type PuzzleOrderMode = 'sequential' | 'weighted';

interface SeqResumeEntry {
  idx: number;
  itemId: string;
  updatedAt: number;
}

const SEQ_PROGRESS_STORAGE_KEY = 'om:puzzle-seq-progress:v1';
const ORDER_MODE_STORAGE_KEY = 'om:puzzle-order-mode:v1';
const INCLUDE_ALL_STORAGE_KEY = 'om:puzzle-include-all:v1';
const ACTIVE_TAB_STORAGE_KEY = 'om:puzzle-active-tab:v1';
const PUZZLE_ELO_STORAGE_KEY = 'om:puzzle-elo:v1';
const PUZZLE_RUSH_BEST_STORAGE_KEY = 'om:puzzle-rush-best:v1';
const MAX_SEQ_PROGRESS_ENTRIES = 50;

type PuzzleTab = 'exercises' | 'find' | 'rush';

function readInitialTab(params: URLSearchParams): PuzzleTab {
  const urlTab = params.get('tab');
  if (urlTab === 'find' || urlTab === 'exercises' || urlTab === 'rush') return urlTab;
  try {
    const saved = localStorage.getItem(ACTIVE_TAB_STORAGE_KEY);
    if (saved === 'find' || saved === 'rush') return saved;
    return 'exercises';
  } catch {
    return 'exercises';
  }
}

function readSavedPuzzleElo(): number {
  try {
    const raw = Number(localStorage.getItem(PUZZLE_ELO_STORAGE_KEY));
    if (Number.isFinite(raw) && raw >= 600 && raw <= 3000) return Math.round(raw);
  } catch {
    // ignore
  }
  return 1500;
}

function readSavedRushBest(): number {
  try {
    const raw = Number(localStorage.getItem(PUZZLE_RUSH_BEST_STORAGE_KEY));
    if (Number.isFinite(raw) && raw >= 0) return Math.round(raw);
  } catch {
    // ignore
  }
  return 0;
}

function formatTimerClock(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const PIECE_NAME_MAP: Record<string, string> = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
  k: 'king',
};

function describePieceOnSquare(fen: string, square: string): string {
  if (!fen || square.length < 2) return 'piece';
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]);
  if (file < 0 || file > 7 || !Number.isInteger(rank) || rank < 1 || rank > 8) return 'piece';
  const rows = fen.split(' ')[0]?.split('/') ?? [];
  const row = rows[8 - rank];
  if (!row) return 'piece';
  let col = 0;
  for (const ch of row) {
    if (ch >= '1' && ch <= '8') {
      col += Number(ch);
    } else {
      if (col === file) {
        return PIECE_NAME_MAP[ch.toLowerCase()] ?? 'piece';
      }
      col += 1;
    }
  }
  return 'piece';
}

function readSavedOrderModes(): { exercises: PuzzleOrderMode; find: PuzzleOrderMode } {
  try {
    const raw = localStorage.getItem(ORDER_MODE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<'exercises' | 'find', PuzzleOrderMode>>;
      return {
        exercises: parsed.exercises === 'weighted' ? 'weighted' : 'sequential',
        find: parsed.find === 'sequential' ? 'sequential' : 'weighted',
      };
    }
  } catch {
    // ignore storage errors
  }
  return { exercises: 'sequential', find: 'weighted' };
}

function readSavedIncludeAll(): boolean {
  try {
    return localStorage.getItem(INCLUDE_ALL_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function buildSeqSelectionKey(
  tab: 'exercises' | 'find',
  courseIds: string[],
  chapterIdx: string,
  includeAllChapters: boolean,
): string {
  const courseKey = courseIds.length === 0 ? 'all' : [...courseIds].sort().join(',');
  const chKey = courseIds.length === 1 ? chapterIdx : 'all';
  const scopeKey = tab === 'exercises' ? (includeAllChapters ? 'allch' : 'ex') : 'ftm';
  return `${tab}|${courseKey}|${chKey}|${scopeKey}`;
}

function readSeqResumeEntry(key: string): SeqResumeEntry | null {
  try {
    const raw = localStorage.getItem(SEQ_PROGRESS_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, SeqResumeEntry>;
    const entry = map[key];
    return entry && typeof entry.idx === 'number' ? entry : null;
  } catch {
    return null;
  }
}

function writeSeqResumeEntry(key: string, idx: number, itemId: string): void {
  try {
    const raw = localStorage.getItem(SEQ_PROGRESS_STORAGE_KEY);
    const map: Record<string, SeqResumeEntry> = raw ? (JSON.parse(raw) as Record<string, SeqResumeEntry>) : {};
    map[key] = { idx, itemId, updatedAt: Date.now() };
    const entries = Object.entries(map);
    if (entries.length > MAX_SEQ_PROGRESS_ENTRIES) {
      entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
      const trimmed = Object.fromEntries(entries.slice(0, MAX_SEQ_PROGRESS_ENTRIES));
      localStorage.setItem(SEQ_PROGRESS_STORAGE_KEY, JSON.stringify(trimmed));
    } else {
      localStorage.setItem(SEQ_PROGRESS_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore storage errors
  }
}

interface RawLoadedCourse {
  courseId: string;
  courseIndex: CourseIndex;
  chapters: ChapterData[];
  nodeEdits: Record<string, string>;
}

export function PuzzlesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { settings } = useSettings();
  const { play } = useSound();

  const urlSelection = useMemo(
    () => parsePuzzlesSelection(searchParams),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searchParams.get('courseId'), searchParams.get('courseIds')],
  );

  const [tab, setTab] = useState<PuzzleTab>(() => readInitialTab(searchParams));
  const [orderModes, setOrderModes] = useState<{ exercises: PuzzleOrderMode; find: PuzzleOrderMode }>(
    () => readSavedOrderModes(),
  );
  const [includeAllChapters, setIncludeAllChapters] = useState<boolean>(() => readSavedIncludeAll());
  const [courses, setCourses] = useState<CourseSummary[]>([]);
  const [coursesLoaded, setCoursesLoaded] = useState(false);
  const [selectedCourseIds, setSelectedCourseIds] = useState<string[]>(urlSelection.courseIds);
  const [isAllSelected, setIsAllSelected] = useState<boolean>(urlSelection.isAll);
  const [coursePickerOpen, setCoursePickerOpen] = useState(false);
  const coursePickerRef = useRef<HTMLDivElement | null>(null);
  const coursePickerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [selectedChapterIdx, setSelectedChapterIdx] = useState<string>('all');
  const [selectedCourseIndex, setSelectedCourseIndex] = useState<CourseIndex | null>(null);
  const [allExercises, setAllExercises] = useState<ExercisePuzzle[]>([]);
  const [allFindPool, setAllFindPool] = useState<FindTheMovePuzzle[]>([]);
  const [stats, setStats] = useState<PuzzleStats | null>(null);

  const [exerciseIdx, setExerciseIdx] = useState(0);
  const [exStepIdx, setExStepIdx] = useState(0);

  const [findSeqIdx, setFindSeqIdx] = useState(0);
  const [currentFind, setCurrentFind] = useState<FindTheMovePuzzle | null>(null);
  const [seenFindIds, setSeenFindIds] = useState<Set<string>>(new Set());

  const [sessionState, dispatchSession] = useReducer(
    puzzleSessionReducer,
    tab,
    initialPuzzleSessionState,
  );
  const solved = sessionState.kind === 'solved';
  const failedAttempt =
    (sessionState.kind === 'solving' || sessionState.kind === 'solved') &&
    sessionState.failedAttempt;
  const [hintSquare, setHintSquare] = useState<string | null>(null);
  const [solutionArrow, setSolutionArrow] = useState<BoardArrow | null>(null);
  const [commentPreview, setCommentPreview] = useState<{
    steps: CommentLineStep[];
    stepIndex: number;
  } | null>(null);
  const [wrongFlashKey, setWrongFlashKey] = useState(0);
  const [snapbackKey, setSnapbackKey] = useState(0);
  const [feedback, setFeedback] = useState<{
    kind: 'info' | 'warn' | 'error';
    text: string;
  } | null>(null);
  const [boardFlipped, setBoardFlipped] = useState(false);
  const [loading, setLoading] = useState(true);
  const [backgroundLoading, setBackgroundLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [flaggedMistakeIds, setFlaggedMistakeIds] = useState<Set<string>>(() => new Set());
  const [flaggingTag, setFlaggingTag] = useState(false);
  const [togglingFirstAuto, setTogglingFirstAuto] = useState(false);
  const [puzzleElo, setPuzzleElo] = useState<number>(() => readSavedPuzzleElo());
  const [analyzeOpen, setAnalyzeOpen] = useState(false);
  const [engineDepth, setEngineDepth] = useState(16);
  const [engineMultiPv, setEngineMultiPv] = useState(2);

  // Derived Puzzle Rush state from sessionState discriminated union
  const rushStatus: 'idle' | 'playing' | 'over' =
    sessionState.kind === 'rush_playing'
      ? 'playing'
      : sessionState.kind === 'rush_over'
        ? 'over'
        : 'idle';
  const rushTimeLeft =
    sessionState.kind === 'rush_playing' || sessionState.kind === 'rush_over'
      ? sessionState.timeLeft
      : 180;
  const rushStrikes =
    sessionState.kind === 'rush_playing' || sessionState.kind === 'rush_over'
      ? sessionState.strikes
      : 0;
  const rushScore =
    sessionState.kind === 'rush_playing' || sessionState.kind === 'rush_over'
      ? sessionState.score
      : 0;
  const [rushBest, setRushBest] = useState<number>(() => readSavedRushBest());
  const rushQueue = sessionState.kind === 'rush_playing' ? sessionState.queue : [];
  const rushIdx = sessionState.kind === 'rush_playing' ? sessionState.idx : 0;

  const loadSeqRef = useRef(0);
  const lapsesRef = useRef<Record<string, number>>({});
  const rawLoadedCoursesRef = useRef<Array<RawLoadedCourse | undefined>>([]);
  const includeAllRef = useRef(includeAllChapters);
  includeAllRef.current = includeAllChapters;
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const orderMode = tab === 'exercises' ? orderModes.exercises : orderModes.find;
  const seqRestoredKeyRef = useRef<string>('');

  const selectedCourseIdsKey = useMemo(
    () => [...selectedCourseIds].sort().join(','),
    [selectedCourseIds],
  );
  const urlCourseIdsKey = useMemo(
    () => [...urlSelection.courseIds].sort().join(','),
    [urlSelection.courseIds],
  );

  useEffect(() => {
    if (urlCourseIdsKey !== selectedCourseIdsKey || urlSelection.isAll !== isAllSelected) {
      setSelectedCourseIds(urlSelection.courseIds);
      setIsAllSelected(urlSelection.isAll);
      setSelectedChapterIdx('all');
    }
  }, [urlSelection.courseIds, urlSelection.isAll, urlCourseIdsKey, selectedCourseIdsKey, isAllSelected]);

  useEffect(() => {
    let cancelled = false;
    (
      api.getCourses as (opts?: {
        includeSystem?: boolean;
      }) => Promise<{ courses: CourseSummary[] }>
    )({ includeSystem: true })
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
    urlSelection.hasSelection &&
    hasValidSelectedCourses(courses, urlSelection.courseIds, urlSelection.isAll);

  useEffect(() => {
    if (!coursePickerOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (coursePickerRef.current && !coursePickerRef.current.contains(e.target as Node)) {
        setCoursePickerOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCoursePickerOpen(false);
        coursePickerTriggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [coursePickerOpen]);

  const loadData = useCallback(async () => {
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
    setActionError(null);
    setSelectedCourseIndex(null);
    setAllExercises([]);
    setAllFindPool([]);
    setExerciseIdx(0);
    setExStepIdx(0);
    setFindSeqIdx(0);
    setCurrentFind(null);
    setSeenFindIds(new Set());
    dispatchSession({ type: tabRef.current === 'rush' ? 'ENTER_RUSH' : 'RESET_SOLVING' });
    setHintSquare(null);
    setSolutionArrow(null);
    setFeedback(null);
    rawLoadedCoursesRef.current = [];
    seqRestoredKeyRef.current = '';

    try {
      const activeCourseIds = isAllSelected
        ? []
        : selectedCourseIdsKey
          ? selectedCourseIdsKey.split(',')
          : [];
      const singleCourseId =
        activeCourseIds.length === 1 ? activeCourseIds[0]! : undefined;
      const puzzleStats = await api.getPuzzleStats(singleCourseId);
      if (loadSeqRef.current !== seq) return;

      lapsesRef.current = puzzleStats.lapsesByCardKey;
      setStats(puzzleStats);

      const selectedSet = new Set(activeCourseIds);
      const targetCourses =
        activeCourseIds.length === 0
          ? courses
          : courses.filter((c) => selectedSet.has(c.id));

      if (targetCourses.length === 0) {
        setLoading(false);
        return;
      }

      const isMultiCourse = targetCourses.length > 1;
      const preparedBySlot: Array<PreparedPuzzlesCourse | undefined> = new Array(
        targetCourses.length,
      );
      rawLoadedCoursesRef.current = new Array(targetCourses.length);
      let hasShownFirst = false;
      let hasPickedWeightedFind = false;
      let completedCount = 0;

      const indexedTargets = targetCourses.map((course, slotIdx) => ({ course, slotIdx }));

      await runPool(indexedTargets, 2, async ({ course, slotIdx }) => {
        const idx = await api.getCourseIndex(course.id);
        if (loadSeqRef.current !== seq) return;
        const [rawChapters, editsRes] = await Promise.all([
          api.loadAllCourseChapters(idx),
          api.getNodeEdits(course.id),
        ]);
        if (loadSeqRef.current !== seq) return;

        rawLoadedCoursesRef.current[slotIdx] = {
          courseId: course.id,
          courseIndex: idx,
          chapters: rawChapters,
          nodeEdits: editsRes.nodeEdits,
        };

        const prepared = await trainingWorkerClient.preparePuzzlesCourse({
          courseId: course.id,
          courseIndex: idx,
          chapters: rawChapters,
          nodeEdits: editsRes.nodeEdits,
          lapsesByCardKey: puzzleStats.lapsesByCardKey,
          includeAllChapters: includeAllRef.current,
        });
        if (loadSeqRef.current !== seq) return;

        completedCount++;
        preparedBySlot[slotIdx] = prepared;

        if (activeCourseIds.length === 1) {
          setSelectedCourseIndex(idx);
        }

        const orderedExercises: ExercisePuzzle[] = [];
        const orderedFindPool: FindTheMovePuzzle[] = [];
        for (const item of preparedBySlot) {
          if (!item) continue;
          orderedExercises.push(...item.exercises);
          orderedFindPool.push(...item.findPool);
        }

        setAllExercises(orderedExercises);
        setAllFindPool(orderedFindPool);

        if (!hasPickedWeightedFind && prepared.findPool.length > 0) {
          const firstFind = sampleWeightedPuzzle(prepared.findPool);
          if (firstFind) {
            hasPickedWeightedFind = true;
            setCurrentFind(firstFind);
            setSeenFindIds(new Set([firstFind.id]));
          }
        }

        if (!hasShownFirst && (prepared.exercises.length > 0 || prepared.findPool.length > 0)) {
          hasShownFirst = true;
          setLoading(false);
          if (isMultiCourse && completedCount < targetCourses.length) {
            setBackgroundLoading(true);
          }
        }
      });
      if (loadSeqRef.current !== seq) return;

      setBackgroundLoading(false);
      setLoading(false);
    } catch (err) {
      if (loadSeqRef.current !== seq) return;
      setError(err instanceof Error ? err.message : 'Failed to load puzzles');
      setBackgroundLoading(false);
      setLoading(false);
    }
  }, [coursesLoaded, hasValidSelection, courses, isAllSelected, selectedCourseIdsKey]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const chapterOptions = useMemo(() => {
    if (selectedCourseIds.length !== 1 || !selectedCourseIndex) return [];
    return selectedCourseIndex.chapters.map((m) => ({
      idx: m.idx,
      title: fixMojibake(m.title),
    }));
  }, [selectedCourseIds.length, selectedCourseIndex]);

  const exercises = useMemo(() => {
    if (selectedCourseIds.length !== 1 || selectedChapterIdx === 'all') return allExercises;
    const chNum = Number(selectedChapterIdx);
    return allExercises.filter((ex) => ex.chapterIdx === chNum);
  }, [allExercises, selectedCourseIds.length, selectedChapterIdx]);

  const findPool = useMemo(() => {
    if (selectedCourseIds.length !== 1 || selectedChapterIdx === 'all') return allFindPool;
    const chNum = Number(selectedChapterIdx);
    return allFindPool.filter((p) => p.chapterIdx === chNum);
  }, [allFindPool, selectedCourseIds.length, selectedChapterIdx]);

  // Restore sequential resume position once data is loaded for current selection
  const currentSeqKey = useMemo(
    () =>
      buildSeqSelectionKey(
        tab === 'rush' ? 'find' : tab,
        selectedCourseIds,
        selectedChapterIdx,
        includeAllChapters,
      ),
    [tab, selectedCourseIds, selectedChapterIdx, includeAllChapters],
  );

  useEffect(() => {
    if (loading || backgroundLoading) return;
    if (seqRestoredKeyRef.current === currentSeqKey) return;
    seqRestoredKeyRef.current = currentSeqKey;

    const saved = readSeqResumeEntry(currentSeqKey);
    if (!saved) return;

    if (tab === 'exercises' && exercises.length > 0) {
      const byId = exercises.findIndex((e) => e.id === saved.itemId);
      const nextIdx = byId >= 0 ? byId : Math.min(Math.max(0, saved.idx), exercises.length - 1);
      setExerciseIdx(nextIdx);
      setExStepIdx(0);
    } else if (tab === 'find' && findPool.length > 0) {
      const byId = findPool.findIndex((p) => p.id === saved.itemId);
      const nextIdx = byId >= 0 ? byId : Math.min(Math.max(0, saved.idx), findPool.length - 1);
      setFindSeqIdx(nextIdx);
    }
  }, [
    loading,
    backgroundLoading,
    currentSeqKey,
    tab,
    exercises,
    findPool,
  ]);

  const activeExercise = exercises[exerciseIdx] ?? null;
  const activeFind =
    tab === 'find'
      ? orderModes.find === 'sequential'
        ? (findPool[findSeqIdx] ?? null)
        : currentFind
      : null;

  const isUserTurnInExercise = useMemo(() => {
    if (!activeExercise || solved) return false;
    const step = activeExercise.solutionPath[exStepIdx];
    if (!step) return false;
    const prevNode = exStepIdx === 0 ? null : activeExercise.solutionPath[exStepIdx - 1]!;
    const turn = prevNode
      ? prevNode.turn
      : activeExercise.startFen.split(' ')[1] === 'b'
        ? 'b'
        : 'w';
    return (
      (activeExercise.userColor === 'white' && turn === 'w') ||
      (activeExercise.userColor === 'black' && turn === 'b')
    );
  }, [activeExercise, exStepIdx, solved]);

  const recordResult = useCallback(
    (courseId: string, cardId: string | null, success: boolean) => {
      const reqSeq = loadSeqRef.current;
      setActionError(null);

      setPuzzleElo((prev) => {
        const next = Math.min(3000, Math.max(600, prev + (success ? 16 : -16)));
        try {
          localStorage.setItem(PUZZLE_ELO_STORAGE_KEY, String(next));
        } catch {
          // ignore
        }
        return next;
      });

      // Optimistic local stats + lapses update
      setStats((prev) => {
        if (!prev) return prev;
        const nextTotal = prev.totalSolved + 1;
        const prevCorrect =
          prev.accuracy !== null ? Math.round((prev.accuracy / 100) * prev.totalSolved) : 0;
        const nextCorrect = prevCorrect + (success ? 1 : 0);
        const nextLapsesByCardKey = { ...prev.lapsesByCardKey };
        if (!success && cardId) {
          nextLapsesByCardKey[cardId] = (nextLapsesByCardKey[cardId] ?? 0) + 1;
        }
        lapsesRef.current = nextLapsesByCardKey;
        return {
          totalSolved: nextTotal,
          accuracy: Math.round((nextCorrect / nextTotal) * 100),
          currentStreak: success ? prev.currentStreak + 1 : 0,
          lapsesByCardKey: nextLapsesByCardKey,
        };
      });

      if (!success && cardId) {
        setAllFindPool((prev) =>
          prev.map((item) => {
            if (item.cardId !== cardId) return item;
            const nextLapses = item.lapses + 1;
            return {
              ...item,
              lapses: nextLapses,
              weight: computeFindMoveWeight(item.nags, nextLapses),
            };
          }),
        );
      }

      void trainingOutbox.enqueuePuzzleResult(
        {
          courseId,
          cardId,
          rating: success ? Rating.Good : Rating.Again,
          statsCourseId: selectedCourseIds.length === 1 ? selectedCourseIds[0] : undefined,
        },
        (res) => {
          if (loadSeqRef.current !== reqSeq || !res.stats) return;
          lapsesRef.current = res.stats.lapsesByCardKey;
          setStats(res.stats);
          if (!success && cardId) {
            setAllFindPool((prev) =>
              prev.map((item) => {
                if (item.cardId !== cardId) return item;
                const nextLapses = res.stats!.lapsesByCardKey[cardId] ?? item.lapses;
                return {
                  ...item,
                  lapses: nextLapses,
                  weight: computeFindMoveWeight(item.nags, nextLapses),
                };
              }),
            );
          }
        },
      );
    },
    [selectedCourseIds],
  );

  // Auto-play opponent reply in multi-move Course Exercises
  useEffect(() => {
    if (tab !== 'exercises' || !activeExercise || solved) return;
    if (exStepIdx === 0 && activeExercise.solutionPath.length <= 1) return;
    const step = activeExercise.solutionPath[exStepIdx];
    if (!step) return;

    if (!isUserTurnInExercise) {
      const t = setTimeout(() => {
        play('move');
        if (exStepIdx + 1 >= activeExercise.solutionPath.length) {
          setExStepIdx((s) => s + 1);
          dispatchSession({ type: 'MARK_SOLVED' });
          play('complete');
          void recordResult(activeExercise.courseId, activeExercise.cardId, !failedAttempt);
        } else {
          setExStepIdx((s) => s + 1);
        }
      }, settings.autoPlayDelayMs);
      return () => clearTimeout(t);
    }
  }, [
    tab,
    activeExercise,
    exStepIdx,
    solved,
    isUserTurnInExercise,
    settings.autoPlayDelayMs,
    play,
    failedAttempt,
    recordResult,
  ]);

  const handleExerciseMove = useCallback((uci: string) => {
    if (!activeExercise || solved || !isUserTurnInExercise) return;
    const expected = activeExercise.solutionPath[exStepIdx];
    if (!expected) return;

    const currentFen =
      exStepIdx === 0
        ? activeExercise.startFen
        : (activeExercise.solutionPath[exStepIdx - 1]?.fen ?? activeExercise.startFen);
    const uciNorm = normalizeCastlingUci(currentFen, uci);
    const expectedNorm = normalizeCastlingUci(currentFen, expected.uci);

    if (uciNorm === expectedNorm) {
      play('move');
      setHintSquare(null);
      setSolutionArrow(null);
      const cleanedComment = cleanCommentText(expected.comments.join(' '));
      if (exStepIdx + 1 >= activeExercise.solutionPath.length) {
        setExStepIdx((s) => s + 1);
        dispatchSession({ type: 'MARK_SOLVED' });
        play('complete');
        setFeedback({ kind: 'info', text: cleanedComment || 'Solved!' });
        void recordResult(activeExercise.courseId, activeExercise.cardId, !failedAttempt);
      } else {
        setFeedback(cleanedComment ? { kind: 'info', text: cleanedComment } : null);
        setExStepIdx((s) => s + 1);
      }
    } else if (activeExercise.alternativeUcisByStep[exStepIdx]?.includes(uciNorm)) {
      setHintSquare(null);
      setSolutionArrow(null);
      if (exStepIdx + 1 >= activeExercise.solutionPath.length) {
        setExStepIdx((s) => s + 1);
        dispatchSession({ type: 'MARK_SOLVED' });
        play('complete');
        setFeedback({
          kind: 'warn',
          text: 'Good alternative move! Puzzle complete.',
        });
        void recordResult(activeExercise.courseId, activeExercise.cardId, !failedAttempt);
      } else {
        setSnapbackKey((k) => k + 1);
        setFeedback({
          kind: 'warn',
          text: 'Good alternative move! Try finding the primary line or continue.',
        });
      }
    } else {
      play('wrong');
      setWrongFlashKey((k) => k + 1);
      dispatchSession({ type: 'MARK_FAILED' });
      setFeedback({
        kind: 'error',
        text: 'Not quite — try another move or use Hint / Show Solution.',
      });
    }
  }, [activeExercise, solved, isUserTurnInExercise, exStepIdx, play, recordResult, failedAttempt]);

  const handleFlagMistakeTag = useCallback(async () => {
    const eventId = activeExercise?.mistakeEventId;
    if (!eventId || flaggingTag || flaggedMistakeIds.has(eventId)) return;
    setFlaggingTag(true);
    setActionError(null);
    try {
      const res = await fetch(
        '/api/scanner/tags/' + encodeURIComponent(eventId) + '/flag',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ flagged: true }),
        },
      );
      if (!res.ok) {
        throw new Error(`Failed to flag tag (${res.status})`);
      }
      setFlaggedMistakeIds((prev) => new Set(prev).add(eventId));
      setFeedback({
        kind: 'info',
        text: 'Tag feedback recorded — thank you!',
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to flag tag');
    } finally {
      setFlaggingTag(false);
    }
  }, [activeExercise, flaggingTag, flaggedMistakeIds]);

  const handleFindMove = useCallback((uci: string) => {
    if (!activeFind || solved) return;
    if (uci === activeFind.expectedUci) {
      play('complete');
      dispatchSession({ type: 'MARK_SOLVED' });
      setHintSquare(null);
      setSolutionArrow({
        orig: activeFind.expectedUci.slice(0, 2),
        dest: activeFind.expectedUci.slice(2, 4),
        brush: 'green',
      });
      setFeedback({
        kind: 'info',
        text: `${activeFind.expectedSan}${formatNags(activeFind.nags)}${
          activeFind.comment ? ` — ${activeFind.comment}` : ' — Correct!'
        }`,
      });
      void recordResult(activeFind.courseId, activeFind.cardId, !failedAttempt);
    } else if (activeFind.alternativeUcis.includes(uci)) {
      setSnapbackKey((k) => k + 1);
      setFeedback({
        kind: 'warn',
        text: 'Also in your repertoire! Find the other move from this chapter.',
      });
    } else {
      play('wrong');
      setWrongFlashKey((k) => k + 1);
      dispatchSession({ type: 'MARK_FAILED' });
      setFeedback({
        kind: 'error',
        text: 'Incorrect move. Try again or click Show Solution.',
      });
    }
  }, [activeFind, solved, play, recordResult, failedAttempt]);

  const handleHint = useCallback(() => {
    if (solved) return;
    if (tab === 'exercises' && activeExercise) {
      const expected = activeExercise.solutionPath[exStepIdx];
      if (expected && expected.uci.length >= 2) {
        const sq = expected.uci.slice(0, 2);
        const fen =
          exStepIdx === 0
            ? activeExercise.startFen
            : (activeExercise.solutionPath[exStepIdx - 1]?.fen ?? activeExercise.startFen);
        const piece = describePieceOnSquare(fen, sq);
        setHintSquare(sq);
        setFeedback({ kind: 'info', text: `Hint: look at the ${piece} on ${sq}.` });
      }
    } else if (tab === 'find' && activeFind && activeFind.expectedUci.length >= 2) {
      const sq = activeFind.expectedUci.slice(0, 2);
      const piece = describePieceOnSquare(activeFind.positionFen, sq);
      setHintSquare(sq);
      setFeedback({ kind: 'info', text: `Hint: look at the ${piece} on ${sq}.` });
    }
  }, [solved, tab, activeExercise, exStepIdx, activeFind]);

  const puzzleKeyRef = useRef<{
    tab: PuzzleTab;
    solved: boolean;
    canGoPrev: boolean;
    onNext: () => void;
    onPrev: () => void;
  }>({
    tab,
    solved,
    canGoPrev: false,
    onNext: () => {},
    onPrev: () => {},
  });

  useEffect(() => {
    if (!hasValidSelection) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isModalOpen()) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const { tab: activeTab, solved: isSolved, canGoPrev: prevAllowed, onNext, onPrev } =
        puzzleKeyRef.current;
      if (e.key === 'f' || e.key === 'F') {
        setBoardFlipped((v) => !v);
      } else if ((e.key === 'h' || e.key === 'H') && !isSolved && activeTab !== 'rush') {
        e.preventDefault();
        handleHint();
      } else if ((e.key === 'n' || e.key === 'N') && activeTab !== 'rush') {
        e.preventDefault();
        onNext();
      } else if (activeTab !== 'rush') {
        if (
          isSolved &&
          (e.key === 'ArrowRight' ||
            ((e.key === 'Enter' || e.key === ' ') && tag !== 'BUTTON' && tag !== 'A'))
        ) {
          e.preventDefault();
          onNext();
        } else if (e.key === 'ArrowLeft' && prevAllowed) {
          e.preventDefault();
          onPrev();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleHint, hasValidSelection]);

  const handleShowSolution = () => {
    if (solved) return;
    dispatchSession({ type: 'MARK_FAILED' });
    if (tab === 'exercises' && activeExercise) {
      const remaining = activeExercise.solutionPath.slice(exStepIdx);
      const expected = remaining[0];
      if (expected && expected.uci.length >= 4) {
        setSolutionArrow({
          orig: expected.uci.slice(0, 2),
          dest: expected.uci.slice(2, 4),
          brush: 'green',
        });
      }
      const lineSan = remaining.map((s) => s.san).join(' ');
      const comment = expected ? cleanCommentText(expected.comments.join(' ')) : '';
      dispatchSession({ type: 'MARK_SOLVED' });
      setHintSquare(null);
      setFeedback({
        kind: 'info',
        text: `Solution: ${lineSan}${comment ? ` — ${comment}` : ''}`.trim(),
      });
      void recordResult(activeExercise.courseId, activeExercise.cardId, false);
    } else if (tab === 'find' && activeFind) {
      setSolutionArrow({
        orig: activeFind.expectedUci.slice(0, 2),
        dest: activeFind.expectedUci.slice(2, 4),
        brush: 'green',
      });
      dispatchSession({ type: 'MARK_SOLVED' });
      setFeedback({
        kind: 'info',
        text: `Solution: ${activeFind.expectedSan}${
          activeFind.comment ? ` — ${activeFind.comment}` : ''
        }`,
      });
      void recordResult(activeFind.courseId, activeFind.cardId, false);
    }
  };

  const resetPuzzleInteractionState = () => {
    dispatchSession({ type: tab === 'rush' ? 'ENTER_RUSH' : 'RESET_SOLVING' });
    setBoardFlipped(false);
    setHintSquare(null);
    setSolutionArrow(null);
    setFeedback(null);
    setAnalyzeOpen(false);
  };

  const handlePrevPuzzle = () => {
    resetPuzzleInteractionState();
    if (tab === 'exercises') {
      if (exercises.length > 0) {
        const nextIdx = Math.max(0, exerciseIdx - 1);
        setExerciseIdx(nextIdx);
        setExStepIdx(0);
        if (orderModes.exercises === 'sequential' && exercises[nextIdx]) {
          writeSeqResumeEntry(currentSeqKey, nextIdx, exercises[nextIdx]!.id);
        }
      }
    } else if (orderModes.find === 'sequential' && findPool.length > 0) {
      const nextIdx = Math.max(0, findSeqIdx - 1);
      setFindSeqIdx(nextIdx);
      if (findPool[nextIdx]) {
        writeSeqResumeEntry(currentSeqKey, nextIdx, findPool[nextIdx]!.id);
      }
    }
  };

  const handleResetSequential = () => {
    resetPuzzleInteractionState();
    if (tab === 'exercises') {
      setExerciseIdx(0);
      setExStepIdx(0);
      if (orderModes.exercises === 'sequential' && exercises[0]) {
        writeSeqResumeEntry(currentSeqKey, 0, exercises[0].id);
      }
    } else {
      setFindSeqIdx(0);
      if (orderModes.find === 'sequential' && findPool[0]) {
        writeSeqResumeEntry(currentSeqKey, 0, findPool[0].id);
      }
    }
  };

  const handleNextPuzzle = () => {
    resetPuzzleInteractionState();

    if (tab === 'exercises') {
      if (exercises.length > 0) {
        if (orderModes.exercises === 'weighted') {
          setExerciseIdx((i) =>
            pickNextWeightedExerciseIdx(exercises, i, stats?.lapsesByCardKey ?? {}),
          );
        } else {
          const nextIdx = (exerciseIdx + 1) % exercises.length;
          setExerciseIdx(nextIdx);
          if (exercises[nextIdx]) {
            writeSeqResumeEntry(currentSeqKey, nextIdx, exercises[nextIdx]!.id);
          }
        }
        setExStepIdx(0);
      }
    } else if (orderModes.find === 'sequential') {
      if (findPool.length > 0) {
        const nextIdx = (findSeqIdx + 1) % findPool.length;
        setFindSeqIdx(nextIdx);
        if (findPool[nextIdx]) {
          writeSeqResumeEntry(currentSeqKey, nextIdx, findPool[nextIdx]!.id);
        }
      }
    } else {
      const poolExhausted = seenFindIds.size >= findPool.length;
      const exclude = poolExhausted
        ? currentFind && findPool.length > 1
          ? new Set([currentFind.id])
          : undefined
        : seenFindIds;
      const next = sampleWeightedPuzzle(findPool, Math.random, exclude);
      if (next) {
        setCurrentFind(next);
        setSeenFindIds((prev) => {
          if (poolExhausted) return new Set([next.id]);
          return new Set(prev).add(next.id);
        });
      }
    }
  };

  const handleOrderModeChange = (nextMode: PuzzleOrderMode) => {
    const nextModes = { ...orderModes, [tab]: nextMode };
    setOrderModes(nextModes);
    try {
      localStorage.setItem(ORDER_MODE_STORAGE_KEY, JSON.stringify(nextModes));
    } catch {
      // ignore storage errors
    }
    resetPuzzleInteractionState();
    setExStepIdx(0);
    seqRestoredKeyRef.current = '';
  };

  const handleIncludeAllToggle = async () => {
    const nextVal = !includeAllChapters;
    setIncludeAllChapters(nextVal);
    try {
      localStorage.setItem(INCLUDE_ALL_STORAGE_KEY, nextVal ? '1' : '0');
    } catch {
      // ignore storage errors
    }
    resetPuzzleInteractionState();
    setExerciseIdx(0);
    setExStepIdx(0);
    seqRestoredKeyRef.current = '';

    const rawSlots = rawLoadedCoursesRef.current;
    if (rawSlots.length === 0) return;

    const seq = loadSeqRef.current;
    const preparedSlots = await Promise.all(
      rawSlots.map((raw) =>
        raw
          ? trainingWorkerClient.preparePuzzlesCourse({
              courseId: raw.courseId,
              courseIndex: raw.courseIndex,
              chapters: raw.chapters,
              nodeEdits: raw.nodeEdits,
              lapsesByCardKey: lapsesRef.current,
              includeAllChapters: nextVal,
            })
          : Promise.resolve(undefined),
      ),
    );
    if (loadSeqRef.current !== seq) return;

    const orderedExercises: ExercisePuzzle[] = [];
    for (const item of preparedSlots) {
      if (item) orderedExercises.push(...item.exercises);
    }
    setAllExercises(orderedExercises);
  };

  const handleToggleFirstMoveAuto = useCallback(async () => {
    if (!activeExercise || activeExercise.solutionPath.length < 2 || togglingFirstAuto) return;
    const nextFirstAuto = !activeExercise.firstMoveAuto;
    setTogglingFirstAuto(true);
    setActionError(null);
    try {
      await api.updateChapter(activeExercise.courseId, activeExercise.chapterIdx, {
        firstMoveAutoOverride: nextFirstAuto,
      });

      const startTurn: 'white' | 'black' =
        activeExercise.startFen.split(' ')[1] === 'b' ? 'black' : 'white';
      const nextUserColor: 'white' | 'black' = nextFirstAuto
        ? startTurn === 'white'
          ? 'black'
          : 'white'
        : startTurn;
      const nextSetupComment = nextFirstAuto
        ? cleanCommentText(activeExercise.solutionPath[0]!.comments.join(' '))
        : '';

      setAllExercises((prev) =>
        prev.map((ex) =>
          ex.id === activeExercise.id
            ? {
                ...ex,
                firstMoveAuto: nextFirstAuto,
                firstMoveAutoSource: 'override',
                userColor: nextUserColor,
                setupComment: nextSetupComment,
              }
            : ex,
        ),
      );

      for (const raw of rawLoadedCoursesRef.current) {
        if (raw && raw.courseId === activeExercise.courseId) {
          const meta = raw.courseIndex.chapters[activeExercise.chapterIdx];
          if (meta) {
            meta.firstMoveAutoOverride = nextFirstAuto;
          }
        }
      }

      dispatchSession({ type: 'RESET_SOLVING' });
      setExStepIdx(0);
      setHintSquare(null);
      setSolutionArrow(null);
      setFeedback(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update first-move setting');
    } finally {
      setTogglingFirstAuto(false);
    }
  }, [activeExercise, togglingFirstAuto]);

  const activeRushPuzzle = tab === 'rush' && rushStatus === 'playing' ? (rushQueue[rushIdx] ?? null) : null;

  // Puzzle Rush 3-minute countdown
  useEffect(() => {
    if (tab !== 'rush' || rushStatus !== 'playing') return;
    const id = window.setInterval(() => {
      if (rushTimeLeft <= 1) {
        play('complete');
      }
      dispatchSession({ type: 'RUSH_TICK' });
    }, 1000);
    return () => window.clearInterval(id);
  }, [tab, rushStatus, rushTimeLeft, play]);

  useEffect(() => {
    if (rushScore > rushBest) {
      setRushBest(rushScore);
      try {
        localStorage.setItem(PUZZLE_RUSH_BEST_STORAGE_KEY, String(rushScore));
      } catch {
        // ignore
      }
    }
  }, [rushScore, rushBest]);

  const startPuzzleRush = useCallback(() => {
    if (findPool.length === 0) return;
    const shuffled = [...findPool];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
    }
    dispatchSession({ type: 'START_RUSH', queue: shuffled });
    setBoardFlipped(false);
    setFeedback(null);
  }, [findPool]);

  const handleRushMove = useCallback(
    (uci: string) => {
      if (!activeRushPuzzle || rushStatus !== 'playing') return;
      const uciNorm = normalizeCastlingUci(activeRushPuzzle.positionFen, uci);
      const expectedNorm = normalizeCastlingUci(
        activeRushPuzzle.positionFen,
        activeRushPuzzle.expectedUci,
      );

      if (uciNorm === expectedNorm || activeRushPuzzle.alternativeUcis.includes(uciNorm)) {
        play('move');
        setFeedback({ kind: 'info', text: `✓ ${activeRushPuzzle.expectedSan}` });
        if (rushIdx + 1 >= rushQueue.length) {
          play('complete');
        }
        dispatchSession({ type: 'RUSH_CORRECT' });
      } else {
        play('wrong');
        setWrongFlashKey((k) => k + 1);
        const nextStrikes = rushStrikes + 1;
        setFeedback({
          kind: 'error',
          text: `Strike ${nextStrikes}/3 — expected ${activeRushPuzzle.expectedSan}`,
        });
        if (nextStrikes >= 3 || rushIdx + 1 >= rushQueue.length) {
          play('complete');
        }
        dispatchSession({ type: 'RUSH_WRONG' });
      }
    },
    [activeRushPuzzle, rushStatus, rushIdx, rushQueue.length, rushStrikes, play],
  );

  useEffect(() => {
    setCommentPreview(null);
  }, [tab, exerciseIdx, exStepIdx, findSeqIdx, activeFind?.id]);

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

  const boardFen = useMemo(() => {
    if (tab === 'rush' && activeRushPuzzle) {
      return activeRushPuzzle.positionFen;
    }
    if (tab === 'exercises' && activeExercise) {
      if (exStepIdx === 0) return activeExercise.startFen;
      return (
        activeExercise.solutionPath[exStepIdx - 1]?.fen ?? activeExercise.startFen
      );
    }
    if (tab === 'find' && activeFind) {
      return activeFind.positionFen;
    }
    return 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  }, [tab, activeRushPuzzle, activeExercise, exStepIdx, activeFind]);

  const {
    lines: engineLines,
    searching: engineSearching,
    error: engineError,
  } = useStockfish(
    solved && tab !== 'rush' && analyzeOpen,
    boardFen,
    engineDepth,
    engineMultiPv,
  );

  const boardLastMove = useMemo((): [string, string] | null => {
    if (tab === 'rush' && activeRushPuzzle?.lastMoveUci && activeRushPuzzle.lastMoveUci.length >= 4) {
      return [activeRushPuzzle.lastMoveUci.slice(0, 2), activeRushPuzzle.lastMoveUci.slice(2, 4)];
    }
    if (tab === 'exercises' && activeExercise && exStepIdx > 0) {
      const prev = activeExercise.solutionPath[exStepIdx - 1];
      if (prev && prev.uci.length >= 4 && !prev.isNullMove) {
        return [prev.uci.slice(0, 2), prev.uci.slice(2, 4)];
      }
      return null;
    }
    if (tab === 'find' && activeFind?.lastMoveUci && activeFind.lastMoveUci.length >= 4) {
      return [activeFind.lastMoveUci.slice(0, 2), activeFind.lastMoveUci.slice(2, 4)];
    }
    return null;
  }, [tab, activeRushPuzzle, activeExercise, exStepIdx, activeFind]);

  const boardArrows = useMemo<BoardArrow[]>(
    () => (solutionArrow ? [solutionArrow] : []),
    [solutionArrow],
  );

  const syncCourseSelectionUrl = (nextIds: string[]) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('courseId');
    nextParams.delete('courseIds');
    if (nextIds.length === 0) {
      nextParams.set('courseId', 'all');
    } else if (nextIds.length === 1) {
      nextParams.set('courseId', nextIds[0]!);
    } else {
      nextParams.set('courseIds', nextIds.join(','));
    }
    setSearchParams(nextParams, { replace: true });
  };

  const handleCoursesChange = (nextIds: string[]) => {
    setSelectedCourseIds(nextIds);
    setIsAllSelected(nextIds.length === 0);
    setSelectedChapterIdx('all');
    setBoardFlipped(false);
    syncCourseSelectionUrl(nextIds);
  };

  const toggleCourseSelection = (courseId: string) => {
    const exists = selectedCourseIds.includes(courseId);
    const next = exists
      ? selectedCourseIds.filter((id) => id !== courseId)
      : [...selectedCourseIds, courseId];
    handleCoursesChange(next);
  };

  const handleChapterChange = (chapterIdx: string) => {
    setSelectedChapterIdx(chapterIdx);
    setBoardFlipped(false);
    setExerciseIdx(0);
    setExStepIdx(0);
    setFindSeqIdx(0);
    dispatchSession({ type: tab === 'rush' ? 'ENTER_RUSH' : 'RESET_SOLVING' });
    setHintSquare(null);
    setSolutionArrow(null);
    setFeedback(null);
    seqRestoredKeyRef.current = '';
    const nextPool =
      chapterIdx === 'all'
        ? allFindPool
        : allFindPool.filter((p) => p.chapterIdx === Number(chapterIdx));
    const firstFind = sampleWeightedPuzzle(nextPool);
    setCurrentFind(firstFind);
    setSeenFindIds(firstFind ? new Set([firstFind.id]) : new Set());
  };

  const handleTabChange = (nextTab: PuzzleTab) => {
    setTab(nextTab);
    try {
      localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, nextTab);
    } catch {
      // ignore storage errors
    }
    const nextParams = new URLSearchParams(searchParams);
    if (nextTab === 'find' || nextTab === 'rush') {
      nextParams.set('tab', nextTab);
    } else {
      nextParams.delete('tab');
    }
    setSearchParams(nextParams, { replace: true });
    dispatchSession({ type: nextTab === 'rush' ? 'ENTER_RUSH' : 'RESET_SOLVING' });
    setBoardFlipped(false);
    setExStepIdx(0);
    setHintSquare(null);
    setSolutionArrow(null);
    setFeedback(null);
    setAnalyzeOpen(false);
  };

  if (!coursesLoaded) {
    return <TrainerSkeleton label="Loading puzzles..." />;
  }

  if (error) {
    return (
      <div className="mx-auto max-w-md py-12">
        <Panel emphasis="default" padding="lg" className="space-y-4 text-center">
          <FeedbackBanner kind="error">{error}</FeedbackBanner>
          <div className="flex justify-center gap-3">
            <Button variant="primary" onClick={() => void loadData()}>
              Retry
            </Button>
            <Link to="/" className={buttonClasses({ variant: 'secondary', size: 'md' })}>
              Back to Library
            </Link>
          </div>
        </Panel>
      </div>
    );
  }

  if (courses.length === 0) {
    return (
      <div className="mx-auto max-w-lg py-6">
        <EmptyState
          icon={<Puzzle className="h-6 w-6" aria-hidden="true" />}
          title="No courses imported yet"
          description="Import a PGN course from the library to solve exercises and Find the Move puzzles."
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
        mode="puzzles"
        courses={courses}
        allowAll
        allowMultiSelect
        onSelectCourse={(id) => {
          const nextParams = new URLSearchParams(searchParams);
          nextParams.delete('courseIds');
          nextParams.set('courseId', id);
          setSearchParams(nextParams);
        }}
        onSelectAll={() => {
          const nextParams = new URLSearchParams(searchParams);
          nextParams.delete('courseIds');
          nextParams.set('courseId', 'all');
          setSearchParams(nextParams);
        }}
        onSelectMultiple={(ids) => {
          const nextParams = new URLSearchParams(searchParams);
          nextParams.delete('courseId');
          nextParams.delete('courseIds');
          if (ids.length === 1) nextParams.set('courseId', ids[0]!);
          else if (ids.length > 1) nextParams.set('courseIds', ids.join(','));
          setSearchParams(nextParams);
        }}
      />
    );
  }

  if (loading) {
    return <TrainerSkeleton label="Loading puzzles..." />;
  }

  const coursePickerLabel =
    selectedCourseIds.length === 0
      ? 'All courses'
      : selectedCourseIds.length === 1
        ? (courses.find((c) => c.id === selectedCourseIds[0])?.name ?? '1 course')
        : `${selectedCourseIds.length} courses`;

  const multiCourseChecklist = (
    <div className="space-y-1 max-h-64 overflow-y-auto">
      <button
        type="button"
        role="option"
        aria-selected={selectedCourseIds.length === 0}
        onClick={() => handleCoursesChange([])}
        className={`w-full flex items-center justify-between gap-2 rounded-control px-2.5 py-1.5 text-left text-xs transition-colors ${
          selectedCourseIds.length === 0
            ? 'bg-accent/15 text-accent-text font-semibold'
            : 'text-fg hover:bg-surface-control'
        }`}
      >
        <span>All courses</span>
        {selectedCourseIds.length === 0 && <Check className="h-3.5 w-3.5 shrink-0" />}
      </button>
      {courses.map((c) => {
        const checked = selectedCourseIds.includes(c.id);
        return (
          <button
            key={c.id}
            type="button"
            role="option"
            aria-selected={checked}
            onClick={() => toggleCourseSelection(c.id)}
            className={`w-full flex items-center justify-between gap-2 rounded-control px-2.5 py-1.5 text-left text-xs transition-colors ${
              checked
                ? 'bg-accent/15 text-accent-text font-medium'
                : 'text-fg hover:bg-surface-control'
            }`}
          >
            <span className="truncate">{c.name}</span>
            {checked && <Check className="h-3.5 w-3.5 shrink-0" />}
          </button>
        );
      })}
    </div>
  );

  const chapterSelect = (compact?: boolean) =>
    courses.length > 0 ? (
      <Select
        label={compact ? undefined : 'Chapter'}
        aria-label="Filter chapter for puzzles"
        disabled={selectedCourseIds.length !== 1 || chapterOptions.length === 0}
        value={selectedCourseIds.length !== 1 ? 'all' : selectedChapterIdx}
        onChange={(e) => handleChapterChange(e.target.value)}
        wrapperClassName={compact ? 'min-w-[160px] max-w-[210px]' : undefined}
        className={compact ? 'h-[32px] min-h-[32px] py-1 text-xs' : undefined}
      >
        {selectedCourseIds.length !== 1 ? (
          <option value="all">
            {selectedCourseIds.length === 0 ? 'Pick 1 course for chapter' : '1 course only'}
          </option>
        ) : (
          <>
            <option value="all">All chapters</option>
            {chapterOptions.map((ch) => (
              <option key={ch.idx} value={String(ch.idx)}>
                {ch.idx + 1}. {ch.title}
              </option>
            ))}
          </>
        )}
      </Select>
    ) : null;

  const statsBadge = stats ? (
    <Badge tone="neutral" size="sm" className="gap-2 py-1">
      <span className="font-semibold text-accent-text tabular-nums">Elo {puzzleElo}</span>
      <span className="flex items-center gap-1 font-semibold text-warn-text">
        <Flame className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{stats.currentStreak}</span>
        <span className="hidden sm:inline">streak</span>
      </span>
      <span className="hidden sm:inline text-fg-muted">
        {stats.accuracy !== null ? `${stats.accuracy}% acc` : 'No attempts'}
      </span>
    </Badge>
  ) : null;

  const modeTabs = (
    <SegmentedControl
      role="tablist"
      aria-label="Puzzle mode"
      className="grid grid-cols-3 w-full sm:inline-flex sm:w-auto"
    >
      <button
        type="button"
        role="tab"
        aria-selected={tab === 'exercises'}
        onClick={() => handleTabChange('exercises')}
        className={segmentedItemClasses(tab === 'exercises', 'px-2.5 sm:px-3 py-1.5')}
      >
        Exercises ({exercises.length})
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={tab === 'find'}
        onClick={() => handleTabChange('find')}
        className={segmentedItemClasses(tab === 'find', 'px-2.5 sm:px-3 py-1.5')}
      >
        Find Move ({findPool.length})
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={tab === 'rush'}
        onClick={() => handleTabChange('rush')}
        className={segmentedItemClasses(tab === 'rush', 'px-2.5 sm:px-3 py-1.5')}
      >
        Rush (3m)
      </button>
    </SegmentedControl>
  );

  const inlineDesktopFilters = (
    <div className="hidden md:flex items-center gap-2">
      <div className="relative" ref={coursePickerRef}>
        <button
          ref={coursePickerTriggerRef}
          type="button"
          aria-label="Filter courses for puzzles"
          aria-expanded={coursePickerOpen}
          aria-haspopup="listbox"
          onClick={() => setCoursePickerOpen((v) => !v)}
          className="inline-flex items-center justify-between gap-2 min-w-[170px] max-w-[240px] rounded-control border border-border-strong bg-surface-control px-2.5 py-1.5 text-xs font-medium text-fg focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
        >
          <span className="truncate">{coursePickerLabel}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
        </button>
        {coursePickerOpen && (
          <div
            role="listbox"
            aria-label="Select courses"
            aria-multiselectable="true"
            className="absolute right-0 z-40 mt-1.5 w-72 rounded-panel border border-border-strong bg-surface p-2 shadow-3"
          >
            <div className="mb-1.5 flex items-center justify-between px-1 text-[11px] font-medium text-fg-muted">
              <span>Select courses</span>
              {selectedCourseIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleCoursesChange([])}
                  className="text-accent-text hover:underline"
                >
                  Clear
                </button>
              )}
            </div>
            {multiCourseChecklist}
          </div>
        )}
      </div>
      {chapterSelect(true)}
    </div>
  );

  const orderAndScopeBar = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl role="group" aria-label="Puzzle order mode" className="inline-flex">
          <button
            type="button"
            aria-pressed={orderMode === 'sequential'}
            onClick={() => handleOrderModeChange('sequential')}
            className={segmentedItemClasses(orderMode === 'sequential', 'px-2.5 py-1 text-xs')}
          >
            Start → End
          </button>
          <button
            type="button"
            aria-pressed={orderMode === 'weighted'}
            onClick={() => handleOrderModeChange('weighted')}
            className={segmentedItemClasses(orderMode === 'weighted', 'px-2.5 py-1 text-xs')}
          >
            Weighted
          </button>
        </SegmentedControl>

        {tab === 'exercises' && (
          <label className="inline-flex items-center gap-1.5 rounded-control border border-border bg-surface-subtle px-2.5 py-1 text-xs text-fg-secondary cursor-pointer select-none hover:border-border-strong">
            <input
              type="checkbox"
              checked={includeAllChapters}
              onChange={() => void handleIncludeAllToggle()}
              className="h-3.5 w-3.5 accent-[var(--om-accent)]"
            />
            <span>Include all chapters</span>
          </label>
        )}
      </div>
    </div>
  );

  const isRushPlaying = tab === 'rush' && rushStatus === 'playing';

  const topBannerContent = (
    <div className="space-y-2">
      {actionError && (
        <FeedbackBanner
          kind="error"
          compact
          action={
            <Button variant="danger" size="xs" onClick={() => setActionError(null)}>
              Dismiss
            </Button>
          }
        >
          {actionError}
        </FeedbackBanner>
      )}
      {!isRushPlaying && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            {modeTabs}
            {inlineDesktopFilters}
          </div>
          {orderAndScopeBar}
        </>
      )}
    </div>
  );

  if (tab === 'rush' && rushStatus !== 'playing') {
    return (
      <div className="om-enter space-y-6 style-console:space-y-3">
        <PageHeader
          title="Puzzle Rush"
          description="Solve as many repertoire tactics as you can in 3 minutes (3 strikes allowed)."
          actions={
            <div className="flex flex-wrap items-end gap-2">
              {statsBadge}
            </div>
          }
        />

        {topBannerContent}

        <Panel emphasis="hero" padding="lg" className="mx-auto max-w-xl text-center space-y-5">
          {rushStatus === 'over' ? (
            <>
              <div className="flex items-center justify-center gap-2 text-accent-text">
                <Trophy className="h-8 w-8" aria-hidden="true" />
              </div>
              <div className="space-y-1">
                <h2 className="om-display text-2xl text-fg">Rush Complete!</h2>
                <p className="text-sm text-fg-secondary">
                  {rushStrikes >= 3 ? '3 strikes reached' : rushTimeLeft === 0 ? 'Time expired' : 'Pool cleared'}
                </p>
              </div>
              <StatBand columns={3} className="border-0 bg-transparent shadow-none">
                <Stat label="Score" value={rushScore} tone="accent" />
                <Stat label="Best Score" value={rushBest} tone="warn" />
                <Stat label="Strikes" value={`${rushStrikes}/3`} />
              </StatBand>
              <div className="flex justify-center gap-2">
                <Button variant="primary" size="md" disabled={findPool.length === 0} onClick={startPuzzleRush}>
                  <Zap className="h-4 w-4" aria-hidden="true" />
                  <span>Play Again</span>
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center justify-center text-warn-text">
                <Zap className="h-8 w-8" aria-hidden="true" />
              </div>
              <div className="space-y-1">
                <h2 className="om-display text-2xl text-fg">3-Minute Puzzle Rush</h2>
                <p className="text-sm text-fg-secondary">
                  {findPool.length} positions ready in the current course filter. High score:{' '}
                  <strong className="text-fg">{rushBest}</strong>.
                </p>
              </div>
              <div className="flex justify-center">
                <Button variant="primary" size="md" disabled={findPool.length === 0} onClick={startPuzzleRush}>
                  <Zap className="h-4 w-4" aria-hidden="true" />
                  <span>Start 3-Minute Rush</span>
                </Button>
              </div>
            </>
          )}
        </Panel>
      </div>
    );
  }

  const hasActivePuzzle =
    (tab === 'exercises' && Boolean(activeExercise)) ||
    (tab === 'find' && Boolean(activeFind)) ||
    (tab === 'rush' && Boolean(activeRushPuzzle));

  if (!hasActivePuzzle) {
    return (
      <div className="om-enter space-y-6 style-console:space-y-3">
        <PageHeader
          title={isRushPlaying ? 'Rush' : 'Puzzles'}
          description={'Course exercises and weighted "Find the Move" drills'}
          actions={
            <div className="flex flex-wrap items-end gap-2">
              {statsBadge}
            </div>
          }
        />

        {stats && (
          <StatBand columns={3}>
            <Stat label="Streak" value={stats.currentStreak} tone="warn" />
            <Stat
              label="Accuracy"
              value={stats.accuracy !== null ? `${stats.accuracy}%` : '—'}
            />
            <Stat label="Solved" value={stats.totalSolved} tone="accent" />
          </StatBand>
        )}

        {topBannerContent}

        <EmptyState
          icon={<Puzzle className="h-6 w-6 text-fg-muted" aria-hidden="true" />}
          title={
            tab === 'exercises'
              ? 'No exercise chapters detected in the selected course(s).'
              : 'No positions available for Find the Move.'
          }
          description={
            tab === 'exercises'
              ? 'Enable "Include all chapters" for strategy courses, or try the "Find the Move" tab.'
              : 'Import a course with moves to practice Find the Move.'
          }
        />
      </div>
    );
  }

  const activeChapterTitle =
    tab === 'rush'
      ? activeRushPuzzle!.chapterTitle
      : tab === 'exercises'
        ? activeExercise!.chapterTitle
        : activeFind!.chapterTitle;
  const activeUserColor =
    tab === 'rush'
      ? activeRushPuzzle!.userColor
      : tab === 'exercises'
        ? activeExercise!.userColor
        : activeFind!.userColor;
  const activeSideLabel = activeUserColor === 'white' ? 'White' : 'Black';
  const progressText =
    tab === 'rush'
      ? `Score ${rushScore} · ${formatTimerClock(rushTimeLeft)}`
      : tab === 'exercises'
        ? `Exercise ${exerciseIdx + 1} / ${exercises.length}`
        : orderModes.find === 'sequential'
          ? `Position ${findSeqIdx + 1} / ${findPool.length}`
          : `Position ${seenFindIds.size} / ${findPool.length}`;

  const promptContent = (
    <>
      {tab === 'find' && activeFind?.lastMoveSan
        ? `Opponent played ${activeFind.lastMoveSan}. `
        : ''}
      {tab === 'exercises' && activeExercise?.firstMoveAuto && exStepIdx === 0
        ? 'Playing opponent setup move… '
        : ''}
      Find the best move for <strong className="font-semibold text-fg">{activeSideLabel}</strong>.
    </>
  );

  const exerciseContextNote =
    tab === 'exercises' && activeExercise
      ? activeExercise.firstMoveAuto && exStepIdx >= 1 && activeExercise.setupComment
        ? activeExercise.setupComment
        : activeExercise.rootComment
      : '';

  const previewStep = commentPreview
    ? (commentPreview.steps[commentPreview.stepIndex] ?? null)
    : null;
  const previewLastMove: [string, string] | null =
    previewStep && previewStep.uci.length >= 4 && !previewStep.isNullMove
      ? [previewStep.uci.slice(0, 2), previewStep.uci.slice(2, 4)]
      : null;
  const displayedBoardFen = previewStep ? previewStep.fen : boardFen;
  const displayedBoardLastMove = previewStep ? previewLastMove : boardLastMove;

  const exerciseAnchorNode =
    tab === 'exercises' && activeExercise
      ? exStepIdx > 0
        ? (activeExercise.solutionPath[exStepIdx - 1] ?? null)
        : null
      : null;
  const exerciseParentNode =
    tab === 'exercises' && activeExercise && exStepIdx > 1
      ? (activeExercise.solutionPath[exStepIdx - 2] ?? null)
      : null;
  const commentAnchorNodeId =
    tab === 'exercises' && activeExercise
      ? (exerciseAnchorNode?.id ?? `${activeExercise.id}:root`)
      : (activeFind?.nodeId ?? 'puzzle-root');
  const commentAnchorFen =
    tab === 'exercises' && activeExercise
      ? (exerciseAnchorNode?.fen ?? activeExercise.startFen)
      : (activeFind?.positionFen ?? boardFen);
  const commentAnchorSan = exerciseAnchorNode?.san;
  const commentParentNodeId = exerciseParentNode?.id ?? (tab === 'exercises' && activeExercise && exStepIdx === 1 ? `${activeExercise.id}:root` : null);
  const commentParentFen = exerciseParentNode?.fen ?? (tab === 'exercises' && activeExercise && exStepIdx === 1 ? activeExercise.startFen : null);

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
    ) : null;

  const feedbackStripContent =
    solved || feedback || previewBanner ? (
      <div className="space-y-2">
        {previewBanner}
        {solved && (
          <FeedbackBanner kind="success" compact>
            <span className="font-semibold">Puzzle complete!</span>
          </FeedbackBanner>
        )}
        {feedback && (
          <FeedbackBanner kind={feedback.kind} compact>
            <CommentText
              text={feedback.text}
              anchorNodeId={commentAnchorNodeId}
              anchorFen={commentAnchorFen}
              anchorSan={commentAnchorSan}
              parentNodeId={commentParentNodeId}
              parentFen={commentParentFen}
              activeFen={displayedBoardFen}
              onSelectLine={(p) =>
                setCommentPreview({ steps: p.steps, stepIndex: p.stepIndex })
              }
              className="font-medium"
            />
          </FeedbackBanner>
        )}
      </div>
    ) : (
      <div className="text-xs text-fg-secondary leading-relaxed">{promptContent}</div>
    );

  const orientation = boardFlipped
    ? activeUserColor === 'white'
      ? 'black'
      : 'white'
    : activeUserColor;

  const isSequentialMode = orderMode === 'sequential';
  const currentSeqIdx = tab === 'exercises' ? exerciseIdx : findSeqIdx;
  const canGoPrev = isSequentialMode && currentSeqIdx > 0;
  puzzleKeyRef.current = {
    tab,
    solved,
    canGoPrev,
    onNext: handleNextPuzzle,
    onPrev: handlePrevPuzzle,
  };

  return (
    <TrainerLayout
      title={isRushPlaying ? 'Rush' : 'Puzzles'}
      subtitle={activeChapterTitle}
      progressText={progressText}
      progressPct={
        tab === 'rush'
          ? null
          : tab === 'exercises'
            ? Math.round(((exerciseIdx + (solved ? 1 : 0)) / Math.max(1, exercises.length)) * 100)
            : orderModes.find === 'sequential'
              ? Math.round(((findSeqIdx + (solved ? 1 : 0)) / Math.max(1, findPool.length)) * 100)
              : null
      }
      statusBadge={statsBadge}
      syncStatus={<SyncStatusPill />}
      filterTriggerLabel="Filter"
      focusMode={true}
      hideFeedbackOnDesktop={!solved && !feedback}
      filterContent={
        <div className="space-y-3">
          <div>
            <div className="mb-1 text-xs font-medium text-fg-muted">Courses</div>
            {multiCourseChecklist}
          </div>
          {chapterSelect(false)}
        </div>
      }
      topBanner={isRushPlaying && !actionError ? undefined : topBannerContent}
      board={
        <div className="flex items-stretch gap-2 w-full justify-center">
          {solved && tab !== 'rush' && analyzeOpen && (
            <EvalBar
              topLine={engineLines[0]}
              orientation={orientation}
              enabled={true}
            />
          )}
          <div className="flex-1 min-w-0 max-w-full">
            <ChessBoard
              fen={displayedBoardFen}
              orientation={orientation}
              interactive={
                previewStep
                  ? false
                  : tab === 'rush'
                    ? rushStatus === 'playing'
                    : !solved && (tab !== 'exercises' || isUserTurnInExercise)
              }
              lastMove={displayedBoardLastMove}
              arrows={previewStep ? [] : boardArrows}
              hintSquare={previewStep ? null : hintSquare}
              wrongFlashKey={wrongFlashKey}
              snapbackKey={snapbackKey}
              maxSizeClassName="max-w-full"
              onMove={
                tab === 'rush'
                  ? handleRushMove
                  : tab === 'exercises'
                    ? handleExerciseMove
                    : handleFindMove
              }
            />
          </div>
        </div>
      }
      feedbackStrip={feedbackStripContent}
      actionBar={
        tab === 'rush' ? (
          <div className="flex items-center justify-center gap-2">
            <Badge tone={rushTimeLeft <= 20 ? 'danger' : 'warn'} size="sm">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="tabular-nums font-semibold">{formatTimerClock(rushTimeLeft)}</span>
            </Badge>
            <div className="flex items-center gap-1 px-2" aria-label={`Strikes: ${rushStrikes} of 3`}>
              {[0, 1, 2].map((i) => (
                <XCircle
                  key={i}
                  className={`h-4 w-4 ${i < rushStrikes ? 'text-danger-text' : 'text-fg-muted/35'}`}
                  aria-hidden="true"
                />
              ))}
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setBoardFlipped((v) => !v)}
              aria-label="Flip board (F)"
            >
              <Repeat className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Flip</span>
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => dispatchSession({ type: 'END_RUSH' })}
            >
              <span>End Rush</span>
            </Button>
          </div>
        ) : (
        <div className="flex flex-wrap items-center gap-1.5 sm:justify-center sm:gap-2">
          {isSequentialMode && (
            <Button
              variant="secondary"
              size="sm"
              disabled={!canGoPrev}
              onClick={handlePrevPuzzle}
              aria-label="Previous Puzzle"
              title="Previous Puzzle"
              className="px-2 sm:px-2.5 shrink-0"
            >
              <ChevronLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Prev</span>
            </Button>
          )}
          <Button
            variant="warn"
            size="sm"
            disabled={solved}
            onClick={handleHint}
            aria-label="Hint (H)"
            title="Hint (H)"
            className="flex-1 sm:flex-initial px-2 sm:px-3"
          >
            <Lightbulb className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Hint</span>
            <Kbd>H</Kbd>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={solved}
            onClick={handleShowSolution}
            aria-label="Show Solution"
            className="flex-1 sm:flex-initial px-2 sm:px-3"
          >
            <Eye className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="sm:hidden">Solution</span>
            <span className="hidden sm:inline">Show Solution</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setBoardFlipped((v) => !v)}
            aria-label="Flip board (F)"
            title="Flip board (F)"
            className="px-2.5 sm:px-3 shrink-0"
          >
            <Repeat className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Flip</span>
            <Kbd>F</Kbd>
          </Button>
          {isSequentialMode && currentSeqIdx > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={handleResetSequential}
              aria-label="Restart from beginning"
              title="Restart from beginning"
              className="px-2 shrink-0"
            >
              <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
            </Button>
          )}
          {solved && (
            <Button
              variant={analyzeOpen ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => setAnalyzeOpen((v) => !v)}
              className="px-2 sm:px-3"
            >
              <Cpu className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{analyzeOpen ? 'Hide Stockfish' : 'Analyze with Stockfish'}</span>
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            onClick={handleNextPuzzle}
            aria-label="Next Puzzle"
            title="Next Puzzle (N)"
            className="flex-1 sm:flex-initial px-2 sm:px-3"
          >
            <span className="sm:hidden">Next</span>
            <span className="hidden sm:inline">Next Puzzle</span>
            <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
            <Kbd>N</Kbd>
          </Button>
        </div>
        )
      }
      sidePanel={
        <div className="flex-1 min-h-0 flex flex-col justify-between gap-3 p-3.5 style-editorial:px-0 style-console:p-2.5">
          <div className="space-y-3 overflow-y-auto">
            <div className="hidden md:flex items-center justify-between gap-2">
              <h2 className="om-display text-sm text-fg style-editorial:text-base">
                {activeChapterTitle}
              </h2>
              <span className="shrink-0 text-xs text-fg-muted tabular-nums style-console:om-mono">
                {progressText}
              </span>
            </div>

            <p className="hidden md:block text-xs text-fg-secondary leading-relaxed">
              {promptContent}
            </p>

            {exerciseContextNote && (
              <div className="rounded-control border border-border bg-surface-subtle px-2.5 py-2 text-xs text-fg-secondary leading-relaxed">
                <CommentText
                  text={exerciseContextNote}
                  anchorNodeId={commentAnchorNodeId}
                  anchorFen={commentAnchorFen}
                  anchorSan={commentAnchorSan}
                  parentNodeId={commentParentNodeId}
                  parentFen={commentParentFen}
                  activeFen={displayedBoardFen}
                  onSelectLine={(p) =>
                    setCommentPreview({ steps: p.steps, stepIndex: p.stepIndex })
                  }
                  compact
                />
              </div>
            )}

            {stats && (
              <StatBand columns={3} compact>
                <Stat label="Puzzle Elo" value={puzzleElo} tone="accent" />
                <Stat label="Streak" value={stats.currentStreak} tone="warn" />
                <Stat
                  label="Accuracy"
                  value={stats.accuracy !== null ? `${stats.accuracy}%` : '—'}
                />
              </StatBand>
            )}

            {solved && tab !== 'rush' && analyzeOpen && (
              <EnginePanel
                enabled={analyzeOpen}
                onToggle={() => setAnalyzeOpen((v) => !v)}
                depth={engineDepth}
                onDepthChange={setEngineDepth}
                multiPv={engineMultiPv}
                onMultiPvChange={setEngineMultiPv}
                lines={engineLines}
                searching={engineSearching}
                error={engineError}
              />
            )}
          </div>

          <div className="pt-2.5 border-t border-border flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
            <Link
              to={
                tab === 'rush'
                  ? `/viewer/${activeRushPuzzle!.courseId}?chapterIdx=${activeRushPuzzle!.chapterIdx}&nodeId=${encodeURIComponent(activeRushPuzzle!.nodeId)}`
                  : tab === 'exercises'
                    ? `/viewer/${activeExercise!.courseId}?chapterIdx=${activeExercise!.chapterIdx}`
                    : `/viewer/${activeFind!.courseId}?chapterIdx=${activeFind!.chapterIdx}&nodeId=${encodeURIComponent(activeFind!.nodeId)}`
              }
              className="inline-flex items-center rounded-chip text-fg-muted hover:text-accent-text transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas"
            >
              Open in Viewer →
            </Link>
            {tab === 'exercises' &&
              activeExercise &&
              activeExercise.courseId !== SYSTEM_MISTAKES_COURSE_ID &&
              activeExercise.solutionPath.length >= 2 && (
                <Button
                  variant={activeExercise.firstMoveAuto ? 'primary' : 'secondary'}
                  size="xs"
                  disabled={togglingFirstAuto}
                  onClick={() => void handleToggleFirstMoveAuto()}
                  title="Toggle whether ply 1 auto-plays as the opponent's setup move"
                >
                  <span>
                    {togglingFirstAuto
                      ? 'Saving…'
                      : `1st move auto: ${activeExercise.firstMoveAuto ? 'On' : 'Off'}`}
                  </span>
                </Button>
              )}
            {tab === 'exercises' && activeExercise?.mistakeEventId && (
              <Button
                variant="secondary"
                size="xs"
                disabled={
                  flaggingTag || flaggedMistakeIds.has(activeExercise.mistakeEventId)
                }
                onClick={() => void handleFlagMistakeTag()}
              >
                <Flag className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>
                  {flaggedMistakeIds.has(activeExercise.mistakeEventId)
                    ? 'Tag flagged'
                    : flaggingTag
                      ? 'Flagging…'
                      : 'This tag is wrong'}
                </span>
              </Button>
            )}
            {backgroundLoading && (
              <span className="inline-flex items-center gap-1 text-fg-muted">
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                <span>Loading more…</span>
              </span>
            )}
          </div>
        </div>
      }
    />
  );
}
