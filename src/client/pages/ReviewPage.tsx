import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Brain, CheckCircle2, Lightbulb, Repeat, RotateCcw } from 'lucide-react';
import { resolveChapterColor } from '@shared/colorDetect';
import { rateCardAttempt, scheduleCardReview } from '@shared/fsrs';
import { makeCardId, normalizeFenKey } from '@shared/hash';
import {
  applyNodeEditsToChapters,
  buildPositionRepertoireMap,
  checkUserMove,
  enumerateChapterLines,
  isUserTurn,
  selectDueLines,
  type DueLineItem,
} from '@shared/training';
import type { BoardArrow, CardRecord, CourseColor, CourseSummary } from '@shared/types';
import { api, runPool } from '../api/client';
import { ChessBoard } from '../components/ChessBoard';
import { useSettings } from '../hooks/useSettings';
import { useSound } from '../hooks/useSound';

interface MissedMoveInfo {
  courseId: string;
  chapterIdx: number;
  nodeId: string;
  expectedSan: string;
  comment: string;
}

export function ReviewPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { settings } = useSettings();
  const { play } = useSound();

  const paramCourseId = searchParams.get('courseId') ?? '';
  const paramChapterIdx = searchParams.get('chapterIdx');
  const paramNodeId = searchParams.get('nodeId');
  const isDrillMode = searchParams.get('drill') === '1';

  const [courses, setCourses] = useState<CourseSummary[]>([]);
  const [selectedCourseId, setSelectedCourseId] = useState<string>(paramCourseId || 'all');
  const [queue, setQueue] = useState<Array<DueLineItem & { courseId: string }>>([]);
  const [cardsMap, setCardsMap] = useState<Map<string, CardRecord>>(new Map());
  const [repertoireByCourse, setRepertoireByCourse] = useState<Map<string, Map<string, Set<string>>>>(
    new Map(),
  );

  const [queueIdx, setQueueIdx] = useState(0);
  const [stepIdx, setStepIdx] = useState(0);
  const [hintSquare, setHintSquare] = useState<string | null>(null);
  const [usedHintForNode, setUsedHintForNode] = useState<Set<string>>(new Set());
  const [mistakesByNodeId, setMistakesByNodeId] = useState<Record<string, number>>({});
  const [elapsedByNodeId, setElapsedByNodeId] = useState<Record<string, number>>({});
  const [expectedArrow, setExpectedArrow] = useState<BoardArrow | null>(null);
  const [wrongFlashKey, setWrongFlashKey] = useState(0);
  const [snapbackKey, setSnapbackKey] = useState(0);
  const [feedback, setFeedback] = useState<{ kind: 'warn' | 'error'; text: string } | null>(null);
  const [moveStartTime, setMoveStartTime] = useState(Date.now());

  const [sessionReviewed, setSessionReviewed] = useState(0);
  const [sessionCorrectFirstTry, setSessionCorrectFirstTry] = useState(0);
  const [missedMoves, setMissedMoves] = useState<MissedMoveInfo[]>([]);
  const [finished, setFinished] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [boardFlipped, setBoardFlipped] = useState(false);
  const committingRef = useRef(false);
  const sessionReviewedCardIdsRef = useRef<Set<string>>(new Set());
  const loadSeqRef = useRef(0);

  useEffect(() => {
    setSelectedCourseId(paramCourseId || 'all');
  }, [paramCourseId]);

  const loadReviewQueue = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    setCommitError(null);
    setFinished(false);
    setQueueIdx(0);
    setSessionReviewed(0);
    setSessionCorrectFirstTry(0);
    setMissedMoves([]);
    setMistakesByNodeId({});
    setElapsedByNodeId({});
    setUsedHintForNode(new Set());
    setHintSquare(null);
    setExpectedArrow(null);
    setFeedback(null);
    committingRef.current = false;
    sessionReviewedCardIdsRef.current = new Set();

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
        const coursesWithDue = new Set(
          cardRes.cards.filter((c) => c.due <= nowMs).map((c) => c.courseId),
        );
        targetCourses = targetCourses.filter((c) => coursesWithDue.has(c.id));
      }

      const allQueue: Array<DueLineItem & { courseId: string }> = [];
      const repMap = new Map<string, Map<string, Set<string>>>();

      const loaded: Array<{
        course: CourseSummary;
        idx: Awaited<ReturnType<typeof api.getCourseIndex>>;
        chapters: ReturnType<typeof applyNodeEditsToChapters>;
      }> = new Array(targetCourses.length);
      await runPool(targetCourses, 2, async (course, i) => {
        const idx = await api.getCourseIndex(course.id);
        const [rawChapters, editsRes] = await Promise.all([
          api.loadAllCourseChapters(idx),
          api.getNodeEdits(course.id),
        ]);
        const chapters = applyNodeEditsToChapters(rawChapters, editsRes.nodeEdits);
        loaded[i] = { course, idx, chapters };
      });
      if (loadSeqRef.current !== seq) return;

      for (const { course, idx, chapters } of loaded) {
        const chapterColors: Record<number, CourseColor> = {};
        for (const meta of idx.chapters) {
          chapterColors[meta.idx] = resolveChapterColor(
            idx.color,
            meta.colorOverride,
            meta.detectedColor,
          );
        }
        repMap.set(course.id, buildPositionRepertoireMap(chapters));

        if (isDrillMode && paramCourseId === course.id && paramChapterIdx !== null) {
          const targetCh = chapters.find((c) => c.idx === Number(paramChapterIdx));
          if (targetCh) {
            const lines = enumerateChapterLines(targetCh);
            const matched =
              paramNodeId && paramNodeId !== targetCh.root.id
                ? lines.filter((l) => l.nodes.some((n) => n.id === paramNodeId))
                : lines;
            const drillLines = matched.length > 0 ? matched : lines;
            const effColor = chapterColors[targetCh.idx] ?? idx.color;
            for (const l of drillLines.slice(0, 5)) {
              allQueue.push({
                courseId: course.id,
                line: l,
                effectiveColor: effColor,
                dueCardIds: [],
                mostOverdueAt: nowMs,
                startIndex: 0,
              });
            }
          }
        } else {
          const due = selectDueLines(
            course.id,
            chapters,
            chapterColors,
            cMap,
            settings.dailyReviewLimit,
            nowMs,
            settings.reviewStartMode,
          );
          for (const item of due) {
            allQueue.push({ ...item, courseId: course.id });
          }
        }
      }

      if (!isDrillMode) {
        allQueue.sort((a, b) => a.mostOverdueAt - b.mostOverdueAt);
      }

      const capped = allQueue.slice(0, settings.dailyReviewLimit);
      setRepertoireByCourse(repMap);
      setQueue(capped);
      setStepIdx(capped[0]?.startIndex ?? 0);
      setMoveStartTime(Date.now());
    } catch (err) {
      if (loadSeqRef.current !== seq) return;
      setError(err instanceof Error ? err.message : 'Failed to load review queue');
    } finally {
      if (loadSeqRef.current === seq) {
        setLoading(false);
      }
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

  const currentItem = queue[queueIdx] ?? null;
  const currentLine = currentItem?.line ?? null;
  const currentNode = useMemo(() => {
    if (!currentLine) return null;
    if (stepIdx === 0) return currentLine.rootNode;
    return currentLine.nodes[stepIdx - 1] ?? null;
  }, [currentLine, stepIdx]);
  const nextNode = currentLine ? currentLine.nodes[stepIdx] ?? null : null;

  const isUserNext = useMemo(() => {
    if (!currentItem || !currentNode || !nextNode) return false;
    if (nextNode.isNullMove) return false;
    return isUserTurn(currentNode.turn, currentItem.effectiveColor);
  }, [currentItem, currentNode, nextNode]);

  useEffect(() => {
    if (finished || !currentItem || !currentLine || !currentNode) return;

    if (stepIdx >= currentLine.nodes.length) {
      if (committingRef.current || commitError) return;
      committingRef.current = true;
      const reqSeq = loadSeqRef.current;

      const commitReview = async () => {
        setCommitError(null);
        try {
          const now = new Date();
          const nowMs = now.getTime();
          const updates: Array<CardRecord & { rating: number }> = [];
          const reviewedCardIds: string[] = [];
          const seen = new Set<string>();
          let reviewedCount = 0;
          let firstTryCount = 0;

          for (let i = currentItem.startIndex; i < currentLine.nodes.length; i++) {
            const n = currentLine.nodes[i]!;
            if (n.isNullMove) continue;
            const p = i === 0 ? currentLine.rootNode : currentLine.nodes[i - 1]!;
            if (!isUserTurn(p.turn, currentItem.effectiveColor)) continue;

            const fenKey = normalizeFenKey(p.fen);
            const cid = makeCardId(currentItem.courseId, fenKey, n.uci);
            if (seen.has(cid)) continue;
            seen.add(cid);

            const mistakes = mistakesByNodeId[n.id] ?? 0;
            const usedHint = usedHintForNode.has(n.id);

            if (isDrillMode) {
              reviewedCount++;
              if (mistakes === 0 && !usedHint) firstTryCount++;
              continue;
            }

            const existingCard = cardsMap.get(cid);
            const isDue = !existingCard || existingCard.due <= nowMs;
            const alreadyReviewed = sessionReviewedCardIdsRef.current.has(cid);
            if (!(isDue && !alreadyReviewed) && mistakes === 0 && !usedHint) {
              continue;
            }

            reviewedCardIds.push(cid);
            const grade = rateCardAttempt({
              mistakes,
              usedHint,
              elapsedMs: elapsedByNodeId[n.id] ?? 4000,
              fastEasyEnabled: settings.fastEasyEnabled,
            });
            reviewedCount++;
            if (mistakes === 0 && !usedHint) firstTryCount++;

            const { updatedCard, rating } = scheduleCardReview(
              existingCard,
              { id: cid, courseId: currentItem.courseId, fen: fenKey, uci: n.uci, san: n.san },
              grade,
              now,
            );
            updates.push({ ...updatedCard, rating });
          }

          if (!isDrillMode && updates.length > 0) {
            await api.completeReview({ courseId: currentItem.courseId, cards: updates });
            if (loadSeqRef.current !== reqSeq) return;
            for (const cid of reviewedCardIds) {
              sessionReviewedCardIdsRef.current.add(cid);
            }
            setCardsMap((prev) => {
              const next = new Map(prev);
              for (const u of updates) next.set(u.id, u);
              return next;
            });
          } else {
            for (const cid of reviewedCardIds) {
              sessionReviewedCardIdsRef.current.add(cid);
            }
          }

          if (loadSeqRef.current !== reqSeq) return;
          play('complete');
          setSessionReviewed((r) => r + reviewedCount);
          setSessionCorrectFirstTry((c) => c + firstTryCount);

          if (queueIdx + 1 < queue.length) {
            const nextQ = queueIdx + 1;
            setQueueIdx(nextQ);
            setStepIdx(queue[nextQ]?.startIndex ?? 0);
            setMistakesByNodeId({});
            setElapsedByNodeId({});
            setUsedHintForNode(new Set());
            setHintSquare(null);
            setExpectedArrow(null);
            setFeedback(null);
          } else {
            setFinished(true);
          }
        } catch (err) {
          if (loadSeqRef.current !== reqSeq) return;
          setCommitError(err instanceof Error ? err.message : 'Failed to save review progress');
        } finally {
          committingRef.current = false;
        }
      };

      void commitReview();
      return;
    }

    if (!nextNode) return;
    if (nextNode.isNullMove || !isUserNext) {
      const timer = setTimeout(() => {
        if (!nextNode.isNullMove) play('move');
        setStepIdx((s) => s + 1);
        setHintSquare(null);
        setExpectedArrow(null);
        setFeedback(null);
        setMoveStartTime(Date.now());
      }, settings.autoPlayDelayMs);
      return () => clearTimeout(timer);
    } else {
      setMoveStartTime(Date.now());
    }
  }, [
    finished,
    currentItem,
    currentLine,
    currentNode,
    nextNode,
    stepIdx,
    isUserNext,
    settings.autoPlayDelayMs,
    settings.fastEasyEnabled,
    mistakesByNodeId,
    elapsedByNodeId,
    usedHintForNode,
    cardsMap,
    isDrillMode,
    queueIdx,
    queue,
    commitError,
    play,
  ]);

  const handleMove = useCallback((uci: string) => {
    if (!currentItem || !currentNode || !nextNode || !isUserNext) return;
    const rep = repertoireByCourse.get(currentItem.courseId) ?? new Map<string, Set<string>>();
    const check = checkUserMove(rep, currentNode.fen, nextNode.uci, uci);

    if (check === 'correct') {
      const elapsed = Date.now() - moveStartTime;
      setElapsedByNodeId((prev) => ({ ...prev, [nextNode.id]: elapsed }));
      if (nextNode.san.includes('+') || nextNode.san.includes('#')) play('check');
      else if (nextNode.san.includes('x')) play('capture');
      else play('move');

      setStepIdx((s) => s + 1);
      setHintSquare(null);
      setExpectedArrow(null);
      setFeedback(null);
      setMoveStartTime(Date.now());
    } else if (check === 'alternative') {
      setSnapbackKey((k) => k + 1);
      setFeedback({
        kind: 'warn',
        text: `Playable, but this line expects ${nextNode.san}.`,
      });
    } else {
      play('wrong');
      setWrongFlashKey((k) => k + 1);
      const prevMistakes = mistakesByNodeId[nextNode.id] ?? 0;
      setMistakesByNodeId((prev) => ({ ...prev, [nextNode.id]: prevMistakes + 1 }));
      if (prevMistakes === 0) {
        setMissedMoves((prev) => [
          ...prev,
          {
            courseId: currentItem.courseId,
            chapterIdx: currentLine!.chapterIdx,
            nodeId: nextNode.id,
            expectedSan: nextNode.san,
            comment: nextNode.comments.join(' '),
          },
        ]);
      }
      if (nextNode.uci.length >= 4) {
        setExpectedArrow({
          orig: nextNode.uci.slice(0, 2),
          dest: nextNode.uci.slice(2, 4),
          brush: 'green',
        });
      }
      const comment = nextNode.comments.join(' ');
      setFeedback({
        kind: 'error',
        text: `Expected ${nextNode.san}${comment ? ` — ${comment}` : ''}`,
      });
    }
  }, [currentItem, currentNode, nextNode, isUserNext, repertoireByCourse, moveStartTime, play, mistakesByNodeId, currentLine]);

  const handleHint = () => {
    if (!nextNode || nextNode.uci.length < 2) return;
    setHintSquare(nextNode.uci.slice(0, 2));
    setUsedHintForNode((prev) => new Set(prev).add(nextNode.id));
  };

  const boardLastMove = useMemo<[string, string] | null>(
    () =>
      currentNode && currentNode.uci.length >= 4 && !currentNode.isNullMove
        ? [currentNode.uci.slice(0, 2), currentNode.uci.slice(2, 4)]
        : null,
    [currentNode],
  );

  const boardArrows = useMemo<BoardArrow[]>(
    () => (expectedArrow ? [expectedArrow] : []),
    [expectedArrow],
  );

  if (loading) {
    return <div className="py-16 text-center text-sm text-slate-400">Building review queue...</div>;
  }

  if (error) {
    return (
      <div className="py-16 text-center space-y-3">
        <p className="text-sm text-red-400">{error}</p>
        <div className="flex justify-center gap-3">
          <button
            type="button"
            onClick={() => void loadReviewQueue()}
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
      {commitError && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          <span>{commitError}</span>
          <button
            type="button"
            onClick={() => setCommitError(null)}
            className="rounded-lg bg-red-500/20 px-2.5 py-1 font-semibold text-red-200 hover:bg-red-500/30"
          >
            Retry
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold tracking-tight">
            {isDrillMode ? 'Drill Line' : 'Spaced Repetition Review'}
          </h1>
          <p className="text-xs text-slate-400">
            {isDrillMode
              ? 'Practice drill — FSRS schedules are not modified'
              : 'FSRS daily queue ordered by most overdue cards'}
          </p>
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-slate-400">Course</span>
          <select
            aria-label="Filter course for review"
            value={selectedCourseId}
            onChange={(e) => {
              const nextId = e.target.value;
              setSelectedCourseId(nextId);
              if (isDrillMode) {
                setSearchParams(nextId === 'all' ? {} : { courseId: nextId });
              }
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
      </div>

      {queue.length === 0 ? (
        isDrillMode ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-10 text-center space-y-3">
            <Brain className="mx-auto h-10 w-10 text-amber-400" />
            <h2 className="text-lg font-bold">No playable moves to drill</h2>
            <p className="text-sm text-slate-400">
              This chapter has no moves to practice yet.
            </p>
            <div className="flex justify-center gap-2 pt-2">
              <Link
                to={`/viewer/${paramCourseId}?chapterIdx=${paramChapterIdx ?? 0}`}
                className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400"
              >
                Back to Viewer
              </Link>
            </div>
          </div>
        ) : (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-10 text-center space-y-3">
            <Brain className="mx-auto h-10 w-10 text-emerald-400" />
            <h2 className="text-lg font-bold">No reviews due 🎉</h2>
            <p className="text-sm text-slate-400">
              You&apos;re caught up on all scheduled reviews. Learn new lines or solve puzzles!
            </p>
            <div className="flex justify-center gap-2 pt-2">
              <Link
                to="/learn"
                className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400"
              >
                Learn New Lines
              </Link>
              <Link
                to="/puzzles"
                className="rounded-xl bg-slate-800 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700"
              >
                Solve Puzzles
              </Link>
            </div>
          </div>
        )
      ) : finished ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 space-y-4">
          <div className="text-center space-y-2">
            <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-400" />
            <h2 className="text-xl font-bold">Review Session Summary</h2>
            <p className="text-sm text-slate-300">
              Reviewed <strong>{sessionReviewed}</strong> moves • Accuracy:{' '}
              <strong>
                {sessionReviewed > 0
                  ? `${Math.round((sessionCorrectFirstTry / sessionReviewed) * 100)}%`
                  : '100%'}
              </strong>
            </p>
          </div>

          {missedMoves.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Moves Missed ({missedMoves.length})
              </h3>
              <div className="space-y-1.5 max-h-60 overflow-y-auto">
                {missedMoves.map((m, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs"
                  >
                    <div>
                      <span className="font-semibold text-red-400">{m.expectedSan}</span>
                      {m.comment && <span className="ml-2 text-slate-400">{m.comment}</span>}
                    </div>
                    <Link
                      to={`/viewer/${m.courseId}?chapterIdx=${m.chapterIdx}&nodeId=${encodeURIComponent(m.nodeId)}`}
                      className="shrink-0 text-emerald-400 hover:underline"
                    >
                      Open in Viewer
                    </Link>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => void loadReviewQueue()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700"
            >
              <RotateCcw className="h-4 w-4" />
              <span>Check Again</span>
            </button>
            <Link
              to="/"
              className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400"
            >
              Back to Library
            </Link>
          </div>
        </div>
      ) : (
        currentItem &&
        currentLine &&
        currentNode && (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
            <div className="md:col-span-7 space-y-3">
              <ChessBoard
                fen={currentNode.fen}
                orientation={
                  boardFlipped
                    ? currentItem.effectiveColor === 'black'
                      ? 'white'
                      : 'black'
                    : currentItem.effectiveColor === 'black'
                      ? 'black'
                      : 'white'
                }
                interactive={isUserNext}
                lastMove={boardLastMove}
                arrows={boardArrows}
                hintSquare={hintSquare}
                wrongFlashKey={wrongFlashKey}
                snapbackKey={snapbackKey}
                onMove={handleMove}
              />

              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  disabled={!isUserNext}
                  onClick={handleHint}
                  title={
                    isDrillMode
                      ? 'Highlight the piece to move'
                      : 'Highlight the piece to move (rates this move as Hard)'
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-2 text-sm font-medium text-amber-300 hover:bg-amber-500/25 disabled:opacity-40"
                >
                  <Lightbulb className="h-4 w-4" />
                  <span>{isDrillMode ? 'Hint' : 'Hint (Hard)'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setBoardFlipped((v) => !v)}
                  aria-label="Flip board"
                  title="Flip board (F)"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 px-3.5 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700"
                >
                  <Repeat className="h-4 w-4" />
                  <span>Flip</span>
                </button>
              </div>
            </div>

            <div className="md:col-span-5 rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                <span
                  className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    isUserNext
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  {isUserNext
                    ? `Your turn (${currentItem.effectiveColor === 'black' ? 'Black' : currentItem.effectiveColor === 'white' ? 'White' : currentNode.turn === 'b' ? 'Black' : 'White'})`
                    : 'Opponent moving...'}
                </span>
                <span>
                  Line {queueIdx + 1} / {queue.length} • Move {stepIdx} / {currentLine.nodes.length}
                </span>
              </div>

              <div>
                {selectedCourseId === 'all' && (
                  <p className="text-[11px] font-medium text-emerald-400 mb-0.5">
                    {courses.find((c) => c.id === currentItem.courseId)?.name}
                  </p>
                )}
                <h2 className="text-sm font-semibold">{currentLine.chapterTitle}</h2>
                <p className="mt-1 text-xs text-slate-400 font-mono">
                  {currentLine.nodes
                    .slice(0, stepIdx)
                    .map((n, i) => (i % 2 === 0 ? `${Math.floor(i / 2) + 1}.${n.san}` : n.san))
                    .join(' ') || 'Starting position'}
                </p>
              </div>

              {feedback && (
                <div
                  className={`rounded-xl border p-3 text-xs font-medium ${
                    feedback.kind === 'error'
                      ? 'border-red-500/40 bg-red-500/10 text-red-300'
                      : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              <div className="pt-2 border-t border-slate-800 flex justify-between items-center text-xs">
                <Link
                  to={`/viewer/${currentItem.courseId}?chapterIdx=${currentLine.chapterIdx}&nodeId=${encodeURIComponent(currentNode.id)}`}
                  className="text-slate-400 hover:text-emerald-400"
                >
                  Open in Viewer →
                </Link>
              </div>
            </div>
          </div>
        )
      )}
    </div>
  );
}
