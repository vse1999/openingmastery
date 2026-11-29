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
