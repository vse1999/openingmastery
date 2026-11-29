import { INITIAL_FEN } from 'chessops/fen';
import { makeCardId, normalizeFenKey } from './hash';
import { buildPositionRepertoireMap } from './training';
import type { ChapterData, CourseColor, CourseNode } from './types';

export interface ExercisePuzzle {
  id: string;
  courseId: string;
  chapterIdx: number;
  chapterTitle: string;
  startFen: string;
  userColor: 'white' | 'black';
  solutionPath: CourseNode[]; // sequence of nodes starting from root's mainline
}

export interface FindTheMovePuzzle {
  id: string;
  courseId: string;
  chapterIdx: number;
  chapterTitle: string;
  nodeId: string;
  positionFen: string;
  expectedUci: string;
  expectedSan: string;
  lastMoveUci: string | null;
  lastMoveSan: string | null;
  alternativeUcis: string[];
  userColor: 'white' | 'black';
  comment: string;
  nags: number[];
  lapses: number;
  weight: number;
  cardId: string;
}

export function extractExercisePuzzle(
  courseId: string,
  chapter: ChapterData,
  effectiveColor: CourseColor,
): ExercisePuzzle | null {
  if (!chapter.isExercise || chapter.root.children.length === 0) return null;

  const solutionPath: CourseNode[] = [];
  let curr: CourseNode | undefined = chapter.root.children[0];
  while (curr && !curr.isNullMove) {
    solutionPath.push(curr);
    curr = curr.children[0];
  }
  if (solutionPath.length === 0) return null;

  const startTurn: 'white' | 'black' = chapter.root.turn === 'w' ? 'white' : 'black';
  const isCustomFen =
    chapter.startFen.split(' ').slice(0, 4).join(' ') !==
    INITIAL_FEN.split(' ').slice(0, 4).join(' ');
  const userColor: 'white' | 'black' = isCustomFen
    ? startTurn
    : effectiveColor === 'both'
      ? startTurn
      : effectiveColor;

  return {
    id: `${courseId}:ex:${chapter.idx}`,
    courseId,
    chapterIdx: chapter.idx,
    chapterTitle: chapter.title,
    startFen: chapter.startFen,
    userColor,
    solutionPath,
  };
}

export function computeFindMoveWeight(nags: number[], lapses: number): number {
  let weight = 1.0;
  if (nags.includes(1)) weight += 1.5; // !
  if (nags.includes(3)) weight += 2.5; // !!
  if (nags.includes(5)) weight += 1.0; // !?
  if (lapses > 0) weight += lapses * 1.5;
  return weight;
}

export function buildFindTheMovePool(
  courseId: string,
  chapters: ChapterData[],
  chapterColors: Record<number, CourseColor>,
  lapsesByCardId: Record<string, number>,
): FindTheMovePuzzle[] {
  const seenCardIds = new Set<string>();
  const pool: FindTheMovePuzzle[] = [];
  const repertoireMap = buildPositionRepertoireMap(chapters);

  for (const ch of chapters) {
    const color = chapterColors[ch.idx] ?? ch.detectedColor;

    const walk = (parent: CourseNode) => {
      for (const child of parent.children) {
        if (!child.isNullMove) {
          const moveTurn: 'white' | 'black' = parent.turn === 'w' ? 'white' : 'black';
          const isUserMove = color === 'both' || color === moveTurn;

          if (isUserMove) {
            const fenKey = normalizeFenKey(parent.fen);
            const cardId = makeCardId(courseId, fenKey, child.uci);
            if (!seenCardIds.has(cardId)) {
              seenCardIds.add(cardId);
              const lapses = lapsesByCardId[cardId] ?? 0;
              const alternativeUcis = Array.from(repertoireMap.get(fenKey) ?? []).filter(
                (u) => u !== child.uci,
              );
              pool.push({
                id: `${courseId}:ftm:${child.id}`,
                courseId,
                chapterIdx: ch.idx,
                chapterTitle: ch.title,
                nodeId: child.id,
                positionFen: parent.fen,
                expectedUci: child.uci,
                expectedSan: child.san,
                lastMoveUci: parent.uci.length >= 4 && !parent.isNullMove ? parent.uci : null,
                lastMoveSan: parent.san && !parent.isNullMove ? parent.san : null,
                alternativeUcis,
                userColor: moveTurn,
                comment: child.comments.join(' '),
                nags: child.nags,
                lapses,
                weight: computeFindMoveWeight(child.nags, lapses),
                cardId,
              });
            }
          }
        }
        walk(child);
      }
    };

    walk(ch.root);
  }

  return pool;
}

export function sampleWeightedPuzzle<T extends { id: string; weight: number }>(
  pool: T[],
  rng: () => number = Math.random,
  excludeIds?: Set<string>,
): T | null {
  const candidates =
    excludeIds && excludeIds.size < pool.length
      ? pool.filter((p) => !excludeIds.has(p.id))
      : pool;

  if (candidates.length === 0) return null;

  let totalWeight = 0;
  for (const c of candidates) {
    totalWeight += Math.max(0.01, c.weight);
  }

  let threshold = rng() * totalWeight;
  for (const c of candidates) {
    threshold -= Math.max(0.01, c.weight);
    if (threshold <= 0) return c;
  }

  return candidates[candidates.length - 1] ?? null;
}
