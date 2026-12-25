import { describe, expect, it } from 'vitest';
import {
  cleanRedundantVsTitle,
  computeChapterAvgDepth,
  computeVariationLabels,
  extractSectionPrefix,
  formatMoveAtPly,
  getChapterDisplayTitle,
  groupChaptersIntoSections,
} from '@shared/sections';
import type { EnumeratedLine } from '@shared/training';
import type { ChapterMeta, CourseNode } from '@shared/types';

function makeMeta(
  idx: number,
  title: string,
  opts: Partial<ChapterMeta> = {},
): ChapterMeta {
  return {
    idx,
    id: `ch-${idx}`,
    title,
    headers: {},
    detectedColor: 'black',
    colorOverride: null,
    lineCount: 10,
    isExercise: false,
    startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    moveCount: 50,
    ...opts,
  };
}

function makeNode(id: string, san: string, uci: string, ply: number, comments: string[] = []): CourseNode {
  return {
    id,
    san,
    uci,
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    ply,
    turn: ply % 2 === 1 ? 'b' : 'w',
    nags: [],
    preComments: [],
    comments,
    arrows: [],
    highlights: [],
    tquTags: [],
    isNullMove: false,
    children: [],
  };
}

describe('extractSectionPrefix', () => {
  it('extracts section prefixes from numbered Chessable-style titles', () => {
    expect(extractSectionPrefix('6) Classical Variation: 4. Qc2 O-O 5.a3')).toBe(
      'Classical Variation',
    );
    expect(extractSectionPrefix('10) The Rubinstein System: 4.e3 O-O 5.Nf3')).toBe(
      'The Rubinstein System',
    );
    expect(extractSectionPrefix('Part 1 - Basics: Central Control')).toBe('Basics');
  });

  it('returns null for standalone or move-only titles', () => {
    expect(extractSectionPrefix('Introduction')).toBeNull();
    expect(extractSectionPrefix('Quickstarter')).toBeNull();
    expect(extractSectionPrefix('1.e4 e5: Mainline')).toBeNull();
  });
});

describe('groupChaptersIntoSections', () => {
  it('groups Chessable-style mixed standalone and multi-chapter sections with weighted avgDepth', () => {
    const chapters: ChapterMeta[] = [
      makeMeta(0, 'Introduction', { lineCount: 5, avgDepth: 6.0 }),
      makeMeta(1, 'Quickstarter', { lineCount: 31, avgDepth: 13.6 }),
      makeMeta(2, '1) Nimzo-Indian 4th move Alternatives', { lineCount: 24, avgDepth: 10.6 }),
      makeMeta(3, '2) Nimzo-Indian Bd2 System', { lineCount: 46, avgDepth: 14.6 }),
      makeMeta(4, '6) Classical Variation: 4. Qc2 O-O 5.a3', { lineCount: 75, avgDepth: 17.3 }),
      makeMeta(5, '7) Classical Variation: 4. Qc2 O-O 5.Nf3', { lineCount: 18, avgDepth: 14.7 }),
      makeMeta(6, '8) Classical Variation: 4. Qc2 O-O 5.e4', { lineCount: 31, avgDepth: 19.4 }),
      makeMeta(7, '10) The Rubinstein System: 4.e3 O-O 5.Nf3', { lineCount: 9, avgDepth: 14.3 }),
      makeMeta(8, '11) The Rubinstein System: 4.e3 O-O 5.a3', { lineCount: 14, avgDepth: 15.9 }),
    ];

    const groups = groupChaptersIntoSections(chapters);
    expect(groups).toHaveLength(6);

    expect(groups[0]!.title).toBe('Introduction');
    expect(groups[0]!.isCollapsible).toBe(false);
    expect(groups[1]!.title).toBe('Quickstarter');
    expect(groups[1]!.isCollapsible).toBe(false);
    expect(groups[2]!.title).toBe('1) Nimzo-Indian 4th move Alternatives');
    expect(groups[2]!.isCollapsible).toBe(false);
    expect(groups[3]!.title).toBe('2) Nimzo-Indian Bd2 System');
    expect(groups[3]!.isCollapsible).toBe(false);

    const classical = groups[4]!;
    expect(classical.title).toBe('Classical Variation');
    expect(classical.isCollapsible).toBe(true);
    expect(classical.chapters.map((c) => c.idx)).toEqual([4, 5, 6]);
    expect(classical.totalLines).toBe(75 + 18 + 31);
    const expectedClassicalDepth =
      Math.round(((75 * 17.3 + 18 * 14.7 + 31 * 19.4) / 124) * 10) / 10;
    expect(classical.avgDepth).toBe(expectedClassicalDepth);

    const rubinstein = groups[5]!;
    expect(rubinstein.title).toBe('The Rubinstein System');
    expect(rubinstein.isCollapsible).toBe(true);
    expect(rubinstein.chapters.map((c) => c.idx)).toEqual([7, 8]);
    expect(rubinstein.totalLines).toBe(23);
  });

  it('groups by explicit Section header first, and by shared Event header when distinct Events exist', () => {
    const bySection = groupChaptersIntoSections([
      makeMeta(0, 'Line A', { headers: { Section: 'Mainlines' } }),
      makeMeta(1, 'Line B', { headers: { Section: 'Mainlines' } }),
      makeMeta(2, 'Line C', { headers: { Section: 'Sidelines' } }),
    ]);
    expect(bySection).toHaveLength(2);
    expect(bySection[0]!.isCollapsible).toBe(true);
    expect(bySection[0]!.chapters).toHaveLength(2);
    expect(bySection[1]!.isCollapsible).toBe(true);

    const byEvent = groupChaptersIntoSections([
      makeMeta(0, 'Var 1', { headers: { Event: 'Open Sicilian', ChapterName: 'Var 1' } }),
      makeMeta(1, 'Var 2', { headers: { Event: 'Open Sicilian', ChapterName: 'Var 2' } }),
      makeMeta(2, 'Var 3', { headers: { Event: 'Anti-Sicilian', ChapterName: 'Var 3' } }),
    ]);
    expect(byEvent).toHaveLength(2);
    expect(byEvent[0]!.title).toBe('Open Sicilian');
    expect(byEvent[0]!.isCollapsible).toBe(true);
    expect(byEvent[0]!.chapters).toHaveLength(2);
  });

  it('groups Chessable White-vs-Black chapters and strips redundant prefixes in getChapterDisplayTitle', () => {
    const chessable = [
      makeMeta(0, 'Introduction vs World Championship Match preparation', {
        headers: {
          White: 'Introduction',
          Black: 'World Championship Match preparation',
        },
      }),
      makeMeta(1, 'Introduction vs How to study this course?', {
        headers: {
          White: 'Introduction',
          Black: 'How to study this course?',
        },
      }),
      makeMeta(2, 'Quickstarter vs Spielmann Variation: 4.Qb3', {
        headers: {
          White: 'Quickstarter',
          Black: 'Spielmann Variation: 4.Qb3',
        },
      }),
      makeMeta(3, 'Quickstarter vs Leningrad Variation: 4.Bg5', {
        headers: {
          White: 'Quickstarter',
          Black: 'Leningrad Variation: 4.Bg5',
        },
      }),
    ];

    const groups = groupChaptersIntoSections(chessable);
    expect(groups).toHaveLength(2);
    expect(groups[0]!.title).toBe('Introduction');
    expect(groups[0]!.isCollapsible).toBe(true);
    expect(groups[0]!.chapters).toHaveLength(2);
    expect(groups[1]!.title).toBe('Quickstarter');
    expect(groups[1]!.isCollapsible).toBe(true);
    expect(groups[1]!.chapters).toHaveLength(2);

    expect(getChapterDisplayTitle(chessable[2]!, 'Quickstarter')).toBe(
      'Spielmann Variation: 4.Qb3',
    );
    expect(
      getChapterDisplayTitle(
        makeMeta(4, 'Classical Variation: 4. Qc2 O-O 5.a3'),
        'Classical Variation',
      ),
    ).toBe('4. Qc2 O-O 5.a3');
  });

  it('keeps flat courses without shared sections ungrouped', () => {
    const flat = groupChaptersIntoSections([
      makeMeta(0, 'Chapter 1'),
      makeMeta(1, 'Chapter 2'),
      makeMeta(2, 'Chapter 3'),
    ]);
    expect(flat).toHaveLength(3);
    expect(flat.every((g) => !g.isCollapsible)).toBe(true);
  });
});

describe('computeVariationLabels & formatMoveAtPly', () => {
  it('formats moves accurately for White and Black including custom FEN offsets', () => {
    expect(formatMoveAtPly('Qc2', 7)).toBe('4. Qc2');
    expect(formatMoveAtPly('O-O', 8)).toBe('4... O-O');
    expect(
      formatMoveAtPly('d6', 1, 'r1bq1rk1/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQ1RK1 b - - 0 15'),
    ).toBe('15... d6');
  });

  it('labels branching lines from their diverging move instead of identical opening prefixes', () => {
    const rootFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const root = makeNode('r', '', '', 0);
    const shared = [
      makeNode('n1', 'd4', 'd2d4', 1),
      makeNode('n2', 'Nf6', 'g8f6', 2),
      makeNode('n3', 'c4', 'c2c4', 3),
      makeNode('n4', 'e6', 'e7e6', 4),
      makeNode('n5', 'Nc3', 'b1c3', 5),
      makeNode('n6', 'Bb4', 'f8b4', 6),
      makeNode('n7', 'Qc2', 'd1c2', 7),
      makeNode('n8', 'O-O', 'e8g8', 8),
    ];

    const lineA: EnumeratedLine = {
      lineId: 'line-a',
      chapterIdx: 0,
      chapterTitle: 'Classical 4.Qc2',
      startFen: rootFen,
      rootNode: root,
      nodes: [
        ...shared,
        makeNode('a9', 'a3', 'a2a3', 9, ['Forces the bishop decision immediately']),
        makeNode('a10', 'Bxc3+', 'b4c3', 10),
      ],
    };

    const lineB: EnumeratedLine = {
      lineId: 'line-b',
      chapterIdx: 0,
      chapterTitle: 'Classical 4.Qc2',
      startFen: rootFen,
      rootNode: root,
      nodes: [
        ...shared,
        makeNode('b9', 'Nf3', 'g1f3', 9),
        makeNode('b10', 'd5', 'd7d5', 10),
      ],
    };

    const labels = computeVariationLabels([lineA, lineB]);
    expect(labels).toHaveLength(2);
    expect(labels[0]!.branchLabel).toBe('5.a3 Bxc3+');
    expect(labels[0]!.commentHint).toBe('Forces the bishop decision immediately');
    expect(labels[0]!.plyCount).toBe(10);
    expect(labels[1]!.branchLabel).toBe('5.Nf3 d5');
    expect(labels[1]!.commentHint).toBeNull();
    expect(computeChapterAvgDepth([lineA, lineB])).toBe(10);
  });

  it('deduplicates redundant X vs X chapter titles while preserving distinct player names', () => {
    expect(cleanRedundantVsTitle('2. Crime and Punishment vs 2: Crime and Punishment')).toBe(
      '2. Crime and Punishment',
    );
    expect(cleanRedundantVsTitle('Carlsen, Ma vs. Dolmatov, S.')).toBe(
      'Carlsen, Ma vs. Dolmatov, S.',
    );
    expect(cleanRedundantVsTitle('Quickstarter vs Spielmann Variation: 4.Qb3')).toBe(
      'Quickstarter vs Spielmann Variation: 4.Qb3',
    );
  });
});
