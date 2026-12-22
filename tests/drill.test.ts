import { describe, expect, it } from 'vitest';
import {
  buildDrillQueue,
  countDrillLinesByScope,
  lineHasUserMove,
  type BuildDrillQueueInput,
} from '@shared/drill';
import type { EnumeratedLine } from '@shared/training';
import type { ChapterMeta, CourseNode } from '@shared/types';

function makeNode(
  id: string,
  turn: 'w' | 'b',
  ply: number,
  san = 'e4',
  uci = 'e2e4',
  isNullMove = false,
): CourseNode {
  return {
    id,
    san,
    uci,
    fen: `8/8/8/8/8/8/8/8 ${turn} - - 0 1`,
    turn,
    ply,
    nags: [],
    preComments: [],
    comments: [],
    arrows: [],
    highlights: [],
    tquTags: [],
    isNullMove,
    children: [],
  };
}

function makeLine(
  chapterIdx: number,
  lineId: string,
  plies: number,
  nodePrefix = lineId,
): EnumeratedLine {
  const rootNode = makeNode(`${nodePrefix}-root`, 'w', 0, '', '');
  const nodes: CourseNode[] = [];
  for (let i = 1; i <= plies; i++) {
    nodes.push(makeNode(`${nodePrefix}-n${i}`, i % 2 === 1 ? 'b' : 'w', i));
  }
  return {
    lineId,
    chapterIdx,
    chapterTitle: `Chapter ${chapterIdx + 1}`,
    startFen: rootNode.fen,
    rootNode,
    nodes,
  };
}

function makeChapterMeta(
  idx: number,
  overrides: Partial<ChapterMeta> = {},
): ChapterMeta {
  return {
    id: `ch-${idx}`,
    idx,
    title: `Chapter ${idx + 1}`,
    startFen: '8/8/8/8/8/8/8/8 w - - 0 1',
    detectedColor: 'white',
    colorOverride: null,
    lineCount: 1,
    isExercise: false,
    headers: {},
    moveCount: 0,
    ...overrides,
  };
}

function baseInput(overrides: Partial<BuildDrillQueueInput> = {}): BuildDrillQueueInput {
  return {
    courseId: 'course-1',
    courseColor: 'white',
    chapters: [],
    chapterLinesMap: new Map(),
    learnedLineIds: new Set(),
    selectedChapterIdx: 'all',
    selectedLineId: 'auto',
    scopeFilter: 'all',
    order: 'chapter',
    maxDepth: 0,
    ...overrides,
  };
}

describe('lineHasUserMove', () => {
  it('returns true when at least one non-null move belongs to the user', () => {
    const whiteOnly = makeLine(0, 'l1', 1); // root(w) -> n1(b) : white plays n1
    expect(lineHasUserMove(whiteOnly, 'white')).toBe(true);
    expect(lineHasUserMove(whiteOnly, 'black')).toBe(false);
    expect(lineHasUserMove(whiteOnly, 'both')).toBe(true);
  });

  it('ignores null moves when checking for user moves', () => {
    const rootNode = makeNode('r', 'w', 0, '', '');
    const nullMove = makeNode('n1', 'b', 1, '--', '0000', true);
    const line: EnumeratedLine = {
      lineId: 'null-only',
      chapterIdx: 0,
      chapterTitle: 'Null',
      startFen: rootNode.fen,
      rootNode,
      nodes: [nullMove],
    };
    expect(lineHasUserMove(line, 'white')).toBe(false);
  });
});

describe('buildDrillQueue', () => {
  it('includes all lines across all chapters in chapter order without any cap', () => {
    const chapters = [makeChapterMeta(0), makeChapterMeta(1)];
    const lines0 = Array.from({ length: 8 }, (_, i) => makeLine(0, `c0-l${i}`, 4));
    const lines1 = Array.from({ length: 6 }, (_, i) => makeLine(1, `c1-l${i}`, 4));
    const chapterLinesMap = new Map<number, EnumeratedLine[]>([
      [0, lines0],
      [1, lines1],
    ]);

    const queue = buildDrillQueue(baseInput({ chapters, chapterLinesMap }));
    expect(queue).toHaveLength(14);
    expect(queue.map((q) => q.line.lineId)).toEqual([
      ...lines0.map((l) => l.lineId),
      ...lines1.map((l) => l.lineId),
    ]);
    expect(queue.every((q) => q.startIndex === 0)).toBe(true);
  });

  it('filters by selectedChapterIdx and keeps explicitly selected variation regardless of scopeFilter', () => {
    const chapters = [makeChapterMeta(0), makeChapterMeta(1)];
    const l0 = makeLine(0, 'c0-l0', 4);
    const l1 = makeLine(0, 'c0-l1', 4);
    const l2 = makeLine(1, 'c1-l0', 4);
    const chapterLinesMap = new Map<number, EnumeratedLine[]>([
      [0, [l0, l1]],
      [1, [l2]],
    ]);

    const byChapter = buildDrillQueue(
      baseInput({ chapters, chapterLinesMap, selectedChapterIdx: 0 }),
    );
    expect(byChapter.map((q) => q.line.lineId)).toEqual(['c0-l0', 'c0-l1']);

    // Explicitly selecting l1 when scopeFilter is 'learned' (and l1 is NOT learned) still includes l1
    const singleVariation = buildDrillQueue(
      baseInput({
        chapters,
        chapterLinesMap,
        learnedLineIds: new Set(['c0-l0']),
        selectedChapterIdx: 0,
        selectedLineId: 'c0-l1',
        scopeFilter: 'learned',
      }),
    );
    expect(singleVariation.map((q) => q.line.lineId)).toEqual(['c0-l1']);
  });

  it('filters by scopeFilter: all, learned, unlearned', () => {
    const chapters = [makeChapterMeta(0)];
    const lines = [makeLine(0, 'l1', 4), makeLine(0, 'l2', 4), makeLine(0, 'l3', 4)];
    const chapterLinesMap = new Map([[0, lines]]);
    const learnedLineIds = new Set(['l2']);

    expect(
      buildDrillQueue(baseInput({ chapters, chapterLinesMap, learnedLineIds, scopeFilter: 'all' }))
        .map((q) => q.line.lineId),
    ).toEqual(['l1', 'l2', 'l3']);
    expect(
      buildDrillQueue(
        baseInput({ chapters, chapterLinesMap, learnedLineIds, scopeFilter: 'learned' }),
      ).map((q) => q.line.lineId),
    ).toEqual(['l2']);
    expect(
      buildDrillQueue(
        baseInput({ chapters, chapterLinesMap, learnedLineIds, scopeFilter: 'unlearned' }),
      ).map((q) => q.line.lineId),
    ).toEqual(['l1', 'l3']);

    expect(countDrillLinesByScope('white', chapters, chapterLinesMap, learnedLineIds, 'all', 0)).toEqual({
      all: 3,
      learned: 1,
      unlearned: 2,
    });
  });

  it('orders by chapter, shortest, and shuffled (deterministic rng)', () => {
    const chapters = [makeChapterMeta(0)];
    const lLong = makeLine(0, 'long', 6);
    const lShort = makeLine(0, 'short', 2);
    const lMed = makeLine(0, 'med', 4);
    const chapterLinesMap = new Map([[0, [lLong, lShort, lMed]]]);

    const shortest = buildDrillQueue(
      baseInput({ chapters, chapterLinesMap, order: 'shortest' }),
    );
    expect(shortest.map((q) => q.line.lineId)).toEqual(['short', 'med', 'long']);

    // rng always returning 0: i=2 swaps med<->long, i=1 swaps short<->med => [short, med, long]
    const shuffled = buildDrillQueue(
      baseInput({ chapters, chapterLinesMap, order: 'shuffled', rng: () => 0 }),
    );
    expect(shuffled.map((q) => q.line.lineId)).toEqual(['short', 'med', 'long']);
    expect(chapterLinesMap.get(0)!.map((l) => l.lineId)).toEqual(['long', 'short', 'med']);
  });

  it('pins lines containing pinnedNodeId to the front while ordering the rest', () => {
    const chapters = [makeChapterMeta(0)];
    const l1 = makeLine(0, 'l1', 2);
    const l2 = makeLine(0, 'l2', 6);
    const l3 = makeLine(0, 'l3', 4);
    const chapterLinesMap = new Map([[0, [l1, l2, l3]]]);

    const queue = buildDrillQueue(
      baseInput({
        chapters,
        chapterLinesMap,
        order: 'shortest',
        pinnedNodeId: 'l2-n3',
      }),
    );
    expect(queue.map((q) => q.line.lineId)).toEqual(['l2', 'l1', 'l3']);
  });

  it('truncates lines to maxDepth and deduplicates collapsed lines', () => {
    const chapters = [makeChapterMeta(0)];
    const sharedRoot = makeNode('r', 'w', 0, '', '');
    const n1 = makeNode('n1', 'b', 1);
    const n2 = makeNode('n2', 'w', 2);
    const n3a = makeNode('n3a', 'b', 3);
    const n3b = makeNode('n3b', 'b', 3);

    const lineA: EnumeratedLine = {
      lineId: 'a',
      chapterIdx: 0,
      chapterTitle: 'Ch 1',
      startFen: sharedRoot.fen,
      rootNode: sharedRoot,
      nodes: [n1, n2, n3a],
    };
    const lineB: EnumeratedLine = {
      lineId: 'b',
      chapterIdx: 0,
      chapterTitle: 'Ch 1',
      startFen: sharedRoot.fen,
      rootNode: sharedRoot,
      nodes: [n1, n2, n3b],
    };

    const queue = buildDrillQueue(
      baseInput({
        chapters,
        chapterLinesMap: new Map([[0, [lineA, lineB]]]),
        maxDepth: 1, // 2 plies -> both collapse to [n1, n2]
      }),
    );
    expect(queue).toHaveLength(1);
    expect(queue[0]!.line.nodes).toHaveLength(2);
  });

  it('skips lines with zero user moves for the effective color', () => {
    const chapters = [makeChapterMeta(0, { detectedColor: 'black' })];
    const onePlyWhiteMove = makeLine(0, 'white-only', 1);
    const twoPlyLine = makeLine(0, 'has-black', 2);
    const queue = buildDrillQueue(
      baseInput({
        courseColor: 'black',
        chapters,
        chapterLinesMap: new Map([[0, [onePlyWhiteMove, twoPlyLine]]]),
      }),
    );
    expect(queue.map((q) => q.line.lineId)).toEqual(['has-black']);
  });
});
