import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CheckCircle2, Eye, GraduationCap, Repeat, RotateCcw } from 'lucide-react';
import { resolveChapterColor } from '@shared/colorDetect';
import { rateCardAttempt, scheduleCardReview } from '@shared/fsrs';
import { makeCardId, normalizeFenKey } from '@shared/hash';
import { formatNags } from '@shared/nags';
import {
  applyNodeEditsToChapters,
  buildPositionRepertoireMap,
  checkUserMove,
  enumerateChapterLines,
  isUserTurn,
  type EnumeratedLine,
} from '@shared/training';
import type {
  BoardArrow,
  CardRecord,
  ChapterData,
  CourseColor,
  CourseIndex,
  CourseSummary,
} from '@shared/types';
import { api } from '../api/client';
import { ChessBoard } from '../components/ChessBoard';
import { useSettings } from '../hooks/useSettings';
import { useSound } from '../hooks/useSound';

interface QueuedLearnLine {
  line: EnumeratedLine;
  effectiveColor: CourseColor;
}

const EMPTY_HIGHLIGHTS: import('@shared/types').BoardHighlight[] = [];

export function LearnPage() {
  const [searchParams] = useSearchParams();
  const { settings } = useSettings();
  const { play } = useSound();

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
  const [boardFlipped, setBoardFlipped] = useState(false);
  const [courseIndex, setCourseIndex] = useState<CourseIndex | null>(null);
  const [chapters, setChapters] = useState<ChapterData[]>([]);
  const [learnedLineIds, setLearnedLineIds] = useState<Set<string>>(new Set());
  const [cardsMap, setCardsMap] = useState<Map<string, CardRecord>>(new Map());

  const [queue, setQueue] = useState<QueuedLearnLine[]>([]);
  const [queueIdx, setQueueIdx] = useState(0);
  const [phase, setPhase] = useState<'show' | 'recall' | 'done'>('show');
  const [stepIdx, setStepIdx] = useState(0); // 0 = start position, k = after nodes[k-1]
  const [wrongFlashKey, setWrongFlashKey] = useState(0);
  const [snapbackKey, setSnapbackKey] = useState(0);
  const [expectedArrow, setExpectedArrow] = useState<BoardArrow | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'info' | 'warn' | 'error'; text: string } | null>(
    null,
  );
  const [mistakesByNodeId, setMistakesByNodeId] = useState<Record<string, number>>({});
  const [elapsedByNodeId, setElapsedByNodeId] = useState<Record<string, number>>({});
  const [moveStartTime, setMoveStartTime] = useState<number>(Date.now());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [commitError, setCommitError] = useState<string | null>(null);
  const committingRef = useRef(false);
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
    setCommitError(null);
    setQueue([]);
    committingRef.current = false;
    try {
      const [idx, learnState, editsRes] = await Promise.all([
        api.getCourseIndex(selectedCourseId),
        api.getLearnState(selectedCourseId),
        api.getNodeEdits(selectedCourseId),
      ]);
      if (loadSeqRef.current !== seq) return;
      const rawChapters = await api.loadAllCourseChapters(idx);
      if (loadSeqRef.current !== seq) return;

      const learned = new Set(learnState.learnedLineIds);
      const loadedChapters = applyNodeEditsToChapters(rawChapters, editsRes.nodeEdits);
      setCourseIndex(idx);
      setLearnedLineIds(learned);
      setCardsMap(new Map(learnState.cards.map((c) => [c.id, c])));
      setChapters(loadedChapters);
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
    for (const ch of chapters) {
      const lines = enumerateChapterLines(ch);
      let learnedCount = 0;
      for (const l of lines) {
        if (learnedLineIds.has(l.lineId)) learnedCount++;
      }
      map.set(ch.idx, { total: lines.length, learned: learnedCount, lines });
    }
    return map;
  }, [chapters, learnedLineIds]);

  const selectedChapterLines = useMemo(() => {
    if (selectedChapterIdx === 'all') return [];
    return chapterProgressMap.get(Number(selectedChapterIdx))?.lines ?? [];
  }, [chapterProgressMap, selectedChapterIdx]);

  // Build Learn queue whenever course bundle or filter selection changes
  useEffect(() => {
    if (!courseIndex || courseBundleVersion === 0) return;
    const candidates: QueuedLearnLine[] = [];

    for (const ch of chapters) {
      if (selectedChapterIdx !== 'all' && Number(selectedChapterIdx) !== ch.idx) continue;
      const meta = courseIndex.chapters[ch.idx];
      const effColor = resolveChapterColor(
        courseIndex.color,
        meta?.colorOverride,
        meta?.detectedColor,
      );
      const lines = enumerateChapterLines(ch);

      if (selectedChapterIdx !== 'all' && selectedLineId !== 'auto') {
        const picked = lines.find((l) => l.lineId === selectedLineId);
        if (picked) {
          candidates.push({ line: picked, effectiveColor: effColor });
        }
        continue;
      }

      for (const line of lines) {
        if (paramNodeId && line.nodes.some((n) => n.id === paramNodeId)) {
          candidates.unshift({ line, effectiveColor: effColor });
        } else if (practiceLearned || !learnedLineIds.has(line.lineId)) {
          candidates.push({ line, effectiveColor: effColor });
        }
      }
    }

    const finalQueue =
      selectedChapterIdx !== 'all' && selectedLineId !== 'auto'
        ? candidates.slice(0, 1)
        : candidates.slice(0, Math.max(1, settings.newLinesPerDay));

    setQueue(finalQueue);
    setQueueIdx(0);
    setPhase(finalQueue.length > 0 ? 'show' : 'done');
    setStepIdx(0);
    setMistakesByNodeId({});
    setElapsedByNodeId({});
    setFeedback(null);
    setExpectedArrow(null);
    setBuiltBundleVersion(courseBundleVersion);
    setLoading(false);
    // Intentionally exclude learnedLineIds/chapters from rebuilding mid-session when finishing a line
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    courseBundleVersion,
    selectedChapterIdx,
    selectedLineId,
    practiceLearned,
    settings.newLinesPerDay,
    paramNodeId,
  ]);

  const repertoireMap = useMemo(() => buildPositionRepertoireMap(chapters), [chapters]);
  const currentItem = queue[queueIdx] ?? null;
  const currentLine = currentItem?.line ?? null;

  const currentNode = useMemo(() => {
    if (!currentLine) return null;
    if (stepIdx === 0) return currentLine.rootNode;
    return currentLine.nodes[stepIdx - 1] ?? null;
  }, [currentLine, stepIdx]);

  const nextNode = currentLine ? currentLine.nodes[stepIdx] ?? null : null;

  const isUserNextInRecall = useMemo(() => {
    if (!currentItem || !currentNode || !nextNode || phase !== 'recall') return false;
    if (nextNode.isNullMove) return false;
    return isUserTurn(currentNode.turn, currentItem.effectiveColor);
  }, [currentItem, currentNode, nextNode, phase]);

  // Known prefix: a move whose card already exists in cardsMap
  const isNextMoveKnownPrefix = useMemo(() => {
    if (!selectedCourseId || !currentNode || !nextNode || !currentLine) return false;
    if (!settings.autoPlayKnownPrefix) return false;
    if (practiceLearned || learnedLineIds.has(currentLine.lineId)) return false;
    const cid = makeCardId(selectedCourseId, normalizeFenKey(currentNode.fen), nextNode.uci);
    return cardsMap.has(cid);
  }, [
    selectedCourseId,
    currentNode,
    nextNode,
    currentLine,
    cardsMap,
    settings.autoPlayKnownPrefix,
    practiceLearned,
    learnedLineIds,
  ]);

  // Auto-play opponent moves or known prefix in Recall phase
  useEffect(() => {
    if (phase !== 'recall' || !currentItem || !currentLine || !currentNode) return;

    if (stepIdx >= currentLine.nodes.length) {
      if (committingRef.current || commitError) return;
      committingRef.current = true;
      const reqSeq = loadSeqRef.current;
      // Finished line in Recall!
      const commitLine = async () => {
        setSaving(true);
        setCommitError(null);
        try {
          const now = new Date();
          const updatedCards: Array<CardRecord & { rating: number }> = [];
          const seen = new Set<string>();

          for (let i = 0; i < currentLine.nodes.length; i++) {
            const n = currentLine.nodes[i]!;
            if (n.isNullMove) continue;
            const p = i === 0 ? currentLine.rootNode : currentLine.nodes[i - 1]!;
            if (!isUserTurn(p.turn, currentItem.effectiveColor)) continue;

            const fenKey = normalizeFenKey(p.fen);
            const cardId = makeCardId(selectedCourseId, fenKey, n.uci);
            if (seen.has(cardId)) continue;
            seen.add(cardId);

            const mistakes = mistakesByNodeId[n.id] ?? 0;
            const grade = rateCardAttempt({
              mistakes,
              usedHint: false,
              elapsedMs: elapsedByNodeId[n.id] ?? 4000,
              fastEasyEnabled: settings.fastEasyEnabled,
            });
            const { updatedCard, rating } = scheduleCardReview(
              cardsMap.get(cardId),
              { id: cardId, courseId: selectedCourseId, fen: fenKey, uci: n.uci, san: n.san },
              grade,
              now,
            );
            updatedCards.push({ ...updatedCard, rating });
          }

          await api.completeLine({
            courseId: selectedCourseId,
            chapterIdx: currentLine.chapterIdx,
            lineId: currentLine.lineId,
            cards: updatedCards,
          });
          if (loadSeqRef.current !== reqSeq) return;

          play('complete');
          setLearnedLineIds((prev) => new Set(prev).add(currentLine.lineId));
          setCardsMap((prev) => {
            const next = new Map(prev);
            for (const c of updatedCards) next.set(c.id, c);
            return next;
          });

          if (queueIdx + 1 < queue.length) {
            setQueueIdx((q) => q + 1);
            setPhase('show');
            setStepIdx(0);
            setMistakesByNodeId({});
            setElapsedByNodeId({});
            setFeedback(null);
            setExpectedArrow(null);
          } else {
            setPhase('done');
          }
        } catch (err) {
          if (loadSeqRef.current !== reqSeq) return;
          setCommitError(err instanceof Error ? err.message : 'Failed to save line progress');
        } finally {
          committingRef.current = false;
          setSaving(false);
        }
      };
      void commitLine();
      return;
    }

    if (!nextNode) return;

    const shouldAutoPlay =
      nextNode.isNullMove || !isUserNextInRecall || isNextMoveKnownPrefix;

    if (shouldAutoPlay) {
      const delay = isNextMoveKnownPrefix ? 160 : settings.autoPlayDelayMs;
      const timer = setTimeout(() => {
        if (!nextNode.isNullMove) play('move');
        setStepIdx((s) => s + 1);
        setExpectedArrow(null);
        setFeedback(null);
        setMoveStartTime(Date.now());
      }, delay);
      return () => clearTimeout(timer);
    } else {
      setMoveStartTime(Date.now());
    }
  }, [
    phase,
    currentItem,
    currentLine,
    currentNode,
    nextNode,
    stepIdx,
    isUserNextInRecall,
    isNextMoveKnownPrefix,
    settings.autoPlayDelayMs,
    settings.fastEasyEnabled,
    selectedCourseId,
    mistakesByNodeId,
    elapsedByNodeId,
    cardsMap,
    queueIdx,
    queue.length,
    commitError,
    play,
  ]);

  const handleShowPrev = useCallback(() => {
    setStepIdx((s) => Math.max(0, s - 1));
  }, []);

  const handleShowNext = useCallback(() => {
    if (!currentLine) return;
    if (stepIdx < currentLine.nodes.length) {
      const n = currentLine.nodes[stepIdx]!;
      if (!n.isNullMove) play('move');
      setStepIdx((s) => s + 1);
    } else {
      // Transition to Recall phase
      setPhase('recall');
      setStepIdx(0);
      setMistakesByNodeId({});
      setElapsedByNodeId({});
      setFeedback({ kind: 'info', text: 'Recall phase: play your side from memory!' });
      setExpectedArrow(null);
      setMoveStartTime(Date.now());
    }
  }, [currentLine, stepIdx, play]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'f' || e.key === 'F') {
        setBoardFlipped((v) => !v);
      } else if (phase === 'show') {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          handleShowPrev();
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          handleShowNext();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [phase, handleShowPrev, handleShowNext]);

  const handleRecallMove = useCallback((uci: string) => {
    if (phase !== 'recall' || !currentNode || !nextNode || !isUserNextInRecall) return;

    const result = checkUserMove(repertoireMap, currentNode.fen, nextNode.uci, uci);
    if (result === 'correct') {
      const elapsed = Date.now() - moveStartTime;
      setElapsedByNodeId((prev) => ({ ...prev, [nextNode.id]: elapsed }));
      if (nextNode.san.includes('+') || nextNode.san.includes('#')) play('check');
      else if (nextNode.san.includes('x')) play('capture');
      else play('move');
      setStepIdx((s) => s + 1);
      setExpectedArrow(null);
      setFeedback(null);
      setMoveStartTime(Date.now());
    } else if (result === 'alternative') {
      setSnapbackKey((k) => k + 1);
      setFeedback({
        kind: 'warn',
        text: `Playable in another branch, but this line expects ${nextNode.san}.`,
      });
    } else {
      play('wrong');
      setWrongFlashKey((k) => k + 1);
      setMistakesByNodeId((prev) => ({
        ...prev,
        [nextNode.id]: (prev[nextNode.id] ?? 0) + 1,
      }));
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
  }, [phase, currentNode, nextNode, isUserNextInRecall, repertoireMap, moveStartTime, play]);

  const lastMove = useMemo<[string, string] | null>(
    () =>
      currentNode && currentNode.uci.length >= 4 && !currentNode.isNullMove
        ? [currentNode.uci.slice(0, 2), currentNode.uci.slice(2, 4)]
        : null,
    [currentNode],
  );

  const highlights = useMemo(
    () => (phase === 'show' && currentNode?.highlights.length ? currentNode.highlights : EMPTY_HIGHLIGHTS),
    [phase, currentNode],
  );

  const arrows = useMemo(() => {
    const out: BoardArrow[] = [];
    if (phase === 'show' && currentNode) {
      out.push(...currentNode.arrows);
    }
    if (expectedArrow) out.push(expectedArrow);
    return out;
  }, [phase, currentNode, expectedArrow]);

  if (loading || !coursesLoaded || (courses.length > 0 && courseBundleVersion !== builtBundleVersion && !error)) {
    return <div className="py-16 text-center text-sm text-slate-400">Loading Learn mode...</div>;
  }

  if (error) {
    return (
      <div className="py-16 text-center space-y-3">
        <p className="text-sm text-red-400">{error}</p>
        <div className="flex justify-center gap-3">
          <button
            type="button"
            onClick={() => {
              if (selectedCourseId) {
                void loadCourseData();
              } else {
                window.location.reload();
              }
            }}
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

  if (courses.length === 0) {
    return (
      <div className="py-16 text-center space-y-3">
        <GraduationCap className="mx-auto h-10 w-10 text-emerald-400" />
        <h1 className="text-xl font-bold">No courses imported yet</h1>
        <Link to="/" className="inline-block text-sm text-emerald-400 hover:underline">
          ← Go to Library to import a PGN
        </Link>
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
          <h1 className="text-xl font-bold tracking-tight">Learn New Lines</h1>
          <p className="text-xs text-slate-400">
            Phase 1: Show with annotations • Phase 2: Recall from memory
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-slate-400">Course</span>
            <select
              aria-label="Select course"
              value={selectedCourseId}
              onChange={(e) => {
                setSelectedCourseId(e.target.value);
                setSelectedChapterIdx('all');
                setSelectedLineId('auto');
                setPracticeLearned(false);
              }}
              className="min-h-[36px] rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
            >
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>

          {courseIndex && (
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-slate-400">Chapter</span>
              <select
                aria-label="Select chapter"
                value={selectedChapterIdx}
                onChange={(e) => {
                  setSelectedChapterIdx(e.target.value);
                  setSelectedLineId('auto');
                  setPracticeLearned(false);
                }}
                className="min-h-[36px] rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 max-w-[220px] focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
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
              </select>
            </label>
          )}

          {courseIndex && (
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-slate-400">Line</span>
              <select
                aria-label="Select line"
                disabled={selectedChapterIdx === 'all' || selectedChapterLines.length === 0}
                value={selectedChapterIdx === 'all' ? 'auto' : selectedLineId}
                onChange={(e) => {
                  setSelectedLineId(e.target.value);
                  setPracticeLearned(false);
                }}
                className="min-h-[36px] rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 max-w-[220px] disabled:opacity-50 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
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
              </select>
            </label>
          )}
        </div>
      </div>

      {phase === 'done' || !currentLine || !currentNode ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-8 text-center space-y-3">
          <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-400" />
          <h2 className="text-lg font-bold">
            {queue.length === 0 ? 'All lines in this selection are learned! 🎉' : 'Learn session complete! 🎉'}
          </h2>
          <p className="text-sm text-slate-400">
            Learned {learnedLineIds.size} {learnedLineIds.size === 1 ? 'line' : 'lines'} in this course.
          </p>
          <div className="flex flex-wrap justify-center gap-2 pt-2">
            {queue.length === 0 && !practiceLearned && (
              <button
                type="button"
                onClick={() => setPracticeLearned(true)}
                className="rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-2 text-sm font-semibold text-emerald-400 hover:bg-emerald-500/25"
              >
                Practice Learned Lines
              </button>
            )}
            <Link
              to="/"
              className="rounded-xl bg-slate-800 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700"
            >
              Back to Library
            </Link>
            <Link
              to={`/review?courseId=${selectedCourseId}`}
              className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400"
            >
              Go to Review
            </Link>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
          <div className="md:col-span-7 space-y-3">
            <ChessBoard
              fen={currentNode.fen}
              orientation={
                boardFlipped
                  ? currentItem?.effectiveColor === 'black'
                    ? 'white'
                    : 'black'
                  : currentItem?.effectiveColor === 'black'
                    ? 'black'
                    : 'white'
              }
              interactive={phase === 'recall' && isUserNextInRecall && !saving}
              lastMove={lastMove}
              arrows={arrows}
              highlights={highlights}
              wrongFlashKey={wrongFlashKey}
              snapbackKey={snapbackKey}
              onMove={handleRecallMove}
              onTapBoard={phase === 'show' ? handleShowNext : undefined}
            />

            {phase === 'show' ? (
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  disabled={stepIdx === 0}
                  onClick={handleShowPrev}
                  aria-label="Previous move"
                  title="Previous move (←)"
                  className="inline-flex items-center gap-1 rounded-xl bg-slate-800 px-3.5 py-2.5 text-sm font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40 active:scale-95"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>Prev</span>
                </button>
                <button
                  type="button"
                  onClick={handleShowNext}
                  title="Next move (→)"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 active:scale-95"
                >
                  <span>
                    {stepIdx < currentLine.nodes.length ? 'Next Move' : 'Start Recall Phase'}
                  </span>
                  <ArrowRight className="h-4 w-4" />
                </button>
                {stepIdx < currentLine.nodes.length && (
                  <button
                    type="button"
                    onClick={() => {
                      setPhase('recall');
                      setStepIdx(0);
                      setMistakesByNodeId({});
                      setElapsedByNodeId({});
                      setExpectedArrow(null);
                      setFeedback({ kind: 'info', text: 'Recall phase: play your side!' });
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 px-3.5 py-2.5 text-sm font-medium text-slate-200 hover:bg-slate-700"
                  >
                    <RotateCcw className="h-4 w-4" />
                    <span>Skip to Recall</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setBoardFlipped((v) => !v)}
                  aria-label="Flip board"
                  title="Flip board (F)"
                  className="inline-flex items-center gap-1 rounded-xl bg-slate-800 px-3 py-2.5 text-sm font-medium text-slate-200 hover:bg-slate-700"
                >
                  <Repeat className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPhase('show');
                    setStepIdx(0);
                    setExpectedArrow(null);
                    setFeedback(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  <Eye className="h-4 w-4" />
                  <span>Review Line (Show)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setBoardFlipped((v) => !v)}
                  aria-label="Flip board"
                  title="Flip board (F)"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  <Repeat className="h-4 w-4" />
                  <span>Flip Board</span>
                </button>
              </div>
            )}
          </div>

          <div className="md:col-span-5 rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${
                    phase === 'show'
                      ? 'bg-sky-500/15 text-sky-400'
                      : 'bg-emerald-500/15 text-emerald-400'
                  }`}
                >
                  {phase === 'show' ? <Eye className="h-3.5 w-3.5" /> : <GraduationCap className="h-3.5 w-3.5" />}
                  <span>{phase === 'show' ? 'Phase 1: Show' : 'Phase 2: Recall'}</span>
                </span>
                {phase === 'recall' && (
                  <span
                    className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      isUserNextInRecall
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {isUserNextInRecall
                      ? `Your turn (${currentItem?.effectiveColor === 'black' ? 'Black' : currentItem?.effectiveColor === 'white' ? 'White' : currentNode.turn === 'b' ? 'Black' : 'White'})`
                      : 'Opponent moving...'}
                  </span>
                )}
              </div>
              <span className="text-xs text-slate-400">
                Line {queueIdx + 1} / {queue.length} • Move {stepIdx} / {currentLine.nodes.length}
              </span>
            </div>

            <div>
              <h2 className="text-sm font-semibold">{currentLine.chapterTitle}</h2>
              <p className="mt-1 text-xs text-slate-400 font-mono">
                {currentLine.nodes
                  .slice(0, phase === 'show' ? stepIdx : Math.max(stepIdx, 0))
                  .map((n, i) => (i % 2 === 0 ? `${Math.floor(i / 2) + 1}.${n.san}` : n.san))
                  .join(' ') || 'Starting position'}
              </p>
            </div>

            {phase === 'show' && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-sm space-y-1 min-h-[4rem]">
                {currentNode.ply > 0 && (
                  <div className="font-semibold text-emerald-400">
                    {currentNode.san} {formatNags(currentNode.nags)}
                  </div>
                )}
                <p className="text-xs text-slate-300">
                  {currentNode.comments.join(' ') || 'Tap the board or press Next Move to continue.'}
                </p>
              </div>
            )}

            {feedback && (
              <div
                className={`rounded-xl border p-3 text-xs font-medium ${
                  feedback.kind === 'error'
                    ? 'border-red-500/40 bg-red-500/10 text-red-300'
                    : feedback.kind === 'warn'
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                      : 'border-sky-500/40 bg-sky-500/10 text-sky-300'
                }`}
              >
                {feedback.text}
              </div>
            )}

            {phase === 'recall' && isUserNextInRecall && !feedback && (
              <p className="text-xs text-slate-400">
                Your turn ({currentItem?.effectiveColor === 'black' ? 'Black' : 'White'}) — play
                the repertoire move on the board.
              </p>
            )}

            <div className="pt-2 border-t border-slate-800 flex justify-between items-center text-xs">
              <Link
                to={`/viewer/${selectedCourseId}?chapterIdx=${currentLine.chapterIdx}&nodeId=${encodeURIComponent(currentNode.id)}`}
                className="text-slate-400 hover:text-emerald-400"
              >
                Open in Viewer →
              </Link>
              {saving && <span className="text-emerald-400">Saving progress...</span>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
