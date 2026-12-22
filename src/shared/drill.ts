import { resolveChapterColor } from './colorDetect';
import { isUserTurn, truncateLinesToDepth, type EnumeratedLine } from './training';
import type { ChapterMeta, CourseColor } from './types';

export type DrillScopeFilter = 'all' | 'learned' | 'unlearned';
export type DrillOrder = 'chapter' | 'shuffled' | 'shortest';

export interface DrillQueueItem {
  courseId: string;
  line: EnumeratedLine;
  effectiveColor: CourseColor;
  startIndex: 0;
}

export interface BuildDrillQueueInput {
  courseId: string;
  courseColor: CourseColor;
  chapters: readonly ChapterMeta[];
  chapterLinesMap: ReadonlyMap<number, EnumeratedLine[]>;
  learnedLineIds: ReadonlySet<string>;
  selectedChapterIdx: number | 'all';
  selectedLineId: string | 'auto';
  scopeFilter: DrillScopeFilter;
  order: DrillOrder;
  maxDepth: number;
  pinnedNodeId?: string | null;
  rng?: () => number;
}

export interface DrillScopeCounts {
  all: number;
  learned: number;
  unlearned: number;
}

/**
 * Returns true if the line contains at least one non-null move played by `effectiveColor`.
 */
export function lineHasUserMove(line: EnumeratedLine, effectiveColor: CourseColor): boolean {
  for (let i = 0; i < line.nodes.length; i++) {
    const node = line.nodes[i]!;
    if (node.isNullMove) continue;
    const parent = i === 0 ? line.rootNode : line.nodes[i - 1]!;
    if (isUserTurn(parent.turn, effectiveColor)) {
      return true;
    }
  }
  return false;
}

/**
 * Counts drillable lines (containing at least one user move) by learned scope
 * within the selected chapter (or across all chapters).
 */
export function countDrillLinesByScope(
  courseColor: CourseColor,
  chapters: readonly ChapterMeta[],
  chapterLinesMap: ReadonlyMap<number, EnumeratedLine[]>,
  learnedLineIds: ReadonlySet<string>,
  selectedChapterIdx: number | 'all',
  maxDepth: number,
): DrillScopeCounts {
  let all = 0;
  let learned = 0;
  let unlearned = 0;

  for (const meta of chapters) {
    if (selectedChapterIdx !== 'all' && meta.idx !== selectedChapterIdx) continue;
    const effectiveColor = resolveChapterColor(courseColor, meta.colorOverride, meta.detectedColor);
    const rawLines = chapterLinesMap.get(meta.idx) ?? [];
    const cappedLines = truncateLinesToDepth(rawLines, maxDepth);
    for (const line of cappedLines) {
      if (!lineHasUserMove(line, effectiveColor)) continue;
      all++;
      if (learnedLineIds.has(line.lineId)) learned++;
      else unlearned++;
    }
  }

  return { all, learned, unlearned };
}

/**
 * Builds an uncapped drill queue from the course's enumerated lines.
 * - Includes suspended lines in 'all' so nothing is hidden from Drill.
 * - Does not filter out an explicitly chosen variation (`selectedLineId !== 'auto'`) by `scopeFilter`.
 * - Pins lines containing `pinnedNodeId` to the front in chapter order.
 */
export function buildDrillQueue(input: BuildDrillQueueInput): DrillQueueItem[] {
  const {
    courseId,
    courseColor,
    chapters,
    chapterLinesMap,
    learnedLineIds,
    selectedChapterIdx,
    selectedLineId,
    scopeFilter,
    order,
    maxDepth,
    pinnedNodeId,
    rng = Math.random,
  } = input;

  const candidates: DrillQueueItem[] = [];

  for (const meta of chapters) {
    if (selectedChapterIdx !== 'all' && meta.idx !== selectedChapterIdx) continue;

    const effectiveColor = resolveChapterColor(courseColor, meta.colorOverride, meta.detectedColor);
    const rawLines = chapterLinesMap.get(meta.idx) ?? [];

    if (selectedChapterIdx !== 'all' && selectedLineId !== 'auto') {
      const picked = rawLines.find((l) => l.lineId === selectedLineId);
      if (picked) {
        const [capped] = truncateLinesToDepth([picked], maxDepth);
        if (capped && lineHasUserMove(capped, effectiveColor)) {
          candidates.push({
            courseId,
            line: capped,
            effectiveColor,
            startIndex: 0,
          });
        }
      }
      continue;
    }

    const filtered = rawLines.filter((line) => {
      if (scopeFilter === 'learned') return learnedLineIds.has(line.lineId);
      if (scopeFilter === 'unlearned') return !learnedLineIds.has(line.lineId);
      return true;
    });

    const cappedLines = truncateLinesToDepth(filtered, maxDepth);
    for (const line of cappedLines) {
      if (!lineHasUserMove(line, effectiveColor)) continue;
      candidates.push({
        courseId,
        line,
        effectiveColor,
        startIndex: 0,
      });
    }
  }

  if (candidates.length <= 1) {
    return candidates;
  }

  const hasPinned = typeof pinnedNodeId === 'string' && pinnedNodeId.length > 0;
  const pinned: DrillQueueItem[] = [];
  const rest: DrillQueueItem[] = [];

  if (hasPinned) {
    for (const item of candidates) {
      if (item.line.nodes.some((n) => n.id === pinnedNodeId)) {
        pinned.push(item);
      } else {
        rest.push(item);
      }
    }
  } else {
    rest.push(...candidates);
  }

  if (order === 'shortest') {
    rest.sort((a, b) => a.line.nodes.length - b.line.nodes.length);
  } else if (order === 'shuffled') {
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = rest[i]!;
      rest[i] = rest[j]!;
      rest[j] = tmp;
    }
  }

  return hasPinned ? [...pinned, ...rest] : rest;
}
