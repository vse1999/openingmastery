import { Chess, normalizeMove } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { makeUci, parseUci } from 'chessops/util';
import type { CourseNode } from './types';

export const SCRATCH_PREFIX = 'scratch:';

const CASTLING_KING_DEST_UCIS = new Set(['e1g1', 'e1c1', 'e8g8', 'e8c8']);

/**
 * Normalizes standard king-destination castling UCIs (`e1g1`, `e1c1`, `e8g8`, `e8c8`)
 * into chessops's canonical rook-destination castling UCIs (`e1h1`, `e1a1`, `e8h8`, `e8a8`)
 * when legal in `fen`.
 */
export function normalizeCastlingUci(fen: string, uci: string): string {
  if (!CASTLING_KING_DEST_UCIS.has(uci)) return uci;
  const setupRes = parseFen(fen);
  if (setupRes.isErr) return uci;
  const posRes = Chess.fromSetup(setupRes.value);
  if (posRes.isErr) return uci;
  const pos = posRes.value;
  const move = parseUci(uci);
  if (!move) return uci;
  const normalized = normalizeMove(pos, move);
  return pos.isLegal(normalized) ? makeUci(normalized) : uci;
}

export function isScratchNodeId(id: string): boolean {
  return id.startsWith(SCRATCH_PREFIX);
}

function findNodePath(
  node: CourseNode,
  targetId: string,
  path: CourseNode[],
): CourseNode[] | null {
  path.push(node);
  if (node.id === targetId) return path;
  for (const child of node.children) {
    const found = findNodePath(child, targetId, path);
    if (found) return found;
  }
  path.pop();
  return null;
}

function cloneWithAppendedChild(
  node: CourseNode,
  path: CourseNode[],
  depth: number,
  newChild: CourseNode,
): CourseNode {
  if (depth === path.length - 1) {
    return {
      ...node,
      children: [...node.children, newChild],
    };
  }
  const nextTarget = path[depth + 1]!;
  return {
    ...node,
    children: node.children.map((c) =>
      c.id === nextTarget.id ? cloneWithAppendedChild(c, path, depth + 1, newChild) : c,
    ),
  };
}

export interface PlayAnalysisMoveResult {
  root: CourseNode;
  nextNodeId: string;
  created: boolean;
  san: string;
}

/**
 * Plays a legal move from `activeNodeId`. If the move already exists in the tree,
 * returns the existing node without cloning. Otherwise immutably clones only the
 * path from `root` to `activeNodeId` (`O(depth)`) and appends a scratch variation.
 */
export function playAnalysisMove(
  root: CourseNode,
  activeNodeId: string,
  uci: string,
): PlayAnalysisMoveResult | null {
  const path = findNodePath(root, activeNodeId, []);
  if (!path) return null;

  const activeNode = path[path.length - 1]!;
  const normalizedUci = normalizeCastlingUci(activeNode.fen, uci);
  const existing = activeNode.children.find((c) => c.uci === normalizedUci);
  if (existing) {
    return {
      root,
      nextNodeId: existing.id,
      created: false,
      san: existing.san,
    };
  }

  const setupRes = parseFen(activeNode.fen);
  if (setupRes.isErr) return null;
  const posRes = Chess.fromSetup(setupRes.value);
  if (posRes.isErr) return null;

  const pos = posRes.value;
  const move = parseUci(normalizedUci);
  if (!move || !pos.isLegal(move)) return null;

  const san = makeSan(pos, move);
  pos.play(move);
  const nextFen = makeFen(pos.toSetup());

  const newNode: CourseNode = {
    id: `${SCRATCH_PREFIX}${activeNode.id}:${normalizedUci}`,
    san,
    uci: normalizedUci,
    fen: nextFen,
    ply: activeNode.ply + 1,
    turn: pos.turn === 'white' ? 'w' : 'b',
    nags: [],
    preComments: [],
    comments: [],
    arrows: [],
    highlights: [],
    tquTags: [],
    isNullMove: false,
    children: [],
  };

  const nextRoot = cloneWithAppendedChild(root, path, 0, newNode);
  return {
    root: nextRoot,
    nextNodeId: newNode.id,
    created: true,
    san,
  };
}

/**
 * Returns the deepest ancestor of `targetNodeId` (inclusive) that belongs to
 * the imported course (i.e. not a scratch analysis node), falling back to `root.id`.
 */
export function findNearestCourseNodeId(root: CourseNode, targetNodeId: string): string {
  const path = findNodePath(root, targetNodeId, []);
  if (!path) return root.id;
  for (let i = path.length - 1; i >= 0; i--) {
    const node = path[i]!;
    if (!isScratchNodeId(node.id)) return node.id;
  }
  return root.id;
}

/**
 * Finds the divergence node of the next non-scratch variation in DFS order
 * after the line passing through `activeNodeId`, or `null` if none exists.
 */
export function findNextVariationNodeId(root: CourseNode, activeNodeId: string): string | null {
  const courseNodeId = isScratchNodeId(activeNodeId)
    ? findNearestCourseNodeId(root, activeNodeId)
    : activeNodeId;
  const path = findNodePath(root, courseNodeId, []);
  if (!path) return null;

  const fullPath = [...path];
  let curr = fullPath[fullPath.length - 1]!;
  while (curr) {
    const nextCourseChild = curr.children.find((c) => !isScratchNodeId(c.id));
    if (!nextCourseChild) break;
    fullPath.push(nextCourseChild);
    curr = nextCourseChild;
  }

  for (let i = fullPath.length - 2; i >= 0; i--) {
    const parent = fullPath[i]!;
    const child = fullPath[i + 1]!;
    const courseChildren = parent.children.filter((c) => !isScratchNodeId(c.id));
    const idx = courseChildren.findIndex((c) => c.id === child.id);
    if (idx !== -1 && idx + 1 < courseChildren.length) {
      return courseChildren[idx + 1]!.id;
    }
  }

  return null;
}

export interface CommentVariationStepInput {
  san: string;
  uci: string;
  fen: string;
  turn: 'w' | 'b';
  isNullMove: boolean;
  nags: readonly number[];
}

export interface InjectCommentVariationResult {
  root: CourseNode;
  targetNodeId: string;
  created: boolean;
  san: string;
}

/**
 * Injects a validated comment line as a scratch variation starting from `anchorNodeId`,
 * reusing any existing matching child nodes along the prefix, and returns the node ID
 * for `targetStepIndex`.
 */
export function injectCommentVariation(
  root: CourseNode,
  anchorNodeId: string,
  steps: readonly CommentVariationStepInput[],
  targetStepIndex: number,
): InjectCommentVariationResult | null {
  if (steps.length === 0) return null;
  const anchorPath = findNodePath(root, anchorNodeId, []);
  if (!anchorPath) return null;

  const targetIdx = Math.max(0, Math.min(targetStepIndex, steps.length - 1));
  const anchorNode = anchorPath[anchorPath.length - 1]!;

  let current: CourseNode = anchorNode;
  const matchedIds: string[] = [];
  let divergeIdx = 0;

  for (; divergeIdx < steps.length; divergeIdx++) {
    const step = steps[divergeIdx]!;
    const existing = current.children.find((c) => {
      if (step.isNullMove) return c.isNullMove;
      if (c.isNullMove) return false;
      return normalizeCastlingUci(current.fen, c.uci) === normalizeCastlingUci(current.fen, step.uci);
    });
    if (!existing) break;
    matchedIds.push(existing.id);
    current = existing;
  }

  // All steps already exist in the tree — zero cloning needed
  if (divergeIdx === steps.length) {
    return {
      root,
      targetNodeId: matchedIds[targetIdx]!,
      created: false,
      san: steps[targetIdx]!.san,
    };
  }

  // Build linked chain of new scratch CourseNode objects from divergeIdx onwards
  const newNodes: CourseNode[] = [];
  let parentId = current.id;
  let parentFen = current.fen;
  let parentPly = current.ply;

  for (let i = divergeIdx; i < steps.length; i++) {
    const step = steps[i]!;
    const normUci = step.isNullMove ? '--' : normalizeCastlingUci(parentFen, step.uci);
    const id = `${SCRATCH_PREFIX}${parentId}:${normUci || '--'}`;
    const node: CourseNode = {
      id,
      san: step.san,
      uci: normUci,
      fen: step.fen,
      ply: parentPly + 1,
      turn: step.turn,
      nags: [...step.nags],
      preComments: [],
      comments: [],
      arrows: [],
      highlights: [],
      tquTags: [],
      isNullMove: step.isNullMove,
      children: [],
    };
    if (newNodes.length > 0) {
      newNodes[newNodes.length - 1]!.children.push(node);
    }
    newNodes.push(node);
    parentId = id;
    parentFen = step.fen;
    parentPly += 1;
  }

  const divergePath = findNodePath(root, current.id, []);
  if (!divergePath) return null;

  const nextRoot = cloneWithAppendedChild(root, divergePath, 0, newNodes[0]!);
  const targetNodeId =
    targetIdx < matchedIds.length
      ? matchedIds[targetIdx]!
      : newNodes[targetIdx - divergeIdx]!.id;

  return {
    root: nextRoot,
    targetNodeId,
    created: true,
    san: steps[targetIdx]!.san,
  };
}
