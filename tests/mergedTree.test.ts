import { describe, it, expect } from 'vitest';
import {
  buildMergedCourseTree,
  exportMergedCourseToPgn,
  getNextMovesForNode,
  getPathToNode,
} from '../src/shared/mergedTree';
import { parsePgnCourse } from '../src/shared/pgn';

describe('buildMergedCourseTree & transpositions', () => {
  it('merges overlapping prefixes across chapters and combines move-5/move-6 variations', () => {
    const pgn = `
[Event "Ch 1: Mainline"]
1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 *

[Event "Ch 2: Open Variation"]
1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Nxe4 6. d4 b5 *

[Event "Ch 3: Delayed Castling"]
1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. d3 b5 6. Bb3 *
`;
    const parsed = parsePgnCourse(pgn, { courseId: 'c1' });
    const merged = buildMergedCourseTree('c1', parsed.chapters);

    expect(merged.includedChapterCount).toBe(3);
    expect(merged.skippedExerciseCount).toBe(0);
    expect(merged.skippedCustomFenCount).toBe(0);
    expect(merged.totalLines).toBe(3);

    // Navigate 1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 Nf6
    let curr = merged.root;
    for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6']) {
      const next = curr.children.find((c) => c.san === san);
      expect(next).toBeDefined();
      curr = next!;
    }

    // At move 5 for White: should have O-O (2 lines) and d3 (1 line)
    const whiteMove5 = getNextMovesForNode(merged, curr.id);
    expect(whiteMove5.map((m) => m.san)).toEqual(['O-O', 'd3']);
    expect(whiteMove5[0]!.lineCount).toBe(2);
    expect(whiteMove5[0]!.chapters.map((c) => c.chapterIdx)).toEqual([0, 1]);

    // After 5. O-O: Black has Be7 and Nxe4
    const afterOO = curr.children.find((c) => c.san === 'O-O')!;
    const blackMove5 = getNextMovesForNode(merged, afterOO.id);
    expect(blackMove5.map((m) => m.san)).toEqual(['Be7', 'Nxe4']);
  });

  it('excludes exercise chapters and custom FEN chapters from the merged tree', () => {
    const pgn = `
[Event "Standard Line"]
1. e4 c5 2. Nf3 d6 *

[Event "Tactical Exercise"]
[SetUp "1"]
[FEN "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3"]
3. Bb5 *

[Event "Quiz Position"]
1. d4 d5 { [%tqu] } *
`;
    const parsed = parsePgnCourse(pgn, { courseId: 'c2' });
    const merged = buildMergedCourseTree('c2', parsed.chapters);

    expect(merged.includedChapterCount).toBe(1);
    expect(merged.skippedExerciseCount).toBe(2);
    expect(merged.totalLines).toBe(1);
    expect(merged.root.children.map((c) => c.san)).toEqual(['e4']);
  });

  it('merges comments with nodeEdits precedence and attributes differing chapter comments', () => {
    const pgn = `
[Event "Line A"]
1. d4 d5 { Solid reply } 2. c4 *

[Event "Line B"]
1. d4 d5 { Classical center } 2. Nf3 *
`;
    const parsed = parsePgnCourse(pgn, { courseId: 'c3' });
    const ch0D5 = parsed.chapters[0]!.root.children[0]!.children[0]!;
    const ch1D5 = parsed.chapters[1]!.root.children[0]!.children[0]!;

    const merged = buildMergedCourseTree('c3', parsed.chapters, {
      [ch0D5.id]: 'My personal note',
    });

    const d5Merged = merged.root.children[0]!.children[0]!;
    expect(d5Merged.comments).toEqual([
      '[Line A] My personal note',
      '[Line B] Classical center',
    ]);
    expect(merged.metaByNodeId.get(d5Merged.id)?.sources.map((s) => s.originalNodeId)).toEqual([
      ch0D5.id,
      ch1D5.id,
    ]);
  });

  it('discovers transpositions across different move orders in getNextMovesForNode', () => {
    const pgn = `
[Event "Queen's Gambit Order"]
1. d4 Nf6 2. c4 e6 3. Nc3 Bb4 *

[Event "English Order"]
1. c4 e6 2. d4 Nf6 3. g3 d5 *
`;
    const parsed = parsePgnCourse(pgn, { courseId: 'c4' });
    const merged = buildMergedCourseTree('c4', parsed.chapters);

    // Follow 1. d4 Nf6 2. c4 e6 in merged tree
    let node = merged.root;
    for (const san of ['d4', 'Nf6', 'c4', 'e6']) {
      node = node.children.find((c) => c.san === san)!;
    }

    const next = getNextMovesForNode(merged, node.id);
    expect(next.map((m) => m.san)).toEqual(['Nc3', 'g3']);
    expect(next[0]!.isDirectChild).toBe(true);
    expect(next[0]!.isTransposition).toBe(false);
    expect(next[1]!.isDirectChild).toBe(false);
    expect(next[1]!.isTransposition).toBe(true);
  });

  it('exports a valid re-parseable merged PGN containing all variations', () => {
    const pgn = `
[Event "Line 1"]
1. e4 e5 2. Nf3 Nc6 *

[Event "Line 2"]
1. e4 c5 2. Nf3 d6 *
`;
    const parsed = parsePgnCourse(pgn, { courseId: 'c5' });
    const merged = buildMergedCourseTree('c5', parsed.chapters);
    const exported = exportMergedCourseToPgn('My Repertoire', merged);

    const reparsed = parsePgnCourse(exported, { courseId: 'c5-re' });
    expect(reparsed.chapters.length).toBe(1);
    expect(reparsed.chapters[0]!.lineCount).toBe(2);
    expect(getPathToNode(merged, merged.root.children[0]!.id).length).toBe(2);
  });

  it('includes legacy standard-FEN opening chapters with stale isExercise=true and strips [%mdl] tags in merged comments', () => {
    const pgn = `
[Event "Jobava Opening Line"]
[Black "1.d4 Nf6 #2"]
1. d4 { [%mdl 32768] Develop! } Nf6 2. Nc3 *
`;
    const parsed = parsePgnCourse(pgn, { courseId: 'c6' });
    const staleChapter = { ...parsed.chapters[0]!, isExercise: true };
    const merged = buildMergedCourseTree('c6', [staleChapter]);
    expect(merged.includedChapterCount).toBe(1);
    expect(merged.skippedExerciseCount).toBe(0);
    const d4 = merged.root.children[0]!;
    expect(d4.comments).toEqual(['Develop!']);
  });
});
