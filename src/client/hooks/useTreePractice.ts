import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { rateCardAttempt, scheduleCardReview } from '@shared/fsrs';
import { makeCardId, normalizeFenKey } from '@shared/hash';
import { fetchHumanMoveWeights } from '@shared/humanPrior';
import type { MergedCourseTree } from '@shared/mergedTree';
import { isUserTurn } from '@shared/training';
import {
  applyPendingRewind,
  canSkipTreePracticeBranch,
  createTreePracticeState,
  estimateRemainingCoverageBranches,
  replayCompletedBranch,
  requestTreePracticeHint,
  skipToNextTreePracticeBranch,
  stepOpponentOrComplete,
  submitTreePracticeMove,
  type PracticeSide,
  type TreePracticeState,
  type TreePracticeStrategy,
} from '@shared/treePractice';
import type { CardRecord, CourseColor, CourseNode } from '@shared/types';
import { api } from '../api/client';
import { trainingOutbox } from '../api/outbox';
import { useSettings } from './useSettings';
import { useSound } from './useSound';

export interface UseTreePracticeOptions {
  courseId: string;
  courseColor: CourseColor;
  tree: MergedCourseTree | null;
  onOrientationChange?: (side: PracticeSide) => void;
}

export interface UseTreePracticeResult {
  active: boolean;
  state: TreePracticeState | null;
  currentNode: CourseNode | null;
  parentNode: CourseNode | null;
  isUserNext: boolean;
  remainingBranches: number;
  canSkip: boolean;
  canChangeSide: boolean;
  updateFsrs: boolean;
  fsrsLoading: boolean;
  humanEloBucket: number | null;
  wrongFlashKey: number;
  snapbackKey: number;
  lastMove: [string, string] | null;
  start: (
    startNodeId: string,
    overrideSide?: PracticeSide,
    overrideStrategy?: TreePracticeStrategy,
  ) => void;
  stop: () => void;
  restart: () => void;
  nextBranch: () => void;
  skipBranch: () => void;
  replayBranch: () => void;
  nextSparringLine: () => void;
  practiceAlternative: (parentNodeId: string) => void;
  handleMove: (uci: string) => void;
  handleHint: () => void;
  setStrategy: (strategy: TreePracticeStrategy) => void;
  setSide: (side: PracticeSide) => void;
  setUpdateFsrs: (enabled: boolean) => void;
  setHumanEloBucket: (bucket: number | null) => void;
}

function playNodeMoveSound(
  san: string,
  play: ReturnType<typeof useSound>['play'],
): void {
  if (san.includes('+') || san.includes('#')) play('check');
  else if (san.includes('x')) play('capture');
  else play('move');
}

export function useTreePractice({
  courseId,
  courseColor,
  tree,
  onOrientationChange,
}: UseTreePracticeOptions): UseTreePracticeResult {
  const { settings } = useSettings();
  const { play } = useSound();

  const [active, setActive] = useState(false);
  const [state, setState] = useState<TreePracticeState | null>(null);
  const [updateFsrs, setUpdateFsrsState] = useState(false);
  const [fsrsLoading, setFsrsLoading] = useState(false);
  const [humanEloBucket, setHumanEloBucket] = useState<number | null>(
    settings.sparringRatingBucket ?? 1600,
  );
  const [cardsMap, setCardsMap] = useState<Map<string, CardRecord>>(() => new Map());
  const [wrongFlashKey, setWrongFlashKey] = useState(0);
  const [snapbackKey, setSnapbackKey] = useState(0);

  const cardsLoadedForCourseRef = useRef<string | null>(null);
  const sessionRatedCardIdsRef = useRef<Set<string>>(new Set());
  const moveStartTimeRef = useRef<number>(Date.now());
  const onOrientationChangeRef = useRef(onOrientationChange);
  onOrientationChangeRef.current = onOrientationChange;

  const canChangeSide = courseColor === 'both';

  // Reset when course changes
  useEffect(() => {
    setActive(false);
    setState(null);
    setCardsMap(new Map());
    cardsLoadedForCourseRef.current = null;
    sessionRatedCardIdsRef.current = new Set();
  }, [courseId]);

  const setUpdateFsrs = useCallback(
    (enabled: boolean) => {
      setUpdateFsrsState(enabled);
      if (enabled && courseId && cardsLoadedForCourseRef.current !== courseId) {
        setFsrsLoading(true);
        api
          .getReviewCards(courseId)
          .then((res) => {
            cardsLoadedForCourseRef.current = courseId;
            setCardsMap(new Map(res.cards.map((c) => [c.id, c])));
          })
          .catch(() => {
            // Keep empty map if offline; outbox will still enqueue new card records
          })
          .finally(() => {
            setFsrsLoading(false);
          });
      }
    },
    [courseId],
  );

  const resolveSide = useCallback(
    (requested?: PracticeSide): PracticeSide => {
      if (courseColor === 'white') return 'white';
      if (courseColor === 'black') return 'black';
      return requested ?? 'white';
    },
    [courseColor],
  );

  const start = useCallback(
    (
      startNodeId: string,
      overrideSide?: PracticeSide,
      overrideStrategy: TreePracticeStrategy = 'coverage',
    ) => {
      if (!tree || tree.totalLines === 0) return;
      const chosenSide = resolveSide(overrideSide);
      sessionRatedCardIdsRef.current = new Set();
      const initial = createTreePracticeState(tree, startNodeId, chosenSide, overrideStrategy);
      setState(initial);
      setActive(true);
      moveStartTimeRef.current = Date.now();
      onOrientationChangeRef.current?.(chosenSide);
    },
    [tree, resolveSide],
  );

  const stop = useCallback(() => {
    setActive(false);
    setState(null);
  }, []);

  const restart = useCallback(() => {
    if (!tree || !state) return;
    sessionRatedCardIdsRef.current = new Set();
    const fresh = createTreePracticeState(tree, state.startNodeId, state.side, state.strategy);
    setState(fresh);
    moveStartTimeRef.current = Date.now();
  }, [tree, state]);

  const nextBranch = useCallback(() => {
    if (!tree || !state || state.phase !== 'rewinding') return;
    const res = applyPendingRewind(tree, state);
    if (res.playedNode) {
      playNodeMoveSound(res.playedNode.san, play);
    }
    if (res.state.phase === 'done') {
      play('complete');
    }
    setState(res.state);
    moveStartTimeRef.current = Date.now();
  }, [tree, state, play]);

  const canSkip = useMemo(
    () => (state ? canSkipTreePracticeBranch(state) : false),
    [state],
  );

  const skipBranch = useCallback(() => {
    if (!tree || !state) return;
    if (state.strategy === 'sparring') {
      const base = createTreePracticeState(tree, state.startNodeId, state.side, 'sparring');
      setState({
        ...base,
        visitedOpponentEdges: state.visitedOpponentEdges,
        branchesCompleted: state.branchesCompleted,
        branchRepCount: 0,
        replayOpponentByNodeId: null,
        savedPendingRewind: null,
        reviewedMoves: state.reviewedMoves,
        firstTryMoves: state.firstTryMoves,
        missedMoves: state.missedMoves,
        skippedUserChoices: state.skippedUserChoices,
      });
      moveStartTimeRef.current = Date.now();
      return;
    }
    const res = skipToNextTreePracticeBranch(tree, state);
    if (res.state === state) return;
    if (res.playedNode) {
      playNodeMoveSound(res.playedNode.san, play);
    }
    if (res.state.phase === 'done') {
      play('complete');
    }
    setState(res.state);
    moveStartTimeRef.current = Date.now();
  }, [tree, state, play]);

  const replayBranch = useCallback(() => {
    if (!tree || !state) return;
    setState(replayCompletedBranch(tree, state));
    moveStartTimeRef.current = Date.now();
  }, [tree, state]);

  const nextSparringLine = useCallback(() => {
    if (!tree || !state) return;
    const base = createTreePracticeState(tree, state.startNodeId, state.side, 'sparring');
    setState({
      ...base,
      visitedOpponentEdges: state.visitedOpponentEdges,
      branchesCompleted: state.branchesCompleted,
      branchRepCount: 0,
      replayOpponentByNodeId: null,
      savedPendingRewind: null,
      reviewedMoves: state.reviewedMoves,
      firstTryMoves: state.firstTryMoves,
      missedMoves: state.missedMoves,
      skippedUserChoices: state.skippedUserChoices,
    });
    moveStartTimeRef.current = Date.now();
  }, [tree, state]);

  const practiceAlternative = useCallback(
    (parentNodeId: string) => {
      if (!tree || !state) return;
      const fresh = createTreePracticeState(tree, parentNodeId, state.side, 'coverage');
      setState(fresh);
      moveStartTimeRef.current = Date.now();
    },
    [tree, state],
  );

  const setStrategy = useCallback(
    (strategy: TreePracticeStrategy) => {
      if (!tree || !state) return;
      const fresh = createTreePracticeState(tree, state.startNodeId, state.side, strategy);
      setState(fresh);
      moveStartTimeRef.current = Date.now();
    },
    [tree, state],
  );

  const setSide = useCallback(
    (side: PracticeSide) => {
      if (!tree || !state || !canChangeSide) return;
      const fresh = createTreePracticeState(tree, state.startNodeId, side, state.strategy);
      setState(fresh);
      moveStartTimeRef.current = Date.now();
      onOrientationChangeRef.current?.(side);
    },
    [tree, state, canChangeSide],
  );

  const currentNode = useMemo(() => {
    if (!tree || !state) return null;
    return tree.nodeById.get(state.currentNodeId)?.node ?? null;
  }, [tree, state]);

  const parentNode = useMemo(() => {
    if (!tree || !state) return null;
    return tree.nodeById.get(state.currentNodeId)?.parent ?? null;
  }, [tree, state]);

  const isUserNext = useMemo(() => {
    if (!active || !state || !currentNode || state.phase !== 'playing') return false;
    return isUserTurn(currentNode.turn, state.side);
  }, [active, state, currentNode]);

  const remainingBranches = useMemo(() => {
    if (!tree || !state || state.strategy !== 'coverage') return 0;
    return estimateRemainingCoverageBranches(tree, state);
  }, [tree, state]);

  // Auto-play opponent moves (do NOT auto-rewind when a branch completes so the user can replay it)
  useEffect(() => {
    if (!active || !tree || !state) return;

    if (state.phase === 'playing' && currentNode && !isUserTurn(currentNode.turn, state.side)) {
      let cancelled = false;
      const controller = new AbortController();
      const shouldFetchHumanPrior =
        state.strategy === 'sparring' &&
        humanEloBucket !== null &&
        currentNode.children.length > 1;

      const timer = setTimeout(() => {
        const runStep = (weights?: Record<string, number>) => {
          if (cancelled) return;
          const res = stepOpponentOrComplete(tree, state, Math.random, weights);
          if (res.playedNode) {
            playNodeMoveSound(res.playedNode.san, play);
          }
          if (
            res.state.phase === 'done' ||
            res.state.phase === 'branch_complete' ||
            res.state.phase === 'rewinding'
          ) {
            play('complete');
          }
          setState(res.state);
          moveStartTimeRef.current = Date.now();
        };

        if (shouldFetchHumanPrior && humanEloBucket !== null) {
          void fetchHumanMoveWeights(
            currentNode.fen,
            humanEloBucket,
            api.getExplorer,
            controller.signal,
          ).then((weights) => runStep(weights));
        } else {
          runStep();
        }
      }, settings.autoPlayDelayMs);

      return () => {
        cancelled = true;
        controller.abort();
        clearTimeout(timer);
      };
    }
  }, [active, tree, state, currentNode, settings.autoPlayDelayMs, humanEloBucket, play]);

  const handleMove = useCallback(
    (playedUci: string) => {
      if (!active || !tree || !state || !currentNode || state.phase !== 'playing') return;
      if (!isUserTurn(currentNode.turn, state.side)) return;

      const elapsedMs = Date.now() - moveStartTimeRef.current;
      const res = submitTreePracticeMove(tree, state, playedUci);

      if (res.outcome === 'correct' && res.matchedNode) {
        playNodeMoveSound(res.matchedNode.san, play);
        if (res.state.phase === 'done' || res.state.phase === 'branch_complete' || res.state.phase === 'rewinding') {
          play('complete');
        }

        if (updateFsrs && courseId) {
          const fenKey = normalizeFenKey(currentNode.fen);
          const cid = makeCardId(courseId, fenKey, res.matchedNode.uci);
          if (!sessionRatedCardIdsRef.current.has(cid)) {
            sessionRatedCardIdsRef.current.add(cid);
            const grade = rateCardAttempt({
              mistakes: res.mistakesBefore,
              usedHint: res.usedHint,
              elapsedMs,
              fastEasyEnabled: settings.fastEasyEnabled,
            });
            const existingCard = cardsMap.get(cid);
            const { updatedCard, rating } = scheduleCardReview(
              existingCard,
              {
                id: cid,
                courseId,
                fen: fenKey,
                uci: res.matchedNode.uci,
                san: res.matchedNode.san,
              },
              grade,
              new Date(),
              settings.desiredRetention,
            );
            setCardsMap((prev) => {
              const next = new Map(prev);
              next.set(cid, updatedCard);
              return next;
            });
            void trainingOutbox.enqueueCompleteReview({
              courseId,
              cards: [{ ...updatedCard, rating }],
            });
          }
        }

        setState(res.state);
        moveStartTimeRef.current = Date.now();
      } else {
        play('wrong');
        setWrongFlashKey((k) => k + 1);
        setSnapbackKey((k) => k + 1);
        setState(res.state);
      }
    },
    [
      active,
      tree,
      state,
      currentNode,
      play,
      updateFsrs,
      courseId,
      settings.fastEasyEnabled,
      settings.desiredRetention,
      cardsMap,
    ],
  );

  const handleHint = useCallback(() => {
    if (!active || !tree || !state) return;
    setState(requestTreePracticeHint(tree, state));
  }, [active, tree, state]);

  const lastMove = useMemo<[string, string] | null>(() => {
    if (!currentNode || currentNode.uci.length < 4 || currentNode.isNullMove) return null;
    return [currentNode.uci.slice(0, 2), currentNode.uci.slice(2, 4)];
  }, [currentNode]);

  return {
    active,
    state,
    currentNode,
    parentNode,
    isUserNext,
    remainingBranches,
    canSkip,
    canChangeSide,
    updateFsrs,
    fsrsLoading,
    humanEloBucket,
    wrongFlashKey,
    snapbackKey,
    lastMove,
    start,
    stop,
    restart,
    nextBranch,
    skipBranch,
    replayBranch,
    nextSparringLine,
    practiceAlternative,
    handleMove,
    handleHint,
    setStrategy,
    setSide,
    setUpdateFsrs,
    setHumanEloBucket,
  };
}
