import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { rateCardAttempt, scheduleCardReview } from '@shared/fsrs';
import { makeCardId, normalizeFenKey } from '@shared/hash';
import { checkUserMove, isUserTurn, type EnumeratedLine } from '@shared/training';
import type {
  BoardArrow,
  BoardHighlight,
  CardRecord,
  CourseColor,
  CourseNode,
} from '@shared/types';
import { isModalOpen } from './useModalDialog';
import { useSettings } from './useSettings';
import { useSound } from './useSound';

export type TrainingSessionMode = 'learn' | 'review' | 'drill';
export type TrainingPhase = 'show' | 'recall' | 'line_complete' | 'done';

export interface LineCompletionStats {
  reviewedCount: number;
  firstTryCount: number;
  mistakes: number;
}

export function resolvePostLineTransition(
  mode: TrainingSessionMode,
  queueIdx: number,
  queueLength: number,
  autoAdvanceDrill = false,
): 'line_complete' | 'next' | 'done' {
  if (mode === 'drill' && !autoAdvanceDrill) return 'line_complete';
  return queueIdx + 1 < queueLength ? 'next' : 'done';
}

export interface TrainingFeedback {
  kind: 'info' | 'warn' | 'error';
  text: string;
}

export interface TrainingQueueItem {
  courseId: string;
  line: EnumeratedLine;
  effectiveColor: CourseColor;
  startIndex: number; // 0 for Learn/Drill, item.startIndex for Review
}

export interface MissedMoveInfo {
  courseId: string;
  chapterIdx: number;
  nodeId: string;
  expectedSan: string;
  comment: string;
}

export type RatedCardUpdate = CardRecord & { rating: number };

export interface CommitLinePayload<T extends TrainingQueueItem = TrainingQueueItem> {
  item: T;
  updatedCards: RatedCardUpdate[];
  reviewedCount: number;
  firstTryCount: number;
}

export interface PersistedTrainingSession {
  courseId: string;
  lineId: string;
  phase: 'show' | 'recall';
  stepIdx: number;
  updatedAt?: number;
}

export interface LastTrainingSessionMeta {
  mode: TrainingSessionMode;
  courseId: string;
  chapterIdx: number;
  queueIdx: number;
  queueLength: number;
  updatedAt: number;
}

export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
export const LAST_TRAINING_SESSION_KEY = 'om_last_training_session_v1';

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface WrongMoveEvaluation {
  nextMistakes: number;
  isFirstMistake: boolean;
  revealArrow: BoardArrow | null;
  feedback: TrainingFeedback;
  shouldRecordMissed: boolean;
}

export interface ResolvedSessionPosition {
  queueIdx: number;
  phase: TrainingPhase;
  stepIdx: number;
  restored: boolean;
}

export interface ComputeLineCompletionInput {
  mode: TrainingSessionMode;
  item: TrainingQueueItem;
  cardsMap: ReadonlyMap<string, CardRecord>;
  mistakesByNodeId: Readonly<Record<string, number>>;
  elapsedByNodeId: Readonly<Record<string, number>>;
  usedHintForNode: ReadonlySet<string>;
  sessionReviewedCardIds?: ReadonlySet<string>;
  fastEasyEnabled: boolean;
  desiredRetention?: number;
  now?: Date;
}

export interface LineCompletionResult {
  updatedCards: RatedCardUpdate[];
  reviewedCardIds: string[];
  reviewedCount: number;
  firstTryCount: number;
}

const EMPTY_HIGHLIGHTS: BoardHighlight[] = [];

const HINT_PIECE_NAMES: Record<string, string> = {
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
        return HINT_PIECE_NAMES[ch.toLowerCase()] ?? 'piece';
      }
      col += 1;
    }
  }
  return 'piece';
}

function getDefaultSessionStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined') {
      if (window.localStorage) return window.localStorage;
      if (window.sessionStorage) return window.sessionStorage;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Pure helper for wrong-move handling ("try again once before revealing"):
 * - 1st mistake (prevMistakes === 0): prompts user to try again without revealing the move arrow.
 * - 2nd+ mistake (prevMistakes >= 1): reveals expected green arrow and shows the expected move + comment.
 */
export function evaluateWrongMove(
  prevMistakes: number,
  nextNode: Pick<CourseNode, 'uci' | 'san' | 'comments'>,
): WrongMoveEvaluation {
  const nextMistakes = prevMistakes + 1;
  const isFirstMistake = prevMistakes === 0;
  if (isFirstMistake) {
    return {
      nextMistakes,
      isFirstMistake: true,
      revealArrow: null,
      feedback: {
        kind: 'error',
        text: 'Not quite — try again, or use Hint.',
      },
      shouldRecordMissed: true,
    };
  }

  const revealArrow: BoardArrow | null =
    nextNode.uci.length >= 4
      ? {
          orig: nextNode.uci.slice(0, 2),
          dest: nextNode.uci.slice(2, 4),
          brush: 'green',
        }
      : null;
  const comment = nextNode.comments.join(' ');
  return {
    nextMistakes,
    isFirstMistake: false,
    revealArrow,
    feedback: {
      kind: 'error',
      text: `Expected ${nextNode.san}${comment ? ` — ${comment}` : ''}`,
    },
    shouldRecordMissed: false,
  };
}

export function serializePersistedSession(state: PersistedTrainingSession): string {
  return JSON.stringify(state);
}

export function parsePersistedSession(
  raw: string | null,
  nowMs: number = Date.now(),
): PersistedTrainingSession | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedTrainingSession>;
    if (
      typeof parsed.courseId !== 'string' ||
      typeof parsed.lineId !== 'string' ||
      (parsed.phase !== 'show' && parsed.phase !== 'recall') ||
      typeof parsed.stepIdx !== 'number' ||
      !Number.isFinite(parsed.stepIdx) ||
      parsed.stepIdx < 0
    ) {
      return null;
    }
    if (
      typeof parsed.updatedAt === 'number' &&
      (!Number.isFinite(parsed.updatedAt) || nowMs - parsed.updatedAt > SESSION_TTL_MS)
    ) {
      return null;
    }
    const base: PersistedTrainingSession = {
      courseId: parsed.courseId,
      lineId: parsed.lineId,
      phase: parsed.phase,
      stepIdx: Math.floor(parsed.stepIdx),
    };
    if (typeof parsed.updatedAt === 'number') {
      base.updatedAt = parsed.updatedAt;
    }
    return base;
  } catch {
    return null;
  }
}

export function saveLastTrainingSession(
  meta: LastTrainingSessionMeta,
  storage: StorageLike | null = getDefaultSessionStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(LAST_TRAINING_SESSION_KEY, JSON.stringify(meta));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export function loadLastTrainingSession(
  storage: StorageLike | null = getDefaultSessionStorage(),
  nowMs: number = Date.now(),
): LastTrainingSessionMeta | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(LAST_TRAINING_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastTrainingSessionMeta>;
    if (
      (parsed.mode !== 'learn' && parsed.mode !== 'review' && parsed.mode !== 'drill') ||
      typeof parsed.courseId !== 'string' ||
      typeof parsed.chapterIdx !== 'number' ||
      typeof parsed.queueIdx !== 'number' ||
      typeof parsed.queueLength !== 'number' ||
      typeof parsed.updatedAt !== 'number' ||
      !Number.isFinite(parsed.updatedAt) ||
      nowMs - parsed.updatedAt > SESSION_TTL_MS
    ) {
      return null;
    }
    return {
      mode: parsed.mode,
      courseId: parsed.courseId,
      chapterIdx: Math.floor(parsed.chapterIdx),
      queueIdx: Math.floor(parsed.queueIdx),
      queueLength: Math.floor(parsed.queueLength),
      updatedAt: parsed.updatedAt,
    };
  } catch {
    return null;
  }
}

export function clearLastTrainingSession(
  storage: StorageLike | null = getDefaultSessionStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(LAST_TRAINING_SESSION_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function savePersistedSession(
  key: string,
  state: PersistedTrainingSession,
  storage: StorageLike | null = getDefaultSessionStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(key, serializePersistedSession(state));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export function loadPersistedSession(
  key: string,
  storage: StorageLike | null = getDefaultSessionStorage(),
): PersistedTrainingSession | null {
  if (!storage) return null;
  try {
    return parsePersistedSession(storage.getItem(key));
  } catch {
    return null;
  }
}

export function clearPersistedSession(
  key: string,
  storage: StorageLike | null = getDefaultSessionStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Resolves the starting queue index, phase, and step index for a loaded queue,
 * matching any persisted session by (courseId, lineId) rather than raw queueIdx
 * so learned-line shifts never resume the wrong line.
 */
export function resolveSessionPosition<T extends TrainingQueueItem>(
  queue: readonly T[],
  mode: TrainingSessionMode,
  persisted: PersistedTrainingSession | null,
): ResolvedSessionPosition {
  if (queue.length === 0) {
    return { queueIdx: 0, phase: 'done', stepIdx: 0, restored: false };
  }

  const defaultPhase: 'show' | 'recall' = mode === 'learn' ? 'show' : 'recall';

  if (persisted) {
    const matchedIdx = queue.findIndex(
      (item) => item.courseId === persisted.courseId && item.line.lineId === persisted.lineId,
    );
    if (matchedIdx !== -1) {
      const matchedItem = queue[matchedIdx]!;
      const maxStep = matchedItem.line.nodes.length;
      const restoredPhase: 'show' | 'recall' = mode === 'learn' ? persisted.phase : 'recall';
      const minStep = restoredPhase === 'recall' ? matchedItem.startIndex : 0;
      const upperBound =
        restoredPhase === 'recall' && maxStep > 0 ? Math.max(minStep, maxStep - 1) : maxStep;
      const clampedStep = Math.max(minStep, Math.min(persisted.stepIdx, upperBound));
      return {
        queueIdx: matchedIdx,
        phase: restoredPhase,
        stepIdx: clampedStep,
        restored: true,
      };
    }
  }

  return {
    queueIdx: 0,
    phase: defaultPhase,
    stepIdx: defaultPhase === 'recall' ? queue[0]!.startIndex : 0,
    restored: false,
  };
}

/**
 * Computes FSRS card updates and accuracy stats when a line is completed in recall phase.
 * - 'learn': rates all user moves in the line (respecting mistakes, usedHint, elapsedMs).
 * - 'review': rates due (and not yet session-reviewed) cards plus any card with mistakes or hints.
 * - 'drill': computes reviewed/first-try stats only, without modifying FSRS schedules.
 */
export function computeLineCompletion(input: ComputeLineCompletionInput): LineCompletionResult {
  const {
    mode,
    item,
    cardsMap,
    mistakesByNodeId,
    elapsedByNodeId,
    usedHintForNode,
    sessionReviewedCardIds,
    fastEasyEnabled,
    desiredRetention = 0.9,
    now = new Date(),
  } = input;

  const nowMs = now.getTime();
  const updatedCards: RatedCardUpdate[] = [];
  const reviewedCardIds: string[] = [];
  const seen = new Set<string>();
  let reviewedCount = 0;
  let firstTryCount = 0;

  const { line, effectiveColor, courseId } = item;
  const startIdx = mode === 'learn' ? 0 : item.startIndex;

  for (let i = startIdx; i < line.nodes.length; i++) {
    const n = line.nodes[i]!;
    if (n.isNullMove) continue;
    const p = i === 0 ? line.rootNode : line.nodes[i - 1]!;
    if (!isUserTurn(p.turn, effectiveColor)) continue;

    const fenKey = normalizeFenKey(p.fen);
    const cid = makeCardId(courseId, fenKey, n.uci);
    if (seen.has(cid)) continue;
    seen.add(cid);

    const mistakes = mistakesByNodeId[n.id] ?? 0;
    const usedHint = usedHintForNode.has(n.id);

    if (mode === 'drill') {
      reviewedCount++;
      if (mistakes === 0 && !usedHint) firstTryCount++;
      continue;
    }

    const existingCard = cardsMap.get(cid);

    if (mode === 'review') {
      const isDue = !existingCard || existingCard.due <= nowMs;
      const alreadyReviewed = sessionReviewedCardIds?.has(cid) ?? false;
      if (!(isDue && !alreadyReviewed) && mistakes === 0 && !usedHint) {
        continue;
      }
    }

    reviewedCardIds.push(cid);
    const grade = rateCardAttempt({
      mistakes,
      usedHint,
      elapsedMs: elapsedByNodeId[n.id] ?? 4000,
      fastEasyEnabled,
    });
    reviewedCount++;
    if (mistakes === 0 && !usedHint) firstTryCount++;

    const { updatedCard, rating } = scheduleCardReview(
      existingCard,
      { id: cid, courseId, fen: fenKey, uci: n.uci, san: n.san },
      grade,
      now,
      desiredRetention,
    );
    updatedCards.push({ ...updatedCard, rating });
  }

  return { updatedCards, reviewedCardIds, reviewedCount, firstTryCount };
}

export interface UseTrainingSessionOptions<T extends TrainingQueueItem = TrainingQueueItem> {
  mode: TrainingSessionMode;
  queue: readonly T[];
  /**
   * Optional monotonic key/version identifying a loaded queue session.
   * Changing this resets session state and restores from sessionStorage if configured.
   */
  sessionKey?: string | number;
  cardsMap: ReadonlyMap<string, CardRecord>;
  getRepertoireMap: (courseId: string) => Map<string, Set<string>>;
  /**
   * For Learn mode with `settings.autoPlayKnownPrefix`:
   * returns whether known prefix moves are eligible to auto-play for this line.
   */
  isKnownPrefixEligible?: (item: T) => boolean;
  sessionStorageKey?: string;
  onCommitLine?: (payload: CommitLinePayload<T>) => Promise<void> | void;
  /**
   * When true, fires `onCommitLine` without blocking and immediately advances to the next line.
   * When false (default), awaits `onCommitLine` and surfaces `commitError` on rejection.
   */
  optimisticCommit?: boolean;
  /**
   * Pause hydration, persistence, auto-play, and commits while the caller is still loading.
   */
  paused?: boolean;
  /**
   * When true in drill mode, automatically advance to the next line on completion
   * instead of pausing on the `line_complete` phase.
   */
  autoAdvanceDrill?: boolean;
}

export interface UseTrainingSessionResult<T extends TrainingQueueItem = TrainingQueueItem> {
  queueIdx: number;
  stepIdx: number;
  phase: TrainingPhase;
  currentItem: T | null;
  currentLine: EnumeratedLine | null;
  currentNode: CourseNode | null;
  nextNode: CourseNode | null;
  isUserNext: boolean;
  isNextMoveKnownPrefix: boolean;
  boardFlipped: boolean;
  orientation: 'white' | 'black';
  lastMove: [string, string] | null;
  arrows: BoardArrow[];
  highlights: BoardHighlight[];
  hintSquare: string | null;
  wrongFlashKey: number;
  snapbackKey: number;
  feedback: TrainingFeedback | null;
  mistakesByNodeId: Record<string, number>;
  elapsedByNodeId: Record<string, number>;
  usedHintForNode: Set<string>;
  missedMoves: MissedMoveInfo[];
  sessionReviewed: number;
  sessionCorrectFirstTry: number;
  sessionHintsUsed: number;
  lineRepCount: number;
  lastLineStats: LineCompletionStats | null;
  hasNextLine: boolean;
  saving: boolean;
  commitError: string | null;
  handleMove: (uci: string) => void;
  handleHint: () => void;
  handleShowPrev: () => void;
  handleShowNext: () => void;
  jumpToShowStep: (targetStep: number) => void;
  startRecall: (infoText?: string) => void;
  returnToShow: () => void;
  replayCurrentLine: () => void;
  goToPrevLine: () => void;
  advanceToNextLine: () => void;
  toggleBoardFlip: () => void;
  retryCommit: () => void;
}

export function useTrainingSession<T extends TrainingQueueItem = TrainingQueueItem>(
  options: UseTrainingSessionOptions<T>,
): UseTrainingSessionResult<T> {
  const {
    mode,
    queue,
    sessionKey,
    cardsMap,
    getRepertoireMap,
    isKnownPrefixEligible,
    sessionStorageKey,
    onCommitLine,
    optimisticCommit = false,
    paused = false,
    autoAdvanceDrill = false,
  } = options;

  const { settings } = useSettings();
  const { play } = useSound();

  const [queueIdx, setQueueIdx] = useState(0);
  const [phase, setPhase] = useState<TrainingPhase>(mode === 'learn' ? 'show' : 'recall');
  const [stepIdx, setStepIdx] = useState(0);
  const [boardFlipped, setBoardFlipped] = useState(false);
  const [hintSquare, setHintSquare] = useState<string | null>(null);
  const [expectedArrow, setExpectedArrow] = useState<BoardArrow | null>(null);
  const [wrongFlashKey, setWrongFlashKey] = useState(0);
  const [snapbackKey, setSnapbackKey] = useState(0);
  const [feedback, setFeedback] = useState<TrainingFeedback | null>(null);
  const [mistakesByNodeId, setMistakesByNodeId] = useState<Record<string, number>>({});
  const [elapsedByNodeId, setElapsedByNodeId] = useState<Record<string, number>>({});
  const [usedHintForNode, setUsedHintForNode] = useState<Set<string>>(() => new Set());
  const [missedMoves, setMissedMoves] = useState<MissedMoveInfo[]>([]);
  const [sessionReviewed, setSessionReviewed] = useState(0);
  const [sessionCorrectFirstTry, setSessionCorrectFirstTry] = useState(0);
  const [sessionHintsUsed, setSessionHintsUsed] = useState(0);
  const [lineRepCount, setLineRepCount] = useState(0);
  const [lastLineStats, setLastLineStats] = useState<LineCompletionStats | null>(null);
  const [moveStartTime, setMoveStartTime] = useState<number>(() => Date.now());
  const [saving, setSaving] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);

  const [hydratedTarget, setHydratedTarget] = useState<{
    queue: readonly T[] | null;
    sessionKey: string | number | undefined;
    mode: TrainingSessionMode;
  } | null>(null);

  const committingRef = useRef(false);
  const sessionGenRef = useRef(0);
  const sessionReviewedCardIdsRef = useRef<Set<string>>(new Set());
  const queueRef = useRef(queue);
  queueRef.current = queue;

  const onCommitLineRef = useRef(onCommitLine);
  onCommitLineRef.current = onCommitLine;
  const getRepertoireMapRef = useRef(getRepertoireMap);
  getRepertoireMapRef.current = getRepertoireMap;
  const isKnownPrefixEligibleRef = useRef(isKnownPrefixEligible);
  isKnownPrefixEligibleRef.current = isKnownPrefixEligible;

  const queueResetDep = sessionKey === undefined ? queue : null;

  const isHydrated =
    !paused &&
    hydratedTarget !== null &&
    (sessionKey !== undefined || hydratedTarget.queue === queue) &&
    hydratedTarget.sessionKey === sessionKey &&
    hydratedTarget.mode === mode;

  // Hydrate / reset session when sessionKey or mode changes (or queue when sessionKey is omitted).
  // When sessionKey stays stable (e.g. progressive multi-course streaming), appending to queue
  // preserves the user's active line and step without resetting.
  useEffect(() => {
    if (paused) return;

    sessionGenRef.current += 1;
    committingRef.current = false;
    sessionReviewedCardIdsRef.current = new Set();

    const currentQueue = queueRef.current;
    const persisted = sessionStorageKey ? loadPersistedSession(sessionStorageKey) : null;
    const resolved = resolveSessionPosition(currentQueue, mode, persisted);

    setQueueIdx(resolved.queueIdx);
    setPhase(resolved.phase);
    setStepIdx(resolved.stepIdx);
    setMistakesByNodeId({});
    setElapsedByNodeId({});
    setUsedHintForNode(new Set());
    setHintSquare(null);
    setExpectedArrow(null);
    setFeedback(null);
    setMissedMoves([]);
    setSessionReviewed(0);
    setSessionCorrectFirstTry(0);
    setSessionHintsUsed(0);
    setLineRepCount(0);
    setLastLineStats(null);
    setCommitError(null);
    setSaving(false);
    setMoveStartTime(Date.now());
    setHydratedTarget({ queue: queueResetDep, sessionKey, mode });
  }, [paused, queueResetDep, sessionKey, mode, sessionStorageKey]);

  // If additional lines stream in after the user already finished the earlier lines,
  // seamlessly resume at queue[queueIdx] without resetting session counters.
  useEffect(() => {
    if (!isHydrated || phase !== 'done') return;
    if (queueIdx < queue.length) {
      const nextItem = queue[queueIdx]!;
      const nextPhase: TrainingPhase = mode === 'learn' ? 'show' : 'recall';
      setPhase(nextPhase);
      setStepIdx(nextPhase === 'recall' ? nextItem.startIndex : 0);
      setMistakesByNodeId({});
      setElapsedByNodeId({});
      setUsedHintForNode(new Set());
      setHintSquare(null);
      setExpectedArrow(null);
      setFeedback(null);
      setMoveStartTime(Date.now());
    }
  }, [isHydrated, phase, queueIdx, queue, mode]);

  const currentItem = queue[queueIdx] ?? null;
  const currentLine = currentItem?.line ?? null;

  const currentNode = useMemo(() => {
    if (!currentLine) return null;
    if (stepIdx === 0) return currentLine.rootNode;
    return currentLine.nodes[stepIdx - 1] ?? null;
  }, [currentLine, stepIdx]);

  const nextNode = currentLine ? (currentLine.nodes[stepIdx] ?? null) : null;

  const isUserNext = useMemo(() => {
    if (!currentItem || !currentNode || !nextNode || phase !== 'recall') return false;
    if (nextNode.isNullMove) return false;
    return isUserTurn(currentNode.turn, currentItem.effectiveColor);
  }, [currentItem, currentNode, nextNode, phase]);

  const isNextMoveKnownPrefix = useMemo(() => {
    if (mode !== 'learn') return false;
    if (!currentItem || !currentNode || !nextNode) return false;
    if (!settings.autoPlayKnownPrefix) return false;
    if (isKnownPrefixEligibleRef.current && !isKnownPrefixEligibleRef.current(currentItem)) {
      return false;
    }
    const cid = makeCardId(currentItem.courseId, normalizeFenKey(currentNode.fen), nextNode.uci);
    return cardsMap.has(cid);
  }, [mode, currentItem, currentNode, nextNode, settings.autoPlayKnownPrefix, cardsMap]);

  // Persist current session position to localStorage; clear when done
  useEffect(() => {
    if (!isHydrated || !sessionStorageKey) return;
    if (phase === 'done') {
      clearPersistedSession(sessionStorageKey);
      const last = loadLastTrainingSession();
      if (last && last.mode === mode && last.courseId === (currentItem?.courseId ?? last.courseId)) {
        clearLastTrainingSession();
      }
      return;
    }
    if (phase !== 'show' && phase !== 'recall') return;
    if (currentItem) {
      const now = Date.now();
      savePersistedSession(sessionStorageKey, {
        courseId: currentItem.courseId,
        lineId: currentItem.line.lineId,
        phase,
        stepIdx,
        updatedAt: now,
      });
      saveLastTrainingSession({
        mode,
        courseId: currentItem.courseId,
        chapterIdx: currentItem.line.chapterIdx,
        queueIdx,
        queueLength: queueRef.current.length,
        updatedAt: now,
      });
    }
  }, [isHydrated, sessionStorageKey, phase, currentItem, stepIdx, mode, queueIdx]);

  // Auto-play opponent moves / known prefix and commit completed lines in Recall phase
  useEffect(() => {
    if (!isHydrated || phase !== 'recall' || !currentItem || !currentLine || !currentNode) return;

    if (stepIdx >= currentLine.nodes.length) {
      if (committingRef.current || (!optimisticCommit && commitError)) return;
      committingRef.current = true;
      const gen = sessionGenRef.current;

      const completion = computeLineCompletion({
        mode,
        item: currentItem,
        cardsMap,
        mistakesByNodeId,
        elapsedByNodeId,
        usedHintForNode,
        sessionReviewedCardIds: sessionReviewedCardIdsRef.current,
        fastEasyEnabled: settings.fastEasyEnabled,
        desiredRetention: settings.desiredRetention,
      });

      const payload: CommitLinePayload<T> = {
        item: currentItem,
        updatedCards: completion.updatedCards,
        reviewedCount: completion.reviewedCount,
        firstTryCount: completion.firstTryCount,
      };

      const advanceAfterCommit = () => {
        for (const cid of completion.reviewedCardIds) {
          sessionReviewedCardIdsRef.current.add(cid);
        }
        play('complete');
        setSessionReviewed((r) => r + completion.reviewedCount);
        setSessionCorrectFirstTry((c) => c + completion.firstTryCount);
        setSessionHintsUsed((h) => h + usedHintForNode.size);

        const currentQueue = queueRef.current;
        const transition = resolvePostLineTransition(
          mode,
          queueIdx,
          currentQueue.length,
          autoAdvanceDrill,
        );

        if (transition === 'line_complete') {
          const totalMistakes = Object.values(mistakesByNodeId).reduce((a, b) => a + b, 0);
          const nextRep = lineRepCount + 1;
          setLineRepCount(nextRep);
          setLastLineStats({
            reviewedCount: completion.reviewedCount,
            firstTryCount: completion.firstTryCount,
            mistakes: totalMistakes,
          });
          setPhase('line_complete');
          setFeedback({
            kind: 'info',
            text: `Line complete (${completion.firstTryCount}/${completion.reviewedCount} first try${
              nextRep > 1 ? ` · Rep #${nextRep}` : ''
            }). Replay to lock it in or continue.`,
          });
          return;
        }

        if (transition === 'next') {
          const nextQ = queueIdx + 1;
          const nextPhase: TrainingPhase = mode === 'learn' ? 'show' : 'recall';
          setQueueIdx(nextQ);
          setPhase(nextPhase);
          setStepIdx(nextPhase === 'recall' ? (currentQueue[nextQ]?.startIndex ?? 0) : 0);
          setLineRepCount(0);
          setLastLineStats(null);
          setMistakesByNodeId({});
          setElapsedByNodeId({});
          setUsedHintForNode(new Set());
          setHintSquare(null);
          setExpectedArrow(null);
          setFeedback(null);
          setMoveStartTime(Date.now());
        } else {
          setQueueIdx(queueIdx + 1);
          setLineRepCount(0);
          setLastLineStats(null);
          setPhase('done');
        }
      };

      if (optimisticCommit) {
        try {
          const maybePromise = onCommitLineRef.current?.(payload);
          if (maybePromise && typeof maybePromise.then === 'function') {
            void maybePromise.catch((err: unknown) => {
              if (sessionGenRef.current !== gen) return;
              setCommitError(err instanceof Error ? err.message : 'Failed to save progress');
            });
          }
        } catch (err) {
          setCommitError(err instanceof Error ? err.message : 'Failed to save progress');
        }
        advanceAfterCommit();
        committingRef.current = false;
        return;
      }

      const commitAsync = async () => {
        setSaving(true);
        setCommitError(null);
        try {
          if (onCommitLineRef.current) {
            await onCommitLineRef.current(payload);
          }
          if (sessionGenRef.current !== gen) return;
          advanceAfterCommit();
        } catch (err) {
          if (sessionGenRef.current !== gen) return;
          setCommitError(err instanceof Error ? err.message : 'Failed to save progress');
        } finally {
          committingRef.current = false;
          setSaving(false);
        }
      };

      void commitAsync();
      return;
    }

    if (!nextNode) return;

    const shouldAutoPlay =
      nextNode.isNullMove || !isUserNext || (mode === 'learn' && isNextMoveKnownPrefix);

    if (shouldAutoPlay) {
      const delay = mode === 'learn' && isNextMoveKnownPrefix ? 160 : settings.autoPlayDelayMs;
      const timer = setTimeout(() => {
        if (!nextNode.isNullMove) play('move');
        setStepIdx((s) => s + 1);
        setHintSquare(null);
        setExpectedArrow(null);
        setFeedback(null);
        setMoveStartTime(Date.now());
      }, delay);
      return () => clearTimeout(timer);
    } else {
      setMoveStartTime(Date.now());
    }
  }, [
    isHydrated,
    phase,
    currentItem,
    currentLine,
    currentNode,
    nextNode,
    stepIdx,
    isUserNext,
    isNextMoveKnownPrefix,
    mode,
    cardsMap,
    mistakesByNodeId,
    elapsedByNodeId,
    usedHintForNode,
    settings.autoPlayDelayMs,
    settings.fastEasyEnabled,
    settings.desiredRetention,
    queueIdx,
    lineRepCount,
    commitError,
    optimisticCommit,
    autoAdvanceDrill,
    play,
  ]);

  const startRecall = useCallback((infoText = 'Recall phase: play your side!') => {
    setPhase('recall');
    setStepIdx(0);
    setMistakesByNodeId({});
    setElapsedByNodeId({});
    setUsedHintForNode(new Set());
    setHintSquare(null);
    setExpectedArrow(null);
    setFeedback({ kind: 'info', text: infoText });
    setMoveStartTime(Date.now());
  }, []);

  const returnToShow = useCallback(() => {
    if (mode !== 'learn') return;
    setPhase('show');
    setStepIdx(0);
    setHintSquare(null);
    setExpectedArrow(null);
    setFeedback(null);
  }, [mode]);

  const handleShowPrev = useCallback(() => {
    if (phase !== 'show') return;
    setStepIdx((s) => Math.max(0, s - 1));
  }, [phase]);

  const handleShowNext = useCallback(() => {
    if (phase !== 'show' || !currentLine) return;
    if (stepIdx < currentLine.nodes.length) {
      const n = currentLine.nodes[stepIdx]!;
      if (!n.isNullMove) play('move');
      setStepIdx((s) => s + 1);
    } else {
      startRecall('Recall phase: play your side from memory!');
    }
  }, [phase, currentLine, stepIdx, play, startRecall]);

  const jumpToShowStep = useCallback(
    (targetStep: number) => {
      if (phase !== 'show' || !currentLine) return;
      const clamped = Math.max(0, Math.min(targetStep, currentLine.nodes.length));
      if (clamped > stepIdx && clamped > 0) {
        const n = currentLine.nodes[clamped - 1];
        if (n && !n.isNullMove) play('move');
      }
      setStepIdx(clamped);
    },
    [phase, currentLine, stepIdx, play],
  );

  const handleHint = useCallback(() => {
    if (phase !== 'recall' || !isUserNext || !nextNode || nextNode.uci.length < 2) return;
    const sq = nextNode.uci.slice(0, 2);
    const piece = currentNode ? describePieceOnSquare(currentNode.fen, sq) : 'piece';
    setHintSquare(sq);
    setFeedback({ kind: 'info', text: `Hint: move the ${piece} on ${sq}.` });
    setUsedHintForNode((prev) => {
      if (prev.has(nextNode.id)) return prev;
      const next = new Set(prev);
      next.add(nextNode.id);
      return next;
    });
  }, [phase, isUserNext, nextNode, currentNode]);

  const handleMove = useCallback(
    (uci: string) => {
      if (
        phase !== 'recall' ||
        !currentItem ||
        !currentLine ||
        !currentNode ||
        !nextNode ||
        !isUserNext ||
        saving
      ) {
        return;
      }

      const rep = getRepertoireMapRef.current(currentItem.courseId);
      const result = checkUserMove(rep, currentNode.fen, nextNode.uci, uci);

      if (result === 'correct') {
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
      } else if (result === 'alternative') {
        setSnapbackKey((k) => k + 1);
        setFeedback({
          kind: 'warn',
          text:
            mode === 'learn'
              ? `Playable in another branch, but this line expects ${nextNode.san}.`
              : `Playable, but this line expects ${nextNode.san}.`,
        });
      } else {
        play('wrong');
        setWrongFlashKey((k) => k + 1);
        const prevMistakes = mistakesByNodeId[nextNode.id] ?? 0;
        const evaluation = evaluateWrongMove(prevMistakes, nextNode);
        setMistakesByNodeId((prev) => ({
          ...prev,
          [nextNode.id]: evaluation.nextMistakes,
        }));
        if (evaluation.shouldRecordMissed) {
          setMissedMoves((prev) => [
            ...prev,
            {
              courseId: currentItem.courseId,
              chapterIdx: currentLine.chapterIdx,
              nodeId: nextNode.id,
              expectedSan: nextNode.san,
              comment: nextNode.comments.join(' '),
            },
          ]);
        }
        if (evaluation.revealArrow) {
          setExpectedArrow(evaluation.revealArrow);
        }
        setFeedback(evaluation.feedback);
      }
    },
    [
      phase,
      currentItem,
      currentLine,
      currentNode,
      nextNode,
      isUserNext,
      saving,
      moveStartTime,
      play,
      mode,
      mistakesByNodeId,
    ],
  );

  const replayCurrentLine = useCallback(() => {
    if (!currentItem) return;
    setPhase('recall');
    setStepIdx(currentItem.startIndex);
    setMistakesByNodeId({});
    setElapsedByNodeId({});
    setUsedHintForNode(new Set());
    setHintSquare(null);
    setExpectedArrow(null);
    setFeedback(null);
    setLastLineStats(null);
    setMoveStartTime(Date.now());
  }, [currentItem]);

  const goToPrevLine = useCallback(() => {
    if (queueIdx <= 0) return;
    const currentQueue = queueRef.current;
    const prevQ = queueIdx - 1;
    const nextPhase: TrainingPhase = mode === 'learn' ? 'show' : 'recall';
    setLineRepCount(0);
    setLastLineStats(null);
    setQueueIdx(prevQ);
    setPhase(nextPhase);
    setStepIdx(nextPhase === 'recall' ? (currentQueue[prevQ]?.startIndex ?? 0) : 0);
    setMistakesByNodeId({});
    setElapsedByNodeId({});
    setUsedHintForNode(new Set());
    setHintSquare(null);
    setExpectedArrow(null);
    setFeedback(null);
    setMoveStartTime(Date.now());
  }, [queueIdx, mode]);

  const advanceToNextLine = useCallback(() => {
    const currentQueue = queueRef.current;
    setLineRepCount(0);
    setLastLineStats(null);
    if (queueIdx + 1 < currentQueue.length) {
      const nextQ = queueIdx + 1;
      const nextPhase: TrainingPhase = mode === 'learn' ? 'show' : 'recall';
      setQueueIdx(nextQ);
      setPhase(nextPhase);
      setStepIdx(nextPhase === 'recall' ? (currentQueue[nextQ]?.startIndex ?? 0) : 0);
      setMistakesByNodeId({});
      setElapsedByNodeId({});
      setUsedHintForNode(new Set());
      setHintSquare(null);
      setExpectedArrow(null);
      setFeedback(null);
      setMoveStartTime(Date.now());
    } else {
      setQueueIdx(queueIdx + 1);
      setPhase('done');
    }
  }, [queueIdx, mode]);

  const toggleBoardFlip = useCallback(() => {
    setBoardFlipped((v) => !v);
  }, []);

  const retryCommit = useCallback(() => {
    setCommitError(null);
  }, []);

  // Unified keyboard shortcuts: F flips board, H triggers hint when isUserNext, N advances to next line, Left/Right navigate in show phase
  useEffect(() => {
    if (paused) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isModalOpen()) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'f' || e.key === 'F') {
        setBoardFlipped((v) => !v);
      } else if ((e.key === 'h' || e.key === 'H') && phase === 'recall' && isUserNext) {
        e.preventDefault();
        handleHint();
      } else if (e.key === 'n' || e.key === 'N') {
        if (phase === 'line_complete') {
          e.preventDefault();
          advanceToNextLine();
        } else if (
          (phase === 'show' || phase === 'recall') &&
          queueIdx + 1 < queueRef.current.length
        ) {
          e.preventDefault();
          advanceToNextLine();
        }
      } else if (phase === 'line_complete') {
        if (e.key === 'r' || e.key === 'R') {
          e.preventDefault();
          replayCurrentLine();
        } else if (
          e.key === 'ArrowRight' ||
          ((e.key === 'Enter' || e.key === ' ') && tag !== 'BUTTON' && tag !== 'A')
        ) {
          e.preventDefault();
          advanceToNextLine();
        }
      } else if (phase === 'show') {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          handleShowPrev();
        } else if (
          e.key === 'ArrowRight' ||
          ((e.key === 'Enter' || e.key === ' ') && tag !== 'BUTTON' && tag !== 'A')
        ) {
          e.preventDefault();
          handleShowNext();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    paused,
    phase,
    queueIdx,
    isUserNext,
    handleHint,
    handleShowPrev,
    handleShowNext,
    replayCurrentLine,
    advanceToNextLine,
  ]);

  const orientation: 'white' | 'black' = useMemo(() => {
    const baseColor = currentItem?.effectiveColor === 'black' ? 'black' : 'white';
    if (!boardFlipped) return baseColor;
    return baseColor === 'black' ? 'white' : 'black';
  }, [currentItem?.effectiveColor, boardFlipped]);

  const lastMove = useMemo<[string, string] | null>(
    () =>
      currentNode && currentNode.uci.length >= 4 && !currentNode.isNullMove
        ? [currentNode.uci.slice(0, 2), currentNode.uci.slice(2, 4)]
        : null,
    [currentNode],
  );

  const highlights = useMemo(
    () =>
      phase === 'show' && currentNode?.highlights.length
        ? currentNode.highlights
        : EMPTY_HIGHLIGHTS,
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

  return {
    queueIdx,
    stepIdx,
    phase,
    currentItem,
    currentLine,
    currentNode,
    nextNode,
    isUserNext,
    isNextMoveKnownPrefix,
    boardFlipped,
    orientation,
    lastMove,
    arrows,
    highlights,
    hintSquare,
    wrongFlashKey,
    snapbackKey,
    feedback,
    mistakesByNodeId,
    elapsedByNodeId,
    usedHintForNode,
    missedMoves,
    sessionReviewed,
    sessionCorrectFirstTry,
    sessionHintsUsed,
    lineRepCount,
    lastLineStats,
    hasNextLine: queueIdx + 1 < queue.length,
    saving,
    commitError,
    handleMove,
    handleHint,
    handleShowPrev,
    handleShowNext,
    jumpToShowStep,
    startRecall,
    returnToShow,
    replayCurrentLine,
    goToPrevLine,
    advanceToNextLine,
    toggleBoardFlip,
    retryCommit,
  };
}
