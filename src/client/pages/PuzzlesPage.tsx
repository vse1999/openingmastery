import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, Eye, Flag, Flame, Lightbulb, Loader2, Puzzle, Repeat } from 'lucide-react';
import { normalizeCastlingUci } from '@shared/analysis';
import { Rating } from '@shared/fsrs';
import { formatNags } from '@shared/nags';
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
  type CourseIndex,
  type CourseSummary,
  type PuzzleStats,
} from '@shared/types';
import { api, runPool } from '../api/client';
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
import { isModalOpen } from '../hooks/useModalDialog';
import { useSettings } from '../hooks/useSettings';
import { useSound } from '../hooks/useSound';

export function PuzzlesPage() {
  const [searchParams] = useSearchParams();
  const { settings } = useSettings();
  const { play } = useSound();

  const paramCourseId = searchParams.get('courseId') ?? 'all';

  const [tab, setTab] = useState<'exercises' | 'find'>('exercises');
  const [courses, setCourses] = useState<CourseSummary[]>([]);
  const [selectedCourseId, setSelectedCourseId] = useState<string>(paramCourseId);
  const [selectedChapterIdx, setSelectedChapterIdx] = useState<string>('all');
  const [selectedCourseIndex, setSelectedCourseIndex] = useState<CourseIndex | null>(null);
  const [allExercises, setAllExercises] = useState<ExercisePuzzle[]>([]);
  const [allFindPool, setAllFindPool] = useState<FindTheMovePuzzle[]>([]);
  const [stats, setStats] = useState<PuzzleStats | null>(null);

  const [exerciseIdx, setExerciseIdx] = useState(0);
  const [exStepIdx, setExStepIdx] = useState(0);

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
  const loadSeqRef = useRef(0);
  const lapsesRef = useRef<Record<string, number>>({});

  useEffect(() => {
    setSelectedCourseId(paramCourseId);
    setSelectedChapterIdx('all');
  }, [paramCourseId]);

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
    setCurrentFind(null);
    setSeenFindIds(new Set());
    setSolved(false);
    setFailedAttempt(false);
    setHintSquare(null);
    setSolutionArrow(null);
    setFeedback(null);

    try {
      const [courseRes, puzzleStats] = await Promise.all([
        (
          api.getCourses as (opts?: {
            includeSystem?: boolean;
          }) => Promise<{ courses: CourseSummary[] }>
        )({ includeSystem: true }),
        api.getPuzzleStats(selectedCourseId === 'all' ? undefined : selectedCourseId),
      ]);
      if (loadSeqRef.current !== seq) return;

      lapsesRef.current = puzzleStats.lapsesByCardKey;
      setCourses(courseRes.courses);
      setStats(puzzleStats);

      const targetCourses =
        selectedCourseId === 'all'
          ? courseRes.courses
          : courseRes.courses.filter((c) => c.id === selectedCourseId);

      if (targetCourses.length === 0) {
        setLoading(false);
        return;
      }

      const isMultiCourse = selectedCourseId === 'all' && targetCourses.length > 1;
      let hasShownFirst = false;
      let hasPickedFind = false;
      let completedCount = 0;

      await runPool(targetCourses, 2, async (course) => {
        const idx = await api.getCourseIndex(course.id);
        if (loadSeqRef.current !== seq) return;
        const [rawChapters, editsRes] = await Promise.all([
          api.loadAllCourseChapters(idx),
          api.getNodeEdits(course.id),
        ]);
        if (loadSeqRef.current !== seq) return;

        const prepared = await trainingWorkerClient.preparePuzzlesCourse({
          courseId: course.id,
          courseIndex: idx,
          chapters: rawChapters,
          nodeEdits: editsRes.nodeEdits,
          lapsesByCardKey: puzzleStats.lapsesByCardKey,
        });
        if (loadSeqRef.current !== seq) return;

        completedCount++;
        if (selectedCourseId !== 'all') {
          setSelectedCourseIndex(idx);
        }

        if (prepared.exercises.length > 0) {
          setAllExercises((prev) => [...prev, ...prepared.exercises]);
        }
        if (prepared.findPool.length > 0) {
          setAllFindPool((prev) => [...prev, ...prepared.findPool]);
          if (!hasPickedFind) {
            const firstFind = sampleWeightedPuzzle(prepared.findPool);
            if (firstFind) {
              hasPickedFind = true;
              setCurrentFind(firstFind);
              setSeenFindIds(new Set([firstFind.id]));
            }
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
  }, [selectedCourseId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const chapterOptions = useMemo(() => {
    if (selectedCourseId === 'all' || !selectedCourseIndex) return [];
    return selectedCourseIndex.chapters.map((m) => ({ idx: m.idx, title: m.title }));
  }, [selectedCourseId, selectedCourseIndex]);

  const exercises = useMemo(() => {
    if (selectedChapterIdx === 'all') return allExercises;
    const chNum = Number(selectedChapterIdx);
    return allExercises.filter((ex) => ex.chapterIdx === chNum);
  }, [allExercises, selectedChapterIdx]);

  const findPool = useMemo(() => {
    if (selectedChapterIdx === 'all') return allFindPool;
    const chNum = Number(selectedChapterIdx);
    return allFindPool.filter((p) => p.chapterIdx === chNum);
  }, [allFindPool, selectedChapterIdx]);

  const activeExercise = exercises[exerciseIdx] ?? null;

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
          statsCourseId: selectedCourseId === 'all' ? undefined : selectedCourseId,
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
    [selectedCourseId],
  );

  // Auto-play opponent reply in multi-move Course Exercises
  useEffect(() => {
    if (tab !== 'exercises' || !activeExercise || solved) return;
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
      setFeedback(null);
      if (exStepIdx + 1 >= activeExercise.solutionPath.length) {
        setExStepIdx((s) => s + 1);
        setSolved(true);
        play('complete');
        setFeedback({ kind: 'info', text: expected.comments.join(' ') || 'Solved!' });
        void recordResult(activeExercise.courseId, activeExercise.cardId, !failedAttempt);
      } else {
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
    if (!currentFind || solved) return;
    if (uci === currentFind.expectedUci) {
      play('complete');
      setSolved(true);
      setHintSquare(null);
      setSolutionArrow({
        orig: currentFind.expectedUci.slice(0, 2),
        dest: currentFind.expectedUci.slice(2, 4),
        brush: 'green',
      });
      setFeedback({
        kind: 'info',
        text: `${currentFind.expectedSan}${formatNags(currentFind.nags)}${
          currentFind.comment ? ` — ${currentFind.comment}` : ' — Correct!'
        }`,
      });
      void recordResult(currentFind.courseId, currentFind.cardId, !failedAttempt);
    } else if (currentFind.alternativeUcis.includes(uci)) {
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
  }, [currentFind, solved, play, recordResult, failedAttempt]);

  const handleHint = useCallback(() => {
    if (solved) return;
    if (tab === 'exercises' && activeExercise) {
      const expected = activeExercise.solutionPath[exStepIdx];
      if (expected) setHintSquare(expected.uci.slice(0, 2));
    } else if (tab === 'find' && currentFind) {
      setHintSquare(currentFind.expectedUci.slice(0, 2));
    }
  }, [solved, tab, activeExercise, exStepIdx, currentFind]);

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
      const comment = expected?.comments.join(' ').trim();
      setSolved(true);
      setHintSquare(null);
      setFeedback({
        kind: 'info',
        text: `Solution: ${lineSan}${comment ? ` — ${comment}` : ''}`.trim(),
      });
      void recordResult(activeExercise.courseId, activeExercise.cardId, false);
    } else if (tab === 'find' && currentFind) {
      setSolutionArrow({
        orig: currentFind.expectedUci.slice(0, 2),
        dest: currentFind.expectedUci.slice(2, 4),
        brush: 'green',
      });
      setSolved(true);
      setFeedback({
        kind: 'info',
        text: `Solution: ${currentFind.expectedSan}${
          currentFind.comment ? ` — ${currentFind.comment}` : ''
        }`,
      });
      void recordResult(currentFind.courseId, currentFind.cardId, false);
    }
  };

  const handleNextPuzzle = () => {
    setSolved(false);
    setFailedAttempt(false);
    setBoardFlipped(false);
    setHintSquare(null);
    setSolutionArrow(null);
    setFeedback(null);

    if (tab === 'exercises') {
      if (exercises.length > 0) {
        if (selectedCourseId === SYSTEM_MISTAKES_COURSE_ID) {
          setExerciseIdx((i) =>
            pickNextWeightedExerciseIdx(exercises, i, stats?.lapsesByCardKey ?? {}),
          );
        } else {
          setExerciseIdx((i) => (i + 1) % exercises.length);
        }
        setExStepIdx(0);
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

  const boardFen = useMemo(() => {
    if (tab === 'exercises' && activeExercise) {
      if (exStepIdx === 0) return activeExercise.startFen;
      return (
        activeExercise.solutionPath[exStepIdx - 1]?.fen ?? activeExercise.startFen
      );
    }
    if (tab === 'find' && currentFind) {
      return currentFind.positionFen;
    }
    return 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  }, [tab, activeExercise, exStepIdx, currentFind]);

  const boardLastMove = useMemo((): [string, string] | null => {
    if (tab === 'exercises' && activeExercise && exStepIdx > 0) {
      const prev = activeExercise.solutionPath[exStepIdx - 1];
      if (prev && prev.uci.length >= 4 && !prev.isNullMove) {
        return [prev.uci.slice(0, 2), prev.uci.slice(2, 4)];
      }
      return null;
    }
    if (tab === 'find' && currentFind?.lastMoveUci && currentFind.lastMoveUci.length >= 4) {
      return [currentFind.lastMoveUci.slice(0, 2), currentFind.lastMoveUci.slice(2, 4)];
    }
    return null;
  }, [tab, activeExercise, exStepIdx, currentFind]);

  const boardArrows = useMemo<BoardArrow[]>(
    () => (solutionArrow ? [solutionArrow] : []),
    [solutionArrow],
  );

  const handleCourseChange = (courseId: string) => {
    setSelectedCourseId(courseId);
    setSelectedChapterIdx('all');
    setBoardFlipped(false);
  };

  const handleChapterChange = (chapterIdx: string) => {
    setSelectedChapterIdx(chapterIdx);
    setBoardFlipped(false);
    setExerciseIdx(0);
    setExStepIdx(0);
    setSolved(false);
    setFailedAttempt(false);
    setHintSquare(null);
    setSolutionArrow(null);
    setFeedback(null);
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
        <Card padding="lg" className="space-y-4 text-center">
          <FeedbackBanner kind="error">{error}</FeedbackBanner>
          <div className="flex justify-center gap-3">
            <Button variant="primary" onClick={() => void loadData()}>
              Retry
            </Button>
            <Link to="/" className={buttonClasses({ variant: 'secondary', size: 'md' })}>
              Back to Library
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  const courseSelect = (compact?: boolean) => (
    <Select
      label="Course"
      aria-label="Filter course for puzzles"
      value={selectedCourseId}
      onChange={(e) => handleCourseChange(e.target.value)}
      wrapperClassName={compact ? 'min-w-[180px]' : undefined}
      className={compact ? 'min-h-[34px] py-1 text-xs' : undefined}
    >
      <option value="all">All courses</option>
      {courses.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </Select>
  );

  const chapterSelect = (compact?: boolean) =>
    courses.length > 0 ? (
      <Select
        label="Chapter"
        aria-label="Filter chapter for puzzles"
        disabled={selectedCourseId === 'all' || chapterOptions.length === 0}
        value={selectedCourseId === 'all' ? 'all' : selectedChapterIdx}
        onChange={(e) => handleChapterChange(e.target.value)}
        wrapperClassName={compact ? 'min-w-[180px] max-w-[240px]' : undefined}
        className={compact ? 'min-h-[34px] py-1 text-xs' : undefined}
      >
        {selectedCourseId === 'all' ? (
          <option value="all">Pick a course first</option>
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
    <div className="flex items-center gap-2 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs">
      <span className="flex items-center gap-1 font-semibold text-warn-text">
        <Flame className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{stats.currentStreak}</span>
        <span className="hidden sm:inline">streak</span>
      </span>
      <span className="hidden sm:inline text-fg-muted">
        {stats.accuracy !== null ? `${stats.accuracy}% acc` : 'No attempts'}
      </span>
    </div>
  ) : null;

  const modeTabs = (
    <div
      role="tablist"
      aria-label="Puzzle mode"
      className="grid grid-cols-2 w-full sm:inline-flex sm:w-auto rounded-xl border border-border bg-surface p-1 text-xs font-medium"
    >
      <button
        type="button"
        role="tab"
        aria-selected={tab === 'exercises'}
        onClick={() => handleTabChange('exercises')}
        className={`rounded-lg px-2.5 sm:px-3 py-1.5 transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas ${
          tab === 'exercises'
            ? 'bg-accent text-accent-fg font-semibold'
            : 'text-fg-muted hover:text-fg'
        }`}
      >
        Course Exercises ({exercises.length})
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={tab === 'find'}
        onClick={() => handleTabChange('find')}
        className={`rounded-lg px-2.5 sm:px-3 py-1.5 transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas ${
          tab === 'find'
            ? 'bg-accent text-accent-fg font-semibold'
            : 'text-fg-muted hover:text-fg'
        }`}
      >
        Find the Move ({findPool.length})
      </button>
    </div>
  );

  const inlineDesktopFilters = (
    <div className="hidden md:flex items-center gap-2">
      <select
        aria-label="Filter course for puzzles"
        value={selectedCourseId}
        onChange={(e) => handleCourseChange(e.target.value)}
        className="max-w-[180px] rounded-lg border border-border-strong bg-surface-control px-2.5 py-1.5 text-xs font-medium text-fg focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
      >
        <option value="all">All courses</option>
        {courses.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      {courses.length > 0 && (
        <select
          aria-label="Filter chapter for puzzles"
          disabled={selectedCourseId === 'all' || chapterOptions.length === 0}
          value={selectedCourseId === 'all' ? 'all' : selectedChapterIdx}
          onChange={(e) => handleChapterChange(e.target.value)}
          className="max-w-[210px] rounded-lg border border-border-strong bg-surface-control px-2.5 py-1.5 text-xs font-medium text-fg disabled:opacity-40 focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
        >
          {selectedCourseId === 'all' ? (
            <option value="all">Pick a course first</option>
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
        </select>
      )}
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
    </div>
  );

  const hasActivePuzzle =
    (tab === 'exercises' && Boolean(activeExercise)) || (tab === 'find' && Boolean(currentFind));

  if (!hasActivePuzzle) {
    return (
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-fg">Puzzles</h1>
            <p className="text-xs text-fg-muted">
              Course exercises and weighted &ldquo;Find the Move&rdquo; drills
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            {statsBadge}
            {courseSelect(true)}
            {chapterSelect(true)}
          </div>
        </div>

        {topBannerContent}

        <Card padding="lg" className="py-10 text-center space-y-2">
          <Puzzle className="mx-auto h-10 w-10 text-fg-muted" aria-hidden="true" />
          <p className="text-sm font-medium text-fg">
            {tab === 'exercises'
              ? 'No exercise chapters detected in the selected course(s).'
              : 'No positions available for Find the Move.'}
          </p>
          <p className="text-xs text-fg-muted">
            {tab === 'exercises'
              ? 'Try the "Find the Move" tab or import a PGN with SetUp/FEN or Exercise headers.'
              : 'Import a course with moves to practice Find the Move.'}
          </p>
        </Card>
      </div>
    );
  }

  const activeChapterTitle =
    tab === 'exercises' ? activeExercise!.chapterTitle : currentFind!.chapterTitle;
  const activeUserColor =
    tab === 'exercises' ? activeExercise!.userColor : currentFind!.userColor;
  const activeSideLabel = activeUserColor === 'white' ? 'White' : 'Black';
  const progressText =
    tab === 'exercises'
      ? `Exercise ${exerciseIdx + 1} / ${exercises.length}`
      : `Position ${seenFindIds.size} / ${findPool.length}`;

  const promptContent = (
    <>
      {tab === 'find' && currentFind?.lastMoveSan
        ? `Opponent played ${currentFind.lastMoveSan}. `
        : ''}
      Find the best move for <strong className="font-semibold text-fg">{activeSideLabel}</strong>.
    </>
  );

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
      <div className="rounded-xl border border-border bg-surface px-3 py-2 text-xs text-fg-secondary">
        {promptContent}
      </div>
    );

  const orientation = boardFlipped
    ? activeUserColor === 'white'
      ? 'black'
      : 'white'
    : activeUserColor;

  return (
    <TrainerLayout
      title="Puzzles"
      subtitle={activeChapterTitle}
      progressText={progressText}
      statusBadge={statsBadge}
      syncStatus={<SyncStatusPill />}
      filterTriggerLabel="Filter"
      focusMode={true}
      filterContent={
        <div className="space-y-3">
          {courseSelect(false)}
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
          maxSizeClassName="max-w-[min(100%,50svh,460px)] sm:max-w-[min(100%,54svh,480px)] md:max-w-[min(100%,calc(100svh-11rem),560px)]"
          onMove={tab === 'exercises' ? handleExerciseMove : handleFindMove}
        />
      }
      feedbackStrip={feedbackStripContent}
      actionBar={
        <div className="flex items-center gap-1.5 sm:justify-center sm:gap-2">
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
          </Button>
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
        <Card padding="md" className="flex-1 min-h-0 flex flex-col justify-between gap-3">
          <div className="space-y-3">
            <div className="hidden md:flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-fg">{activeChapterTitle}</h2>
              <span className="shrink-0 text-xs text-fg-muted">{progressText}</span>
            </div>

            <p className="hidden md:block text-xs text-fg-secondary">{promptContent}</p>

            {stats && (
              <div className="grid grid-cols-3 gap-2 rounded-xl border border-border bg-surface-subtle p-2.5 text-center">
                <div>
                  <div className="text-xs font-semibold text-warn-text">{stats.currentStreak}</div>
                  <div className="text-xs text-fg-muted">Streak</div>
                </div>
                <div>
                  <div className="text-xs font-semibold text-fg">
                    {stats.accuracy !== null ? `${stats.accuracy}%` : '—'}
                  </div>
                  <div className="text-xs text-fg-muted">Accuracy</div>
                </div>
                <div>
                  <div className="text-xs font-semibold text-accent-text">{stats.totalSolved}</div>
                  <div className="text-xs text-fg-muted">Solved</div>
                </div>
              </div>
            )}
          </div>

          <div className="pt-2 border-t border-border flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
            <Link
              to={
                tab === 'exercises'
                  ? `/viewer/${activeExercise!.courseId}?chapterIdx=${activeExercise!.chapterIdx}`
                  : `/viewer/${currentFind!.courseId}?chapterIdx=${currentFind!.chapterIdx}&nodeId=${encodeURIComponent(currentFind!.nodeId)}`
              }
              className="inline-flex items-center rounded-md text-fg-muted hover:text-accent-text transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas"
            >
              Open in Viewer →
            </Link>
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
        </Card>
      }
    />
  );
}
