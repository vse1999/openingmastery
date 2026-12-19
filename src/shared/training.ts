import { normalizeCastlingUci } from './analysis';
import { makeCardId, makeLineId, normalizeFenKey } from './hash';
import { cleanCommentText, fixMojibake } from './pgn';
import type { CardRecord, ChapterData, CourseColor, CourseNode } from './types';

export function getNodeComment(
  node: CourseNode,
  nodeEdits?: Record<string, string>,
): string {
  const edited = nodeEdits?.[node.id];
  if (edited !== undefined) return edited.trim();
  return cleanCommentText(node.comments.join(' '));
}

function cloneNodeWithEdits(
  node: CourseNode,
  nodeEdits: Record<string, string>,
): CourseNode {
  const edited = nodeEdits[node.id];
  const comments =
    edited !== undefined ? (edited.trim() ? [edited.trim()] : []) : node.comments;
  return {
    ...node,
    comments,
    children: node.children.map((child) => cloneNodeWithEdits(child, nodeEdits)),
  };
}

export function applyNodeEditsToChapters(
  chapters: ChapterData[],
  nodeEdits: Record<string, string>,
): ChapterData[] {
  if (Object.keys(nodeEdits).length === 0) return chapters;
  return chapters.map((ch) => ({
    ...ch,
    root: cloneNodeWithEdits(ch.root, nodeEdits),
  }));
}

export interface EnumeratedLine {
  lineId: string;
  chapterIdx: number;
  chapterTitle: string;
  startFen: string;
  nodes: CourseNode[]; // path from root's first move to leaf (excludes root node)
  rootNode: CourseNode;
}

export interface UserMoveStep {
  node: CourseNode;
  parentFen: string;
  fenKey: string;
  cardId: string;
  uci: string;
  san: string;
}

export interface DueLineItem {
  line: EnumeratedLine;
  effectiveColor: CourseColor;
  dueCardIds: string[];
  mostOverdueAt: number;
  startIndex: number;
}

export function enumerateChapterLines(chapter: ChapterData): EnumeratedLine[] {
  const lines: EnumeratedLine[] = [];
  if (chapter.root.children.length === 0) return lines;

  const dfs = (node: CourseNode, path: CourseNode[]) => {
    if (node.children.length === 0) {
      if (path.length > 0 && path.some((n) => !n.isNullMove)) {
        lines.push({
          lineId: makeLineId(
            chapter.idx,
            path.map((n) => n.id),
          ),
          chapterIdx: chapter.idx,
          chapterTitle: fixMojibake(chapter.title),
          startFen: chapter.startFen,
          nodes: [...path],
          rootNode: chapter.root,
        });
      }
      return;
    }

    for (const child of node.children) {
      path.push(child);
      dfs(child, path);
      path.pop();
    }
  };

  dfs(chapter.root, []);
  return lines;
}

export function isUserTurn(turn: 'w' | 'b', effectiveColor: CourseColor): boolean {
  if (effectiveColor === 'both') return true;
  return (effectiveColor === 'white' && turn === 'w') || (effectiveColor === 'black' && turn === 'b');
}

export function extractUserMovesForLine(
  courseId: string,
  line: EnumeratedLine,
  effectiveColor: CourseColor,
): UserMoveStep[] {
  const steps: UserMoveStep[] = [];
  for (let i = 0; i < line.nodes.length; i++) {
    const node = line.nodes[i]!;
    if (node.isNullMove) continue;
    const parentNode = i === 0 ? line.rootNode : line.nodes[i - 1]!;
    if (isUserTurn(parentNode.turn, effectiveColor)) {
      const fenKey = normalizeFenKey(parentNode.fen);
      steps.push({
        node,
        parentFen: parentNode.fen,
        fenKey,
        cardId: makeCardId(courseId, fenKey, node.uci),
        uci: node.uci,
        san: node.san,
      });
    }
  }
  return steps;
}

export function buildPositionRepertoireMap(
  chapters: ChapterData[],
): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();

  const walk = (parent: CourseNode) => {
    const fenKey = normalizeFenKey(parent.fen);
    for (const child of parent.children) {
      if (!child.isNullMove) {
        let set = map.get(fenKey);
        if (!set) {
          set = new Set<string>();
          map.set(fenKey, set);
        }
        set.add(child.uci);
      }
      walk(child);
    }
  };

  for (const ch of chapters) {
    walk(ch.root);
  }
  return map;
}

export type MoveCheckResult = 'correct' | 'alternative' | 'wrong';

export function checkUserMove(
  repertoireMap: Map<string, Set<string>>,
  positionFen: string,
  expectedUci: string,
  playedUci: string,
): MoveCheckResult {
  const normPlayed = normalizeCastlingUci(positionFen, playedUci);
  const normExpected = normalizeCastlingUci(positionFen, expectedUci);
  if (normPlayed === normExpected) return 'correct';
  const fenKey = normalizeFenKey(positionFen);
  const allowed = repertoireMap.get(fenKey);
  if (allowed && allowed.has(normPlayed)) {
    return 'alternative';
  }
  return 'wrong';
}

function collectSubtreeDueCards(
  courseId: string,
  parent: CourseNode,
  effectiveColor: CourseColor,
  dueCardIds: Set<string>,
  found: Set<string>,
) {
  const parentFenKey = normalizeFenKey(parent.fen);
  for (const child of parent.children) {
    if (!child.isNullMove && isUserTurn(parent.turn, effectiveColor)) {
      const cid = makeCardId(courseId, parentFenKey, child.uci);
      if (dueCardIds.has(cid)) {
        found.add(cid);
      }
    }
    collectSubtreeDueCards(courseId, child, effectiveColor, dueCardIds, found);
  }
}

function buildUserEdgeCardIdMap(
  courseId: string,
  root: CourseNode,
  effectiveColor: CourseColor,
): Map<string, string> {
  const edgeCardIds = new Map<string, string>();
  const walk = (parent: CourseNode) => {
    const userTurn = isUserTurn(parent.turn, effectiveColor);
    const parentFenKey = userTurn ? normalizeFenKey(parent.fen) : '';
    for (const child of parent.children) {
      if (userTurn && !child.isNullMove) {
        edgeCardIds.set(child.id, makeCardId(courseId, parentFenKey, child.uci));
      }
      walk(child);
    }
  };
  walk(root);
  return edgeCardIds;
}

function collectSubtreeDueCardsFast(
  parent: CourseNode,
  userEdgeCardId: Map<string, string>,
  dueCardIds: Set<string>,
  found: Set<string>,
) {
  for (const child of parent.children) {
    const cid = userEdgeCardId.get(child.id);
    if (cid !== undefined && dueCardIds.has(cid)) {
      found.add(cid);
    }
    collectSubtreeDueCardsFast(child, userEdgeCardId, dueCardIds, found);
  }
}

function pickBestOpponentBranchFast(
  parentNode: CourseNode,
  userEdgeCardId: Map<string, string>,
  dueCardIds: Set<string>,
): CourseNode | null {
  if (parentNode.children.length === 0) return null;
  if (parentNode.children.length === 1) return parentNode.children[0]!;

  let bestChild = parentNode.children[0]!;
  let bestCount = -1;

  for (const child of parentNode.children) {
    const found = new Set<string>();
    const cid = userEdgeCardId.get(child.id);
    if (cid !== undefined && dueCardIds.has(cid)) {
      found.add(cid);
    }
    collectSubtreeDueCardsFast(child, userEdgeCardId, dueCardIds, found);
    if (found.size > bestCount) {
      bestCount = found.size;
      bestChild = child;
    }
  }

  return bestChild;
}

/**
 * When multiple opponent replies exist at `parentNode`, selects the child branch
 * whose subtree contains the most due cards.
 */
export function pickBestOpponentBranch(
  courseId: string,
  parentNode: CourseNode,
  effectiveColor: CourseColor,
  dueCardIds: Set<string>,
): CourseNode | null {
  if (parentNode.children.length === 0) return null;
  if (parentNode.children.length === 1) return parentNode.children[0]!;

  let bestChild = parentNode.children[0]!;
  let bestCount = -1;

  for (const child of parentNode.children) {
    const found = new Set<string>();
    const parentFenKey = normalizeFenKey(parentNode.fen);
    if (!child.isNullMove && isUserTurn(parentNode.turn, effectiveColor)) {
      const cid = makeCardId(courseId, parentFenKey, child.uci);
      if (dueCardIds.has(cid)) found.add(cid);
    }
    collectSubtreeDueCards(courseId, child, effectiveColor, dueCardIds, found);
    if (found.size > bestCount) {
      bestCount = found.size;
      bestChild = child;
    }
  }

  return bestChild;
}

export function computeReviewStartIndex(
  courseId: string,
  line: EnumeratedLine,
  effectiveColor: CourseColor,
  dueCardIds: Set<string>,
  startMode: 'start' | 'near-due',
): number {
  if (startMode === 'start') return 0;

  for (let i = 0; i < line.nodes.length; i++) {
    const node = line.nodes[i]!;
    if (node.isNullMove) continue;
    const parent = i === 0 ? line.rootNode : line.nodes[i - 1]!;
    if (isUserTurn(parent.turn, effectiveColor)) {
      const cid = makeCardId(courseId, normalizeFenKey(parent.fen), node.uci);
      if (dueCardIds.has(cid)) {
        // ~3 full moves (6 plies) before the first due card
        return Math.max(0, i - 6);
      }
    }
  }
  return 0;
}

function computeReviewStartIndexFast(
  line: EnumeratedLine,
  userEdgeCardId: Map<string, string>,
  dueCardIds: Set<string>,
  startMode: 'start' | 'near-due',
): number {
  if (startMode === 'start') return 0;

  for (let i = 0; i < line.nodes.length; i++) {
    const cid = userEdgeCardId.get(line.nodes[i]!.id);
    if (cid !== undefined && dueCardIds.has(cid)) {
      return Math.max(0, i - 6);
    }
  }
  return 0;
}

export function selectDueLines(
  courseId: string,
  chapters: ChapterData[],
  chapterColors: Record<number, CourseColor>,
  cardsById: Map<string, CardRecord>,
  dailyLimit: number,
  nowMs: number = Date.now(),
  startMode: 'start' | 'near-due' = 'start',
): DueLineItem[] {
  const dueCardIds = new Set<string>();
  for (const [id, card] of cardsById.entries()) {
    if (card.due <= nowMs) {
      dueCardIds.add(id);
    }
  }
  if (dueCardIds.size === 0 || dailyLimit <= 0) return [];

  interface CandidateLine {
    line: EnumeratedLine;
    effectiveColor: CourseColor;
    allDueIds: string[];
    userEdgeCardId: Map<string, string>;
  }

  let candidates: CandidateLine[] = [];

  for (const ch of chapters) {
    const color = chapterColors[ch.idx] ?? ch.detectedColor;
    const userEdgeCardId = buildUserEdgeCardIdMap(courseId, ch.root, color);
    const lines = enumerateChapterLines(ch);

    for (const line of lines) {
      const lineDueIds: string[] = [];

      for (const node of line.nodes) {
        const cid = userEdgeCardId.get(node.id);
        if (cid !== undefined && dueCardIds.has(cid)) {
          lineDueIds.push(cid);
        }
      }

      if (lineDueIds.length > 0) {
        candidates.push({
          line,
          effectiveColor: color,
          allDueIds: lineDueIds,
          userEdgeCardId,
        });
      }
    }
  }

  const selected: DueLineItem[] = [];
  const coveredDueIds = new Set<string>();
  const remainingDueIds = new Set<string>(dueCardIds);

  while (selected.length < dailyLimit && candidates.length > 0) {
    const bestBranchCache = new Map<string, string | null>();
    const computeBranchScore = (cand: CandidateLine): number => {
      let branchScore = 0;
      let parent: CourseNode = cand.line.rootNode;
      for (const node of cand.line.nodes) {
        if (parent.children.length > 1 && !isUserTurn(parent.turn, cand.effectiveColor)) {
          let chosenId = bestBranchCache.get(parent.id);
          if (chosenId === undefined) {
            const chosen = pickBestOpponentBranchFast(
              parent,
              cand.userEdgeCardId,
              remainingDueIds,
            );
            chosenId = chosen ? chosen.id : null;
            bestBranchCache.set(parent.id, chosenId);
          }
          if (chosenId === node.id) {
            branchScore++;
          }
        }
        parent = node;
      }
      return branchScore;
    };

    let bestIdx = -1;
    let bestUncovered: string[] = [];
    let bestMinDue = Infinity;
    let bestBranchScore = -1;
    const activeCandidates: CandidateLine[] = [];

    for (let idx = 0; idx < candidates.length; idx++) {
      const cand = candidates[idx]!;
      const uncovered = cand.allDueIds.filter((id) => !coveredDueIds.has(id));
      if (uncovered.length === 0) continue;

      const activeIdx = activeCandidates.length;
      activeCandidates.push(cand);

      let uncoveredMinDue = Infinity;
      for (const id of uncovered) {
        const card = cardsById.get(id);
        if (card && card.due < uncoveredMinDue) {
          uncoveredMinDue = card.due;
        }
      }

      if (bestIdx === -1) {
        bestIdx = activeIdx;
        bestUncovered = uncovered;
        bestMinDue = uncoveredMinDue;
        bestBranchScore = -1;
        continue;
      }

      if (uncoveredMinDue < bestMinDue) {
        bestIdx = activeIdx;
        bestUncovered = uncovered;
        bestMinDue = uncoveredMinDue;
        bestBranchScore = -1;
      } else if (uncoveredMinDue === bestMinDue && uncovered.length > bestUncovered.length) {
        bestIdx = activeIdx;
        bestUncovered = uncovered;
        bestMinDue = uncoveredMinDue;
        bestBranchScore = -1;
      } else if (uncoveredMinDue === bestMinDue && uncovered.length === bestUncovered.length) {
        if (bestBranchScore === -1) {
          bestBranchScore = computeBranchScore(activeCandidates[bestIdx]!);
        }
        const branchScore = computeBranchScore(cand);
        if (branchScore > bestBranchScore) {
          bestIdx = activeIdx;
          bestUncovered = uncovered;
          bestMinDue = uncoveredMinDue;
          bestBranchScore = branchScore;
        }
      }
    }

    if (bestIdx === -1) break;

    const chosen = activeCandidates.splice(bestIdx, 1)[0]!;
    candidates = activeCandidates;
    selected.push({
      line: chosen.line,
      effectiveColor: chosen.effectiveColor,
      dueCardIds: bestUncovered,
      mostOverdueAt: bestMinDue,
      startIndex: computeReviewStartIndexFast(
        chosen.line,
        chosen.userEdgeCardId,
        new Set(bestUncovered),
        startMode,
      ),
    });

    for (const id of bestUncovered) {
      coveredDueIds.add(id);
      remainingDueIds.delete(id);
    }
  }

  return selected;
}

/**
 * Truncates enumerated lines to at most `maxFullMoves` full moves (`maxFullMoves * 2` plies)
 * and deduplicates lines that collapse to the same truncated move sequence.
 */
export function truncateLinesToDepth(
  lines: EnumeratedLine[],
  maxFullMoves: number,
): EnumeratedLine[] {
  if (!Number.isFinite(maxFullMoves) || maxFullMoves <= 0) {
    return lines;
  }

  const maxPlies = Math.max(1, Math.floor(maxFullMoves * 2));
  const seen = new Set<string>();
  const result: EnumeratedLine[] = [];

  for (const line of lines) {
    const truncatedNodes = line.nodes.length > maxPlies ? line.nodes.slice(0, maxPlies) : line.nodes;
    const dedupeKey = `${line.chapterIdx}:${truncatedNodes.map((n) => n.id).join('>')}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    result.push(
      truncatedNodes === line.nodes
        ? line
        : {
            ...line,
            nodes: truncatedNodes,
          },
    );
  }

  return result;
}
