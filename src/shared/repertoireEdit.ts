import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { parseUci } from 'chessops/util';
import { isScratchNodeId, normalizeCastlingUci, SCRATCH_PREFIX } from './analysis';
import { normalizeFenKey, stableHash } from './hash';
import type { BoardArrow, BoardHighlight, CourseNode } from './types';

function makePermanentNodeId(parentId: string, uci: string): string {
  return stableHash(`${parentId}:${uci}:${Date.now()}:${Math.random()}`).slice(0, 16);
}

function findPath(node: CourseNode, targetId: string, path: CourseNode[]): CourseNode[] | null {
  path.push(node);
  if (node.id === targetId) return path;
  for (const child of node.children) {
    const found = findPath(child, targetId, path);
    if (found) return found;
  }
  path.pop();
  return null;
}

function cloneTree(node: CourseNode): CourseNode {
  return {
    ...node,
    nags: [...node.nags],
    preComments: [...node.preComments],
    comments: [...node.comments],
    arrows: node.arrows.map((a) => ({ ...a })),
    highlights: node.highlights.map((h) => ({ ...h })),
    tquTags: [...node.tquTags],
    children: node.children.map(cloneTree),
  };
}

/**
 * Promotes a scratch analysis node (and any scratch ancestors along the path from
 * the deepest permanent course node) into permanent course nodes.
 */
export function promoteScratchToRepertoire(
  root: CourseNode,
  targetNodeId: string,
): { root: CourseNode; newNodeId: string; addedCount: number } | null {
  const path = findPath(root, targetNodeId, []);
  if (!path) return null;

  const clonedRoot = cloneTree(root);
  const clonedPath = findPath(clonedRoot, targetNodeId, []);
  if (!clonedPath) return null;

  let addedCount = 0;
  let lastId = targetNodeId;

  for (let i = 1; i < clonedPath.length; i++) {
    const node = clonedPath[i]!;
    const parent = clonedPath[i - 1]!;
    if (isScratchNodeId(node.id) || node.id.startsWith(SCRATCH_PREFIX)) {
      node.id = makePermanentNodeId(parent.id, node.uci);
      addedCount++;
    }
    lastId = node.id;
  }

  if (addedCount === 0) return null;
  return { root: clonedRoot, newNodeId: lastId, addedCount };
}

/**
 * Finds the first node in `root` whose normalized FEN matches `targetFenKey`,
 * then appends the sequence of UCI moves (skipping moves that already exist).
 */
export function addMovesAtFen(
  root: CourseNode,
  targetFenKey: string,
  ucis: readonly string[],
): { root: CourseNode; lastNodeId: string; addedCount: number } | null {
  if (ucis.length === 0) return null;
  const clonedRoot = cloneTree(root);

  let targetNode: CourseNode | null = null;
  const queue: CourseNode[] = [clonedRoot];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (normalizeFenKey(cur.fen) === targetFenKey) {
      targetNode = cur;
      break;
    }
    for (const child of cur.children) {
      queue.push(child);
    }
  }
  if (!targetNode) return null;

  let current = targetNode;
  let addedCount = 0;

  for (const rawUci of ucis) {
    const normUci = normalizeCastlingUci(current.fen, rawUci);
    const existing = current.children.find(
      (c) => normalizeCastlingUci(current.fen, c.uci) === normUci,
    );
    if (existing) {
      current = existing;
      continue;
    }

    const setupRes = parseFen(current.fen);
    if (setupRes.isErr) break;
    const posRes = Chess.fromSetup(setupRes.value);
    if (posRes.isErr) break;
    const pos = posRes.value;
    const move = parseUci(normUci);
    if (!move || !pos.isLegal(move)) break;

    const san = makeSan(pos, move);
    pos.play(move);
    const nextFen = makeFen(pos.toSetup());

    const newNode: CourseNode = {
      id: makePermanentNodeId(current.id, normUci),
      san,
      uci: normUci,
      fen: nextFen,
      ply: current.ply + 1,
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
    current.children.push(newNode);
    current = newNode;
    addedCount++;
  }

  return { root: clonedRoot, lastNodeId: current.id, addedCount };
}

/**
 * Promotes `nodeId` to index 0 (mainline) among its parent's children.
 */
export function promoteVariation(root: CourseNode, nodeId: string): CourseNode | null {
  if (root.id === nodeId) return null;
  const clonedRoot = cloneTree(root);
  const path = findPath(clonedRoot, nodeId, []);
  if (!path || path.length < 2) return null;

  const parent = path[path.length - 2]!;
  const idx = parent.children.findIndex((c) => c.id === nodeId);
  if (idx <= 0) return null;

  const [picked] = parent.children.splice(idx, 1);
  parent.children.unshift(picked!);
  return clonedRoot;
}

/**
 * Deletes `nodeId` and its entire subtree from `root`, returning the updated root
 * and the parent node ID to focus next.
 */
export function deleteSubtree(
  root: CourseNode,
  nodeId: string,
): { root: CourseNode; fallbackNodeId: string } | null {
  if (root.id === nodeId) return null;
  const clonedRoot = cloneTree(root);
  const path = findPath(clonedRoot, nodeId, []);
  if (!path || path.length < 2) return null;

  const parent = path[path.length - 2]!;
  const idx = parent.children.findIndex((c) => c.id === nodeId);
  if (idx === -1) return null;

  parent.children.splice(idx, 1);
  return { root: clonedRoot, fallbackNodeId: parent.id };
}

/**
 * Updates arrows, highlights, or NAGs on a specific node in `root`.
 */
export function updateNodeAnnotations(
  root: CourseNode,
  nodeId: string,
  patch: { arrows?: BoardArrow[]; highlights?: BoardHighlight[]; nags?: number[] },
): CourseNode | null {
  const clonedRoot = cloneTree(root);
  const path = findPath(clonedRoot, nodeId, []);
  if (!path) return null;

  const node = path[path.length - 1]!;
  if (patch.arrows !== undefined) {
    node.arrows = patch.arrows.map((a) => ({ ...a }));
  }
  if (patch.highlights !== undefined) {
    node.highlights = patch.highlights.map((h) => ({ ...h }));
  }
  if (patch.nags !== undefined) {
    node.nags = [...patch.nags];
  }
  return clonedRoot;
}

/**
 * Computes chapter `lineCount`, `moveCount`, and `avgDepth` from a `CourseNode` tree.
 */
export function recomputeChapterMetrics(root: CourseNode): {
  lineCount: number;
  moveCount: number;
  avgDepth: number;
} {
  let lineCount = 0;
  let moveCount = 0;
  let totalDepth = 0;

  const dfs = (node: CourseNode, depth: number) => {
    if (node.children.length === 0) {
      if (depth > 0) {
        lineCount++;
        totalDepth += depth;
      }
      return;
    }
    for (const child of node.children) {
      if (!child.isNullMove) moveCount++;
      dfs(child, child.isNullMove ? depth : depth + 1);
    }
  };

  dfs(root, 0);
  const avgDepth = lineCount > 0 ? Math.round((totalDepth / lineCount) * 10) / 10 : 0;
  return { lineCount, moveCount, avgDepth };
}
