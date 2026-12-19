import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  Eye,
  Flag,
  Flame,
  Lightbulb,
  Loader2,
  Puzzle,
  Repeat,
  RotateCcw,
} from 'lucide-react';
import { normalizeCastlingUci } from '@shared/analysis';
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
const MAX_SEQ_PROGRESS_ENTRIES = 50;

function readInitialTab(params: URLSearchParams): 'exercises' | 'find' {
  const urlTab = params.get('tab');
  if (urlTab === 'find') return 'find';
  if (urlTab === 'exercises') return 'exercises';
  try {
    return localStorage.getItem(ACTIVE_TAB_STORAGE_KEY) === 'find' ? 'find' : 'exercises';
  } catch {
    return 'exercises';
  }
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

function parseCourseIdsFromSearchParams(params: URLSearchParams): string[] {
  const multi = params.get('courseIds');
  if (multi) {
    return multi
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s !== 'all');
  }
  const single = params.get('courseId');
  if (single && single !== 'all') {
    return [single];
  }
  return [];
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

  const initialCourseIds = useMemo(
    () => parseCourseIdsFromSearchParams(searchParams),
    // Only parse initial URL on mount / external URL change
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searchParams.get('courseId'), searchParams.get('courseIds')],
  );

  const [tab, setTab] = useState<'exercises' | 'find'>(() => readInitialTab(searchParams));
  const [orderModes, setOrderModes] = useState<{ exercises: PuzzleOrderMode; find: PuzzleOrderMode }>(
    () => readSavedOrderModes(),
  );
  const [includeAllChapters, setIncludeAllChapters] = useState<boolean>(() => readSavedIncludeAll());
  const [courses, setCourses] = useState<CourseSummary[]>([]);
  const [selectedCourseIds, setSelectedCourseIds] = useState<string[]>(initialCourseIds);
  const [coursePickerOpen, setCoursePickerOpen] = useState(false);
  const coursePickerRef = useRef<HTMLDivElement | null>(null);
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

  const [solved, setSolved] = useState(false);
  const [failedAttempt, setFailedAttempt] = useState(false);
  const [hintSquare, setHintSquare] = useState<string | null>(null);
  const [solutionArrow, setSolutionArrow] = useState<BoardArrow | null>(null);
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
  const loadSeqRef = useRef(0);
  const lapsesRef = useRef<Record<string, number>>({});
  const rawLoadedCoursesRef = useRef<Array<RawLoadedCourse | undefined>>([]);
  const includeAllRef = useRef(includeAllChapters);
  includeAllRef.current = includeAllChapters;
  const orderMode = orderModes[tab];
  const seqRestoredKeyRef = useRef<string>('');

  const selectedCourseIdsKey = useMemo(
    () => [...selectedCourseIds].sort().join(','),
    [selectedCourseIds],
  );
  const initialCourseIdsKey = useMemo(
    () => [...initialCourseIds].sort().join(','),
    [initialCourseIds],
  );

  useEffect(() => {
    if (initialCourseIdsKey !== selectedCourseIdsKey) {
      setSelectedCourseIds(initialCourseIds);
      setSelectedChapterIdx('all');
    }
  }, [initialCourseIds, initialCourseIdsKey, selectedCourseIdsKey]);

  useEffect(() => {
    if (!coursePickerOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (coursePickerRef.current && !coursePickerRef.current.contains(e.target as Node)) {
        setCoursePickerOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCoursePickerOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [coursePickerOpen]);

  const loadData = useCallback(async () => {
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
    setSolved(false);
    setFailedAttempt(false);
    setHintSquare(null);
    setSolutionArrow(null);
    setFeedback(null);
    rawLoadedCoursesRef.current = [];
    seqRestoredKeyRef.current = '';

    try {
      const activeCourseIds = selectedCourseIdsKey ? selectedCourseIdsKey.split(',') : [];
      const singleCourseId =
        activeCourseIds.length === 1 ? activeCourseIds[0]! : undefined;
      const [courseRes, puzzleStats] = await Promise.all([
        (
          api.getCourses as (opts?: {
            includeSystem?: boolean;
          }) => Promise<{ courses: CourseSummary[] }>
        )({ includeSystem: true }),
        api.getPuzzleStats(singleCourseId),
      ]);
      if (loadSeqRef.current !== seq) return;

      lapsesRef.current = puzzleStats.lapsesByCardKey;
      setCourses(courseRes.courses);
      setStats(puzzleStats);

      const selectedSet = new Set(activeCourseIds);
      const targetCourses =
        activeCourseIds.length === 0
          ? courseRes.courses
          : courseRes.courses.filter((c) => selectedSet.has(c.id));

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
  }, [selectedCourseIdsKey]);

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
    () => buildSeqSelectionKey(tab, selectedCourseIds, selectedChapterIdx, includeAllChapters),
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
          setSolved(true);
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
        setSolved(true);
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
        setSolved(true);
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
      setFailedAttempt(true);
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
      setSolved(true);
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
      setFailedAttempt(true);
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
      if (expected) setHintSquare(expected.uci.slice(0, 2));
    } else if (tab === 'find' && activeFind) {
      setHintSquare(activeFind.expectedUci.slice(0, 2));
    }
  }, [solved, tab, activeExercise, exStepIdx, activeFind]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isModalOpen()) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'f' || e.key === 'F') {
        setBoardFlipped((v) => !v);
      } else if ((e.key === 'h' || e.key === 'H') && !solved) {
        handleHint();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleHint, solved]);

  const handleShowSolution = () => {
    if (solved) return;
    setFailedAttempt(true);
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
      setSolved(true);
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
      setSolved(true);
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
    setSolved(false);
    setFailedAttempt(false);
    setBoardFlipped(false);
    setHintSquare(null);
    setSolutionArrow(null);
    setFeedback(null);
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

      setSolved(false);
      setFailedAttempt(false);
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

  const boardFen = useMemo(() => {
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
  }, [tab, activeExercise, exStepIdx, activeFind]);

  const boardLastMove = useMemo((): [string, string] | null => {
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
  }, [tab, activeExercise, exStepIdx, activeFind]);

  const boardArrows = useMemo<BoardArrow[]>(
    () => (solutionArrow ? [solutionArrow] : []),
    [solutionArrow],
  );

  const syncCourseSelectionUrl = (nextIds: string[]) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('courseId');
    nextParams.delete('courseIds');
    if (nextIds.length === 1) {
      nextParams.set('courseId', nextIds[0]!);
    } else if (nextIds.length > 1) {
      nextParams.set('courseIds', nextIds.join(','));
    }
    setSearchParams(nextParams, { replace: true });
  };

  const handleCoursesChange = (nextIds: string[]) => {
    setSelectedCourseIds(nextIds);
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
    setSolved(false);
    setFailedAttempt(false);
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

  const handleTabChange = (nextTab: 'exercises' | 'find') => {
    setTab(nextTab);
    try {
      localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, nextTab);
    } catch {
      // ignore storage errors
    }
    const nextParams = new URLSearchParams(searchParams);
    if (nextTab === 'find') {
      nextParams.set('tab', 'find');
    } else {
      nextParams.delete('tab');
    }
    setSearchParams(nextParams, { replace: true });
    setSolved(false);
    setFailedAttempt(false);
    setBoardFlipped(false);
    setExStepIdx(0);
    setHintSquare(null);
    setSolutionArrow(null);
    setFeedback(null);
  };

  if (loading) {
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
      className="grid grid-cols-2 w-full sm:inline-flex sm:w-auto"
    >
      <button
        type="button"
        role="tab"
        aria-selected={tab === 'exercises'}
        onClick={() => handleTabChange('exercises')}
        className={segmentedItemClasses(tab === 'exercises', 'px-2.5 sm:px-3 py-1.5')}
      >
        Course Exercises ({exercises.length})
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={tab === 'find'}
        onClick={() => handleTabChange('find')}
        className={segmentedItemClasses(tab === 'find', 'px-2.5 sm:px-3 py-1.5')}
      >
        Find the Move ({findPool.length})
      </button>
    </SegmentedControl>
  );

  const inlineDesktopFilters = (
    <div className="hidden md:flex items-center gap-2">
      <div className="relative" ref={coursePickerRef}>
        <button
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
          <div className="absolute right-0 z-40 mt-1.5 w-72 rounded-panel border border-border-strong bg-surface p-2 shadow-3">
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
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        {modeTabs}
        {inlineDesktopFilters}
      </div>
      {orderAndScopeBar}
    </div>
  );

  const hasActivePuzzle =
    (tab === 'exercises' && Boolean(activeExercise)) || (tab === 'find' && Boolean(activeFind));

  if (!hasActivePuzzle) {
    return (
      <div className="om-enter space-y-6 style-console:space-y-3">
        <PageHeader
          title="Puzzles"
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
    tab === 'exercises' ? activeExercise!.chapterTitle : activeFind!.chapterTitle;
  const activeUserColor =
    tab === 'exercises' ? activeExercise!.userColor : activeFind!.userColor;
  const activeSideLabel = activeUserColor === 'white' ? 'White' : 'Black';
  const progressText =
    tab === 'exercises'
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

  const feedbackStripContent =
    solved || feedback ? (
      <div className="space-y-2">
        {solved && (
          <FeedbackBanner kind="success" compact>
            <span className="font-semibold">Puzzle complete!</span>
          </FeedbackBanner>
        )}
        {feedback && (
          <FeedbackBanner kind={feedback.kind} compact>
            <span className="font-medium">{feedback.text}</span>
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

  return (
    <TrainerLayout
      title="Puzzles"
      subtitle={activeChapterTitle}
      progressText={progressText}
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
      topBanner={topBannerContent}
      board={
        <ChessBoard
          fen={boardFen}
          orientation={orientation}
          interactive={!solved && (tab !== 'exercises' || isUserTurnInExercise)}
          lastMove={boardLastMove}
          arrows={boardArrows}
          hintSquare={hintSquare}
          wrongFlashKey={wrongFlashKey}
          snapbackKey={snapbackKey}
          maxSizeClassName="max-w-full"
          onMove={tab === 'exercises' ? handleExerciseMove : handleFindMove}
        />
      }
      feedbackStrip={feedbackStripContent}
      actionBar={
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
          <Button
            variant="primary"
            size="sm"
            onClick={handleNextPuzzle}
            aria-label="Next Puzzle"
            className="flex-1 sm:flex-initial px-2 sm:px-3"
          >
            <span className="sm:hidden">Next</span>
            <span className="hidden sm:inline">Next Puzzle</span>
            <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
          </Button>
        </div>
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
                {exerciseContextNote}
              </div>
            )}

            {stats && (
              <StatBand columns={3} compact>
                <Stat label="Streak" value={stats.currentStreak} tone="warn" />
                <Stat
                  label="Accuracy"
                  value={stats.accuracy !== null ? `${stats.accuracy}%` : '—'}
                />
                <Stat label="Solved" value={stats.totalSolved} tone="accent" />
              </StatBand>
            )}
          </div>

          <div className="pt-2.5 border-t border-border flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
            <Link
              to={
                tab === 'exercises'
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
