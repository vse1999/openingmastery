import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Eye, Flame, Lightbulb, Puzzle, Repeat } from 'lucide-react';
import { resolveChapterColor } from '@shared/colorDetect';
import { Rating } from '@shared/fsrs';
import { formatNags } from '@shared/nags';
import {
  buildFindTheMovePool,
  computeFindMoveWeight,
  extractExercisePuzzle,
  sampleWeightedPuzzle,
  type ExercisePuzzle,
  type FindTheMovePuzzle,
} from '@shared/puzzles';
import { applyNodeEditsToChapters } from '@shared/training';
import type {
  BoardArrow,
  ChapterData,
  CourseColor,
  CourseIndex,
  CourseSummary,
  PuzzleStats,
} from '@shared/types';
import { api, runPool } from '../api/client';
import { ChessBoard } from '../components/ChessBoard';
import { useSettings } from '../hooks/useSettings';
import { useSound } from '../hooks/useSound';

interface LoadedPuzzleCourseBundle {
  course: CourseSummary;
  idx: CourseIndex;
  allCourseChapters: ChapterData[];
}

export function PuzzlesPage() {
  const [searchParams] = useSearchParams();
  const { settings } = useSettings();
  const { play } = useSound();

  const paramCourseId = searchParams.get('courseId') ?? 'all';

  const [tab, setTab] = useState<'exercises' | 'find'>('exercises');
  const [courses, setCourses] = useState<CourseSummary[]>([]);
  const [selectedCourseId, setSelectedCourseId] = useState<string>(paramCourseId);
  const [selectedChapterIdx, setSelectedChapterIdx] = useState<string>('all');
  const [courseBundles, setCourseBundles] = useState<LoadedPuzzleCourseBundle[]>([]);
  const [stats, setStats] = useState<PuzzleStats | null>(null);

  const [exerciseIdx, setExerciseIdx] = useState(0);
  const [exStepIdx, setExStepIdx] = useState(0);

  const [findPool, setFindPool] = useState<FindTheMovePuzzle[]>([]);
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
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const loadSeqRef = useRef(0);
  const lapsesRef = useRef<Record<string, number>>({});

  useEffect(() => {
    setSelectedCourseId(paramCourseId);
    setSelectedChapterIdx('all');
  }, [paramCourseId]);

  const loadData = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    setActionError(null);
    try {
      const [courseRes, puzzleStats] = await Promise.all([
        api.getCourses(),
        api.getPuzzleStats(selectedCourseId === 'all' ? undefined : selectedCourseId),
      ]);
      if (loadSeqRef.current !== seq) return;

      const targetCourses =
        selectedCourseId === 'all'
          ? courseRes.courses
          : courseRes.courses.filter((c) => c.id === selectedCourseId);

      const loaded: LoadedPuzzleCourseBundle[] = new Array(targetCourses.length);
      await runPool(targetCourses, 2, async (course, i) => {
        const idx = await api.getCourseIndex(course.id);
        const [rawChapters, editsRes] = await Promise.all([
          api.loadAllCourseChapters(idx),
          api.getNodeEdits(course.id),
        ]);
        const allCourseChapters = applyNodeEditsToChapters(rawChapters, editsRes.nodeEdits);
        loaded[i] = { course, idx, allCourseChapters };
      });
      if (loadSeqRef.current !== seq) return;

      lapsesRef.current = puzzleStats.lapsesByCardKey;
      setCourses(courseRes.courses);
      setStats(puzzleStats);
      setCourseBundles(loaded);
    } catch (err) {
      if (loadSeqRef.current !== seq) return;
      setError(err instanceof Error ? err.message : 'Failed to load puzzles');
    } finally {
      if (loadSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [selectedCourseId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const chapterOptions = useMemo(() => {
    if (selectedCourseId === 'all') return [];
    const bundle = courseBundles.find((b) => b.course.id === selectedCourseId);
    return bundle ? bundle.idx.chapters.map((m) => ({ idx: m.idx, title: m.title })) : [];
  }, [courseBundles, selectedCourseId]);

  const { exercises, initialFindPool } = useMemo(() => {
    const exList: ExercisePuzzle[] = [];
    const ftmList: FindTheMovePuzzle[] = [];
    const lapses = lapsesRef.current;

    for (const { course, idx, allCourseChapters } of courseBundles) {
      const chapters: ChapterData[] = [];
      const colors: Record<number, CourseColor> = {};

      for (const ch of allCourseChapters) {
        if (selectedChapterIdx !== 'all' && Number(selectedChapterIdx) !== ch.idx) continue;
        const meta = idx.chapters[ch.idx];
        chapters.push(ch);
        const effColor = resolveChapterColor(idx.color, meta?.colorOverride, meta?.detectedColor);
        colors[ch.idx] = effColor;

        const ex = extractExercisePuzzle(course.id, ch, effColor);
        if (ex) exList.push(ex);
      }

      ftmList.push(...buildFindTheMovePool(course.id, chapters, colors, lapses));
    }

    return { exercises: exList, initialFindPool: ftmList };
  }, [courseBundles, selectedChapterIdx]);

  useEffect(() => {
    setExerciseIdx(0);
    setExStepIdx(0);
    setFindPool(initialFindPool);
    const firstFind = sampleWeightedPuzzle(initialFindPool);
    setCurrentFind(firstFind);
    setSeenFindIds(firstFind ? new Set([firstFind.id]) : new Set());
    setSolved(false);
    setFailedAttempt(false);
    setHintSquare(null);
    setSolutionArrow(null);
    setFeedback(null);
  }, [initialFindPool]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'f' || e.key === 'F') {
        setBoardFlipped((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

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
    async (courseId: string, cardId: string | null, success: boolean) => {
      const reqSeq = loadSeqRef.current;
      try {
        setActionError(null);
        const res = await api.recordPuzzleResult({
          courseId,
          cardId,
          rating: success ? Rating.Good : Rating.Again,
          statsCourseId: selectedCourseId === 'all' ? undefined : selectedCourseId,
        });
        if (loadSeqRef.current !== reqSeq) return;
        lapsesRef.current = res.stats.lapsesByCardKey;
        setStats(res.stats);
        if (!success && cardId) {
          setFindPool((prev) =>
            prev.map((item) => {
              if (item.cardId !== cardId) return item;
              const nextLapses = res.stats.lapsesByCardKey[cardId] ?? item.lapses + 1;
              return {
                ...item,
                lapses: nextLapses,
                weight: computeFindMoveWeight(item.nags, nextLapses),
              };
            }),
          );
        }
      } catch (err) {
        if (loadSeqRef.current !== reqSeq) return;
        setActionError(err instanceof Error ? err.message : 'Failed to record puzzle result');
      }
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
          void recordResult(activeExercise.courseId, null, !failedAttempt);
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

    if (uci === expected.uci) {
      play('move');
      setHintSquare(null);
      setSolutionArrow(null);
      setFeedback(null);
      if (exStepIdx + 1 >= activeExercise.solutionPath.length) {
        setExStepIdx((s) => s + 1);
        setSolved(true);
        play('complete');
        setFeedback({ kind: 'info', text: expected.comments.join(' ') || 'Solved!' });
        void recordResult(activeExercise.courseId, null, !failedAttempt);
      } else {
        setExStepIdx((s) => s + 1);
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

  const handleHint = () => {
    if (tab === 'exercises' && activeExercise) {
      const expected = activeExercise.solutionPath[exStepIdx];
      if (expected) setHintSquare(expected.uci.slice(0, 2));
    } else if (tab === 'find' && currentFind) {
      setHintSquare(currentFind.expectedUci.slice(0, 2));
    }
  };

  const handleShowSolution = () => {
    if (solved) return;
    setFailedAttempt(true);
    if (tab === 'exercises' && activeExercise) {
      const expected = activeExercise.solutionPath[exStepIdx];
      if (expected && expected.uci.length >= 4) {
        setSolutionArrow({
          orig: expected.uci.slice(0, 2),
          dest: expected.uci.slice(2, 4),
          brush: 'green',
        });
        setFeedback({
          kind: 'info',
          text: `Solution: ${expected.san} ${expected.comments.join(' ')}`.trim(),
        });
      }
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
        setExerciseIdx((i) => (i + 1) % exercises.length);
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

  if (loading) {
    return <div className="py-16 text-center text-sm text-slate-400">Loading puzzles...</div>;
  }

  if (error) {
    return (
      <div className="py-16 text-center space-y-3">
        <p className="text-sm text-red-400">{error}</p>
        <div className="flex justify-center gap-3">
          <button
            type="button"
            onClick={() => void loadData()}
            className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400"
          >
            Retry
          </button>
          <Link to="/" className="rounded-xl bg-slate-800 px-4 py-2 text-sm text-slate-200 hover:bg-slate-700">
            Back to Library
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      {actionError && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="rounded-lg bg-red-500/20 px-2.5 py-1 font-semibold text-red-200 hover:bg-red-500/30"
          >
            Dismiss
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Puzzles</h1>
          <p className="text-xs text-slate-400">
            Course exercises and weighted &ldquo;Find the Move&rdquo; drills
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          {stats && (
            <div className="flex min-h-[36px] items-center gap-3 rounded-xl border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs">
              <span className="flex items-center gap-1 text-amber-400 font-semibold">
                <Flame className="h-3.5 w-3.5" />
                {stats.currentStreak} streak
              </span>
              <span className="text-slate-400">
                {stats.accuracy !== null ? `${stats.accuracy}% acc` : 'No attempts yet'}
              </span>
            </div>
          )}

          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-slate-400">Course</span>
            <select
              aria-label="Filter course for puzzles"
              value={selectedCourseId}
              onChange={(e) => {
                setSelectedCourseId(e.target.value);
                setSelectedChapterIdx('all');
                setBoardFlipped(false);
              }}
              className="min-h-[36px] rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
            >
              <option value="all">All courses</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>

          {courses.length > 0 && (
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-slate-400">Chapter</span>
              <select
                aria-label="Filter chapter for puzzles"
                disabled={selectedCourseId === 'all' || chapterOptions.length === 0}
                value={selectedCourseId === 'all' ? 'all' : selectedChapterIdx}
                onChange={(e) => {
                  setSelectedChapterIdx(e.target.value);
                  setBoardFlipped(false);
                }}
                className="min-h-[36px] rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 max-w-[180px] disabled:opacity-50 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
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
            </label>
          )}
        </div>
      </div>

      {/* Mode Tabs */}
      <div
        role="tablist"
        aria-label="Puzzle mode"
        className="inline-flex rounded-xl border border-slate-800 bg-slate-900 p-1 text-xs font-medium"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'exercises'}
          onClick={() => {
            setTab('exercises');
            setSolved(false);
            setFailedAttempt(false);
            setBoardFlipped(false);
            setExStepIdx(0);
            setHintSquare(null);
            setSolutionArrow(null);
            setFeedback(null);
          }}
          className={`rounded-lg px-3 py-1.5 transition ${
            tab === 'exercises' ? 'bg-emerald-500 text-slate-950 font-semibold' : 'text-slate-400'
          }`}
        >
          Course Exercises ({exercises.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'find'}
          onClick={() => {
            setTab('find');
            setSolved(false);
            setFailedAttempt(false);
            setBoardFlipped(false);
            setExStepIdx(0);
            setHintSquare(null);
            setSolutionArrow(null);
            setFeedback(null);
          }}
          className={`rounded-lg px-3 py-1.5 transition ${
            tab === 'find' ? 'bg-emerald-500 text-slate-950 font-semibold' : 'text-slate-400'
          }`}
        >
          Find the Move ({findPool.length})
        </button>
      </div>

      {(tab === 'exercises' && !activeExercise) || (tab === 'find' && !currentFind) ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-10 text-center space-y-2">
          <Puzzle className="mx-auto h-10 w-10 text-slate-500" />
          <p className="text-sm font-medium text-slate-300">
            {tab === 'exercises'
              ? 'No exercise chapters detected in the selected course(s).'
              : 'No positions available for Find the Move.'}
          </p>
          <p className="text-xs text-slate-400">
            {tab === 'exercises'
              ? 'Try the "Find the Move" tab or import a PGN with SetUp/FEN or Exercise headers.'
              : 'Import a course with moves to practice Find the Move.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
          <div className="md:col-span-7 space-y-3">
            <ChessBoard
              fen={boardFen}
              orientation={(() => {
                const base =
                  tab === 'exercises' ? activeExercise!.userColor : currentFind!.userColor;
                return boardFlipped ? (base === 'white' ? 'black' : 'white') : base;
              })()}
              interactive={!solved && (tab !== 'exercises' || isUserTurnInExercise)}
              lastMove={boardLastMove}
              arrows={boardArrows}
              hintSquare={hintSquare}
              wrongFlashKey={wrongFlashKey}
              snapbackKey={snapbackKey}
              onMove={tab === 'exercises' ? handleExerciseMove : handleFindMove}
            />

            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                disabled={solved}
                onClick={handleHint}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3.5 py-2 text-xs font-medium text-amber-300 hover:bg-amber-500/25 disabled:opacity-40"
              >
                <Lightbulb className="h-4 w-4" />
                <span>Hint</span>
              </button>
              <button
                type="button"
                disabled={solved}
                onClick={handleShowSolution}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
              >
                <Eye className="h-4 w-4" />
                <span>Show Solution</span>
              </button>
              <button
                type="button"
                onClick={() => setBoardFlipped((v) => !v)}
                aria-label="Flip board"
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
              >
                <Repeat className="h-4 w-4" />
                <span>Flip</span>
              </button>
              <button
                type="button"
                onClick={handleNextPuzzle}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
              >
                <span>Next Puzzle</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="md:col-span-5 rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">
                {tab === 'exercises' ? activeExercise!.chapterTitle : currentFind!.chapterTitle}
              </h2>
              <span className="shrink-0 text-xs text-slate-400">
                {tab === 'exercises'
                  ? `Exercise ${exerciseIdx + 1} / ${exercises.length}`
                  : `Position ${seenFindIds.size} / ${findPool.length}`}
              </span>
            </div>
            <p className="text-xs text-slate-400">
              {tab === 'find' && currentFind?.lastMoveSan
                ? `Opponent played ${currentFind.lastMoveSan}. `
                : ''}
              Find the best move for{' '}
              <strong className="text-slate-200">
                {(tab === 'exercises' ? activeExercise!.userColor : currentFind!.userColor) ===
                'white'
                  ? 'White'
                  : 'Black'}
              </strong>
              .
            </p>

            {solved && (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs font-semibold text-emerald-300">
                <CheckCircle2 className="h-4 w-4" />
                <span>Puzzle complete!</span>
              </div>
            )}

            {feedback && (
              <div
                className={`rounded-xl border p-3 text-xs font-medium ${
                  feedback.kind === 'error'
                    ? 'border-red-500/40 bg-red-500/10 text-red-300'
                    : feedback.kind === 'warn'
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                      : 'border-slate-700 bg-slate-950/70 text-slate-200'
                }`}
              >
                {feedback.text}
              </div>
            )}

            <div className="pt-2 border-t border-slate-800 text-xs">
              <Link
                to={
                  tab === 'exercises'
                    ? `/viewer/${activeExercise!.courseId}?chapterIdx=${activeExercise!.chapterIdx}`
                    : `/viewer/${currentFind!.courseId}?chapterIdx=${currentFind!.chapterIdx}&nodeId=${encodeURIComponent(currentFind!.nodeId)}`
                }
                className="text-slate-400 hover:text-emerald-400"
              >
                Open in Viewer →
              </Link>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
