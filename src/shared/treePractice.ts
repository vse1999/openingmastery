import { normalizeCastlingUci } from './analysis';
import { normalizeFenKey } from './hash';
import { selectWeightedOpponentChild } from './humanPrior';
import { getPathToNode, type MergedCourseTree } from './mergedTree';
import { formatMoveAtPly } from './sections';
import { isUserTurn } from './training';
import type { BoardArrow, CourseNode } from './types';

export type TreePracticeStrategy = 'coverage' | 'sparring';
export type PracticeSide = 'white' | 'black';

export interface PendingOpponentFork {
  forkNodeId: string;
  remainingChildIds: string[];
}

export interface SkippedUserChoice {
  parentNodeId: string;
  parentPly: number;
  unplayedMoves: Array<{ nodeId: string; san: string; uci: string }>;
}

export interface TreePracticeMissedMove {
  parentNodeId: string;
  expectedSans: string[];
  expectedUci: string;
  ply: number;
}

export interface TreePracticeState {
  startNodeId: string;
  side: PracticeSide;
  strategy: TreePracticeStrategy;
  currentNodeId: string;
  phase: 'playing' | 'rewinding' | 'branch_complete' | 'done';
  forkStack: PendingOpponentFork[];
  pathNodeIds: string[];
  visitedFenKeysOnPath: string[];
  visitedOpponentEdges: string[];
  branchesCompleted: number;
  branchRepCount: number;
  lastCompletedPathNodeIds: string[];
  replayOpponentByNodeId: Record<string, string> | null;
  savedPendingRewind: {
    forkNodeId: string;
    nextChildId: string;
    note: string;
  } | null;
  skippedUserChoices: SkippedUserChoice[];
  mistakesByNodeId: Record<string, number>;
  usedHintNodeIds: string[];
  reviewedMoves: number;
  firstTryMoves: number;
  missedMoves: TreePracticeMissedMove[];
  lastFeedback: { kind: 'info' | 'warn' | 'error'; text: string } | null;
  revealArrows: BoardArrow[];
  hintSquare: string | null;
  pendingRewindTarget: {
    forkNodeId: string;
    nextChildId: string;
    note: string;
  } | null;
}

export function resolvePracticeContinuations(
  tree: MergedCourseTree,
  nodeId: string,
  visitedFenKeys: ReadonlySet<string>,
): CourseNode[] {
  const entry = tree.nodeById.get(nodeId);
  if (!entry) return [];
  const node = entry.node;

  const direct = node.children.filter((c) => !c.isNullMove);
  if (direct.length > 0) {
    return direct;
  }

  const fenKey = normalizeFenKey(node.fen);
  const fenMoves = tree.movesByFenKey.get(fenKey) ?? [];
  const continuations: CourseNode[] = [];
  const seenTargets = new Set<string>();

  for (const opt of fenMoves) {
    const targetEntry = tree.nodeById.get(opt.targetNodeId);
    if (!targetEntry) continue;
    const targetNode = targetEntry.node;
    if (targetNode.isNullMove) continue;
    const targetFenKey = normalizeFenKey(targetNode.fen);
    if (visitedFenKeys.has(targetFenKey)) continue;
    if (seenTargets.has(targetNode.id)) continue;
    seenTargets.add(targetNode.id);
    continuations.push(targetNode);
  }

  return continuations;
}

function estimateSubtreeBranches(
  tree: MergedCourseTree,
  nodeId: string,
  side: PracticeSide,
  visitedFens: Set<string>,
  depth: number,
): number {
  if (depth > 80) return 1;
  const entry = tree.nodeById.get(nodeId);
  if (!entry) return 1;
  const node = entry.node;

  const conts = resolvePracticeContinuations(tree, nodeId, visitedFens);
  if (conts.length === 0) return 1;

  if (isUserTurn(node.turn, side)) {
    // User picks one branch (mainline estimate)
    const first = conts[0]!;
    const fKey = normalizeFenKey(first.fen);
    const nextVisited = new Set(visitedFens);
    nextVisited.add(fKey);
    return estimateSubtreeBranches(tree, first.id, side, nextVisited, depth + 1);
  }

  let total = 0;
  for (const child of conts) {
    const fKey = normalizeFenKey(child.fen);
    const nextVisited = new Set(visitedFens);
    nextVisited.add(fKey);
    total += estimateSubtreeBranches(tree, child.id, side, nextVisited, depth + 1);
  }
  return Math.max(1, total);
}

export function estimateRemainingCoverageBranches(
  tree: MergedCourseTree,
  state: TreePracticeState,
): number {
  if (state.phase === 'done') return 0;

  let remaining = 0;
  if (state.phase === 'playing') {
    remaining += estimateSubtreeBranches(
      tree,
      state.currentNodeId,
      state.side,
      new Set(state.visitedFenKeysOnPath),
      0,
    );
  } else if (state.phase === 'rewinding' && state.pendingRewindTarget) {
    remaining += estimateSubtreeBranches(
      tree,
      state.pendingRewindTarget.nextChildId,
      state.side,
      new Set(state.visitedFenKeysOnPath),
      0,
    );
  }

  for (const fork of state.forkStack) {
    const forkPath = getPathToNode(tree, fork.forkNodeId);
    const forkVisited = new Set(forkPath.map((n) => normalizeFenKey(n.fen)));
    for (const childId of fork.remainingChildIds) {
      const childEntry = tree.nodeById.get(childId);
      const childVisited = new Set(forkVisited);
      if (childEntry) childVisited.add(normalizeFenKey(childEntry.node.fen));
      remaining += estimateSubtreeBranches(tree, childId, state.side, childVisited, 0);
    }
  }

  return remaining;
}

export function createTreePracticeState(
  tree: MergedCourseTree,
  requestedStartNodeId: string,
  side: PracticeSide,
  strategy: TreePracticeStrategy,
): TreePracticeState {
  const validRequested = tree.nodeById.has(requestedStartNodeId)
    ? requestedStartNodeId
    : tree.root.id;

  const initialPath = getPathToNode(tree, validRequested);
  const initialVisited = new Set(initialPath.map((n) => normalizeFenKey(n.fen)));
  const hasContinuations =
    resolvePracticeContinuations(tree, validRequested, initialVisited).length > 0;

  const startNodeId = hasContinuations ? validRequested : tree.root.id;
  const startPath = getPathToNode(tree, startNodeId);
  const visitedFenKeysOnPath = startPath.map((n) => normalizeFenKey(n.fen));
  const rootContinuations = resolvePracticeContinuations(
    tree,
    startNodeId,
    new Set(visitedFenKeysOnPath),
  );

  return {
    startNodeId,
    side,
    strategy,
    currentNodeId: startNodeId,
    phase: rootContinuations.length === 0 ? 'done' : 'playing',
    forkStack: [],
    pathNodeIds: startPath.map((n) => n.id),
    visitedFenKeysOnPath,
    visitedOpponentEdges: [],
    branchesCompleted: 0,
    branchRepCount: 0,
    lastCompletedPathNodeIds: [],
    replayOpponentByNodeId: null,
    savedPendingRewind: null,
    skippedUserChoices: [],
    mistakesByNodeId: {},
    usedHintNodeIds: [],
    reviewedMoves: 0,
    firstTryMoves: 0,
    missedMoves: [],
    lastFeedback: null,
    revealArrows: [],
    hintSquare: null,
    pendingRewindTarget: null,
  };
}

export function handleLeafReached(
  tree: MergedCourseTree,
  state: TreePracticeState,
): TreePracticeState {
  if (state.replayOpponentByNodeId !== null) {
    const nextRepCount = state.branchRepCount + 1;
    const restoredRewind = state.savedPendingRewind;
    const nextPhase: TreePracticeState['phase'] = restoredRewind
      ? 'rewinding'
      : state.strategy === 'sparring'
        ? 'branch_complete'
        : 'done';
    return {
      ...state,
      branchRepCount: nextRepCount,
      lastCompletedPathNodeIds: state.pathNodeIds,
      replayOpponentByNodeId: null,
      savedPendingRewind: null,
      pendingRewindTarget: restoredRewind,
      phase: nextPhase,
      hintSquare: null,
      revealArrows: [],
      lastFeedback: {
        kind: 'info',
        text: `Replay #${nextRepCount} complete! Replay again or continue.`,
      },
    };
  }

  const branchesCompleted = state.branchesCompleted + 1;

  if (state.strategy === 'sparring') {
    return {
      ...state,
      branchesCompleted,
      branchRepCount: 1,
      lastCompletedPathNodeIds: state.pathNodeIds,
      replayOpponentByNodeId: null,
      savedPendingRewind: null,
      phase: 'branch_complete',
      hintSquare: null,
      revealArrows: [],
      pendingRewindTarget: null,
      lastFeedback: {
        kind: 'info',
        text: 'Line complete! Replay this line or start another sparring line.',
      },
    };
  }

  // Coverage mode: pop nearest ancestor opponent fork with remaining replies
  const nextForkStack = [...state.forkStack];
  while (nextForkStack.length > 0) {
    const top = nextForkStack[nextForkStack.length - 1]!;
    if (top.remainingChildIds.length === 0) {
      nextForkStack.pop();
      continue;
    }

    const [nextChildId, ...restChildIds] = top.remainingChildIds;
    if (restChildIds.length === 0) {
      nextForkStack.pop();
    } else {
      nextForkStack[nextForkStack.length - 1] = {
        forkNodeId: top.forkNodeId,
        remainingChildIds: restChildIds,
      };
    }

    const nextChild = tree.nodeById.get(nextChildId!)?.node;
    const forkNode = tree.nodeById.get(top.forkNodeId)?.node;
    const moveLabel = nextChild
      ? formatMoveAtPly(nextChild.san, nextChild.ply, tree.root.fen)
      : 'next variation';
    const forkMoveNum = forkNode ? Math.floor(forkNode.ply / 2) + 1 : 1;
    const note = `Branch complete! Replay this line or continue to move ${forkMoveNum} (${moveLabel}).`;

    return {
      ...state,
      branchesCompleted,
      branchRepCount: 1,
      lastCompletedPathNodeIds: state.pathNodeIds,
      replayOpponentByNodeId: null,
      savedPendingRewind: null,
      forkStack: nextForkStack,
      phase: 'rewinding',
      hintSquare: null,
      revealArrows: [],
      pendingRewindTarget: {
        forkNodeId: top.forkNodeId,
        nextChildId: nextChildId!,
        note,
      },
      lastFeedback: {
        kind: 'info',
        text: note,
      },
    };
  }

  return {
    ...state,
    branchesCompleted,
    branchRepCount: 1,
    lastCompletedPathNodeIds: state.pathNodeIds,
    replayOpponentByNodeId: null,
    savedPendingRewind: null,
    forkStack: [],
    phase: 'done',
    hintSquare: null,
    revealArrows: [],
    pendingRewindTarget: null,
    lastFeedback: {
      kind: 'info',
      text: 'All branches covered!',
    },
  };
}

export function replayCompletedBranch(
  tree: MergedCourseTree,
  state: TreePracticeState,
): TreePracticeState {
  const sourcePath =
    state.lastCompletedPathNodeIds.length > 0
      ? state.lastCompletedPathNodeIds
      : state.pathNodeIds;
  const replayOpponentByNodeId: Record<string, string> = {};

  for (let i = 0; i < sourcePath.length - 1; i++) {
    const parentId = sourcePath[i]!;
    const childId = sourcePath[i + 1]!;
    const parentEntry = tree.nodeById.get(parentId);
    if (parentEntry && !isUserTurn(parentEntry.node.turn, state.side)) {
      replayOpponentByNodeId[parentId] = childId;
    }
  }

  const startPath = getPathToNode(tree, state.startNodeId);
  const visitedFenKeysOnPath = startPath.map((n) => normalizeFenKey(n.fen));
  const rootContinuations = resolvePracticeContinuations(
    tree,
    state.startNodeId,
    new Set(visitedFenKeysOnPath),
  );

  return {
    ...state,
    currentNodeId: state.startNodeId,
    phase: rootContinuations.length === 0 ? 'done' : 'playing',
    pathNodeIds: startPath.map((n) => n.id),
    visitedFenKeysOnPath,
    hintSquare: null,
    revealArrows: [],
    savedPendingRewind: state.pendingRewindTarget ?? state.savedPendingRewind,
    pendingRewindTarget: null,
    replayOpponentByNodeId,
    lastFeedback: {
      kind: 'info',
      text: 'Replaying branch — play your moves from memory!',
    },
  };
}

export function applyPendingRewind(
  tree: MergedCourseTree,
  state: TreePracticeState,
): { state: TreePracticeState; playedNode: CourseNode | null } {
  const target = state.pendingRewindTarget;
  if (!target) {
    return { state: { ...state, phase: 'playing' }, playedNode: null };
  }

  const forkPath = getPathToNode(tree, target.forkNodeId);
  const nextChildEntry = tree.nodeById.get(target.nextChildId);
  if (!nextChildEntry) {
    return {
      state: handleLeafReached(tree, { ...state, pendingRewindTarget: null }),
      playedNode: null,
    };
  }

  const nextChild = nextChildEntry.node;
  const newPathNodes = [...forkPath, nextChild];
  const edgeKey = `${target.forkNodeId}->${nextChild.id}`;
  const nextVisitedEdges = state.visitedOpponentEdges.includes(edgeKey)
    ? state.visitedOpponentEdges
    : [...state.visitedOpponentEdges, edgeKey];

  const nextState: TreePracticeState = {
    ...state,
    currentNodeId: nextChild.id,
    phase: 'playing',
    branchRepCount: 0,
    replayOpponentByNodeId: null,
    savedPendingRewind: null,
    pathNodeIds: newPathNodes.map((n) => n.id),
    visitedFenKeysOnPath: newPathNodes.map((n) => normalizeFenKey(n.fen)),
    visitedOpponentEdges: nextVisitedEdges,
    hintSquare: null,
    revealArrows: [],
    pendingRewindTarget: null,
    lastFeedback: {
      kind: 'info',
      text: target.note,
    },
  };

  // Check if the rewound opponent reply itself is a leaf
  const afterContinuations = resolvePracticeContinuations(
    tree,
    nextChild.id,
    new Set(nextState.visitedFenKeysOnPath),
  );
  if (afterContinuations.length === 0) {
    return {
      state: handleLeafReached(tree, nextState),
      playedNode: nextChild,
    };
  }

  return { state: nextState, playedNode: nextChild };
}

export function stepOpponentOrComplete(
  tree: MergedCourseTree,
  state: TreePracticeState,
  rng: () => number = Math.random,
  opponentMoveWeights?: Record<string, number>,
): { state: TreePracticeState; playedNode: CourseNode | null; reachedLeaf: boolean } {
  if (state.phase !== 'playing') {
    return { state, playedNode: null, reachedLeaf: false };
  }

  const currentEntry = tree.nodeById.get(state.currentNodeId);
  if (!currentEntry) {
    return {
      state: handleLeafReached(tree, state),
      playedNode: null,
      reachedLeaf: true,
    };
  }

  const currentNode = currentEntry.node;
  if (isUserTurn(currentNode.turn, state.side)) {
    return { state, playedNode: null, reachedLeaf: false };
  }

  const visitedSet = new Set(state.visitedFenKeysOnPath);
  const oppChildren = resolvePracticeContinuations(tree, state.currentNodeId, visitedSet);
  if (oppChildren.length === 0) {
    return {
      state: handleLeafReached(tree, state),
      playedNode: null,
      reachedLeaf: true,
    };
  }

  let chosen: CourseNode;
  const nextForkStack = [...state.forkStack];
  const replayTargetId = state.replayOpponentByNodeId?.[state.currentNodeId];
  const replayMatch = replayTargetId ? oppChildren.find((c) => c.id === replayTargetId) : undefined;

  if (replayMatch) {
    chosen = replayMatch;
  } else if (state.strategy === 'coverage') {
    chosen = oppChildren[0]!;
    if (oppChildren.length > 1) {
      nextForkStack.push({
        forkNodeId: state.currentNodeId,
        remainingChildIds: oppChildren.slice(1).map((c) => c.id),
      });
    }
  } else {
    const unvisited = oppChildren.filter(
      (c) => !state.visitedOpponentEdges.includes(`${state.currentNodeId}->${c.id}`),
    );
    const pool = unvisited.length > 0 ? unvisited : oppChildren;
    chosen =
      opponentMoveWeights !== undefined
        ? selectWeightedOpponentChild(pool, opponentMoveWeights, rng)
        : pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))]!;
  }

  const edgeKey = `${state.currentNodeId}->${chosen.id}`;
  const nextVisitedEdges = state.visitedOpponentEdges.includes(edgeKey)
    ? state.visitedOpponentEdges
    : [...state.visitedOpponentEdges, edgeKey];

  const nextVisitedFens = [...state.visitedFenKeysOnPath, normalizeFenKey(chosen.fen)];
  const nextPath = [...state.pathNodeIds, chosen.id];

  const nextState: TreePracticeState = {
    ...state,
    currentNodeId: chosen.id,
    forkStack: nextForkStack,
    pathNodeIds: nextPath,
    visitedFenKeysOnPath: nextVisitedFens,
    visitedOpponentEdges: nextVisitedEdges,
    hintSquare: null,
    revealArrows: [],
    lastFeedback: null,
  };

  const afterContinuations = resolvePracticeContinuations(
    tree,
    chosen.id,
    new Set(nextVisitedFens),
  );
  if (afterContinuations.length === 0) {
    return {
      state: handleLeafReached(tree, nextState),
      playedNode: chosen,
      reachedLeaf: true,
    };
  }

  return { state: nextState, playedNode: chosen, reachedLeaf: false };
}

export function submitTreePracticeMove(
  tree: MergedCourseTree,
  state: TreePracticeState,
  playedUci: string,
): {
  state: TreePracticeState;
  outcome: 'correct' | 'wrong';
  matchedNode: CourseNode | null;
  firstTry: boolean;
  mistakesBefore: number;
  usedHint: boolean;
} {
  const emptyResult = {
    state,
    outcome: 'wrong' as const,
    matchedNode: null,
    firstTry: false,
    mistakesBefore: 0,
    usedHint: false,
  };

  if (state.phase !== 'playing') return emptyResult;
  const currentEntry = tree.nodeById.get(state.currentNodeId);
  if (!currentEntry) return emptyResult;

  const currentNode = currentEntry.node;
  if (!isUserTurn(currentNode.turn, state.side)) return emptyResult;

  const visitedSet = new Set(state.visitedFenKeysOnPath);
  const expected = resolvePracticeContinuations(tree, state.currentNodeId, visitedSet);
  if (expected.length === 0) return emptyResult;

  const normPlayed = normalizeCastlingUci(currentNode.fen, playedUci);
  const matched = expected.find(
    (c) => normalizeCastlingUci(currentNode.fen, c.uci) === normPlayed,
  );

  const prevMistakes = state.mistakesByNodeId[state.currentNodeId] ?? 0;
  const usedHint = state.usedHintNodeIds.includes(state.currentNodeId);

  if (matched) {
    const firstTry = prevMistakes === 0 && !usedHint;
    const nextReviewedMoves = state.reviewedMoves + 1;
    const nextFirstTryMoves = state.firstTryMoves + (firstTry ? 1 : 0);

    let nextSkipped = state.skippedUserChoices.map((entry) =>
      entry.parentNodeId === state.currentNodeId
        ? {
            ...entry,
            unplayedMoves: entry.unplayedMoves.filter((m) => m.nodeId !== matched.id),
          }
        : entry,
    ).filter((entry) => entry.unplayedMoves.length > 0);

    let feedback: TreePracticeState['lastFeedback'] = null;
    if (expected.length > 1) {
      const others = expected.filter((c) => c.id !== matched.id);
      if (others.length > 0) {
        const otherLabels = others
          .map((o) => formatMoveAtPly(o.san, o.ply, tree.root.fen))
          .join(', ');
        feedback = {
          kind: 'info',
          text: `Also in course: ${otherLabels}`,
        };

        const alreadyTracked = nextSkipped.some(
          (s) => s.parentNodeId === state.currentNodeId,
        );
        if (!alreadyTracked) {
          nextSkipped = [
            ...nextSkipped,
            {
              parentNodeId: state.currentNodeId,
              parentPly: currentNode.ply,
              unplayedMoves: others.map((o) => ({
                nodeId: o.id,
                san: o.san,
                uci: o.uci,
              })),
            },
          ];
        }
      }
    }

    const nextVisitedFens = [...state.visitedFenKeysOnPath, normalizeFenKey(matched.fen)];
    const nextPath = [...state.pathNodeIds, matched.id];

    const nextState: TreePracticeState = {
      ...state,
      currentNodeId: matched.id,
      pathNodeIds: nextPath,
      visitedFenKeysOnPath: nextVisitedFens,
      skippedUserChoices: nextSkipped,
      reviewedMoves: nextReviewedMoves,
      firstTryMoves: nextFirstTryMoves,
      hintSquare: null,
      revealArrows: [],
      lastFeedback: feedback,
    };

    const afterContinuations = resolvePracticeContinuations(
      tree,
      matched.id,
      new Set(nextVisitedFens),
    );
    if (afterContinuations.length === 0) {
      const leafState = handleLeafReached(tree, nextState);
      return {
        state: leafState,
        outcome: 'correct',
        matchedNode: matched,
        firstTry,
        mistakesBefore: prevMistakes,
        usedHint,
      };
    }

    return {
      state: nextState,
      outcome: 'correct',
      matchedNode: matched,
      firstTry,
      mistakesBefore: prevMistakes,
      usedHint,
    };
  }

  // Wrong move
  const nextMistakes = prevMistakes + 1;
  const nextMistakesMap = {
    ...state.mistakesByNodeId,
    [state.currentNodeId]: nextMistakes,
  };

  if (prevMistakes === 0) {
    const alreadyMissed = state.missedMoves.some(
      (m) => m.parentNodeId === state.currentNodeId,
    );
    const nextMissed = alreadyMissed
      ? state.missedMoves
      : [
          ...state.missedMoves,
          {
            parentNodeId: state.currentNodeId,
            expectedSans: expected.map((c) => c.san),
            expectedUci: expected[0]!.uci,
            ply: currentNode.ply + 1,
          },
        ];

    return {
      state: {
        ...state,
        mistakesByNodeId: nextMistakesMap,
        missedMoves: nextMissed,
        revealArrows: [],
        lastFeedback: {
          kind: 'error',
          text: 'Not quite — try again, or use Hint.',
        },
      },
      outcome: 'wrong',
      matchedNode: null,
      firstTry: false,
      mistakesBefore: prevMistakes,
      usedHint,
    };
  }

  const revealArrows: BoardArrow[] = expected
    .slice(0, 4)
    .filter((c) => c.uci.length >= 4)
    .map((c) => ({
      orig: c.uci.slice(0, 2),
      dest: c.uci.slice(2, 4),
      brush: 'green' as const,
    }));

  const expectedLabel = expected.map((c) => c.san).join(' or ');
  const comment = expected[0]!.comments.join(' ').trim();

  return {
    state: {
      ...state,
      mistakesByNodeId: nextMistakesMap,
      revealArrows,
      lastFeedback: {
        kind: 'error',
        text: `Expected ${expectedLabel}${comment ? ` — ${comment}` : ''}`,
      },
    },
    outcome: 'wrong',
    matchedNode: null,
    firstTry: false,
    mistakesBefore: prevMistakes,
    usedHint,
  };
}

export function requestTreePracticeHint(
  tree: MergedCourseTree,
  state: TreePracticeState,
): TreePracticeState {
  if (state.phase !== 'playing') return state;
  const currentEntry = tree.nodeById.get(state.currentNodeId);
  if (!currentEntry || !isUserTurn(currentEntry.node.turn, state.side)) return state;

  const expected = resolvePracticeContinuations(
    tree,
    state.currentNodeId,
    new Set(state.visitedFenKeysOnPath),
  );
  if (expected.length === 0 || expected[0]!.uci.length < 2) return state;

  const usedHintNodeIds = state.usedHintNodeIds.includes(state.currentNodeId)
    ? state.usedHintNodeIds
    : [...state.usedHintNodeIds, state.currentNodeId];

  return {
    ...state,
    hintSquare: expected[0]!.uci.slice(0, 2),
    usedHintNodeIds,
  };
}

export function canSkipTreePracticeBranch(state: TreePracticeState): boolean {
  if (state.phase === 'done') return false;
  if (state.strategy === 'sparring') return true;
  if (state.phase === 'rewinding') return Boolean(state.pendingRewindTarget);
  return (
    Boolean(state.savedPendingRewind) ||
    state.forkStack.some((f) => f.remainingChildIds.length > 0)
  );
}

export function skipToNextTreePracticeBranch(
  tree: MergedCourseTree,
  state: TreePracticeState,
): { state: TreePracticeState; playedNode: CourseNode | null } {
  if (state.phase === 'done') {
    return { state, playedNode: null };
  }

  if (state.phase === 'rewinding' && state.pendingRewindTarget) {
    return applyPendingRewind(tree, state);
  }

  if (state.savedPendingRewind) {
    return applyPendingRewind(tree, {
      ...state,
      replayOpponentByNodeId: null,
      savedPendingRewind: null,
      pendingRewindTarget: state.savedPendingRewind,
    });
  }

  const nextForkStack = [...state.forkStack];
  while (nextForkStack.length > 0) {
    const top = nextForkStack[nextForkStack.length - 1]!;
    if (top.remainingChildIds.length === 0) {
      nextForkStack.pop();
      continue;
    }

    const [nextChildId, ...restChildIds] = top.remainingChildIds;
    if (restChildIds.length === 0) {
      nextForkStack.pop();
    } else {
      nextForkStack[nextForkStack.length - 1] = {
        forkNodeId: top.forkNodeId,
        remainingChildIds: restChildIds,
      };
    }

    const nextChild = tree.nodeById.get(nextChildId!)?.node;
    const forkNode = tree.nodeById.get(top.forkNodeId)?.node;
    const moveLabel = nextChild
      ? formatMoveAtPly(nextChild.san, nextChild.ply, tree.root.fen)
      : 'next variation';
    const forkMoveNum = forkNode ? Math.floor(forkNode.ply / 2) + 1 : 1;
    const note = `Skipped to move ${forkMoveNum} (${moveLabel}).`;

    return applyPendingRewind(tree, {
      ...state,
      forkStack: nextForkStack,
      replayOpponentByNodeId: null,
      savedPendingRewind: null,
      pendingRewindTarget: {
        forkNodeId: top.forkNodeId,
        nextChildId: nextChildId!,
        note,
      },
    });
  }

  return { state, playedNode: null };
}
