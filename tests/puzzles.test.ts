import { describe, it, expect } from 'vitest';
import { makeCardId, normalizeFenKey } from '../src/shared/hash';
import { parsePgnCourse } from '../src/shared/pgn';
import {
  buildFindTheMovePool,
  computeFindMoveWeight,
  extractExercisePuzzle,
  sampleWeightedPuzzle,
} from '../src/shared/puzzles';
import { applyNodeEditsToChapters } from '../src/shared/training';

describe('Puzzles: exercise detection and weighted Find-the-Move', () => {
  it('detects exercises via SetUp/FEN, keywords, and [%tqu] tags', () => {
    const pgn = `
[Event "Normal Opening"]
1. e4 e5 2. Nf3 *

[Event "Custom FEN"]
[SetUp "1"]
[FEN "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1"]
1. Re8# 1-0

[Event "Quiz: Find the tactical shot"]
1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. Bxf7+ *

[Event "Annotated TQU"]
1. d4 d5 2. c4 { [%tqu "Best move?"] } dxc4 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c1' });
    expect(res.chapters[0]!.isExercise).toBe(false);
    expect(res.chapters[1]!.isExercise).toBe(true);
    expect(res.chapters[2]!.isExercise).toBe(true);
    expect(res.chapters[3]!.isExercise).toBe(true);

    const ex = extractExercisePuzzle('c1', res.chapters[1]!, 'white');
    expect(ex).not.toBeNull();
    expect(ex!.solutionPath.map((n) => n.san)).toEqual(['Re8#']);
  });

  it('weights !, !!, and high-lapse moves higher in Find the Move', () => {
    const pgn = `
[Event "Weights"]
1. e4 e5 2. Nf3!! Nc6 3. Bc4! Bc5 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c1' });
    const ch = res.chapters[0]!;
    const e4Node = ch.root.children[0]!;

    const e4CardId = makeCardId('c1', normalizeFenKey(ch.startFen), e4Node.uci);
    const pool = buildFindTheMovePool('c1', [ch], { 0: 'white' }, { [e4CardId]: 3 });

    const e4Item = pool.find((p) => p.expectedSan === 'e4')!;
    const nf3Item = pool.find((p) => p.expectedSan === 'Nf3')!;
    const bc4Item = pool.find((p) => p.expectedSan === 'Bc4')!;

    expect(e4Item.weight).toBe(computeFindMoveWeight([], 3)); // 1 + 4.5 = 5.5
    expect(nf3Item.weight).toBe(computeFindMoveWeight([3], 0)); // 1 + 2.5 = 3.5
    expect(bc4Item.weight).toBe(computeFindMoveWeight([1], 0)); // 1 + 1.5 = 2.5

    const picked = sampleWeightedPuzzle(pool, () => 0.1);
    expect(picked).not.toBeNull();
  });

  it('populates lastMoveUci, lastMoveSan, alternativeUcis, and respects overlaid node_edits', () => {
    const pgn = `
[Event "Alternatives & Edits"]
1. e4 e5 2. Nf3 (2. Bc4 Nc6) Nc6 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c1' });
    const e5Node = res.chapters[0]!.root.children[0]!.children[0]!;
    const nf3Node = e5Node.children[0]!;

    const chaptersWithEdits = applyNodeEditsToChapters(res.chapters, {
      [nf3Node.id]: 'Develop knight with tempo',
    });

    const pool = buildFindTheMovePool('c1', chaptersWithEdits, { 0: 'white' }, {});
    const nf3Puzzle = pool.find((p) => p.expectedSan === 'Nf3')!;
    const bc4Puzzle = pool.find((p) => p.expectedSan === 'Bc4')!;

    expect(nf3Puzzle.lastMoveUci).toBe('e7e5');
    expect(nf3Puzzle.lastMoveSan).toBe('e5');
    expect(nf3Puzzle.alternativeUcis).toEqual(['f1c4']);
    expect(nf3Puzzle.comment).toBe('Develop knight with tempo');

    expect(bc4Puzzle.alternativeUcis).toEqual(['g1f3']);
  });

  it('stops extractExercisePuzzle before null moves and sets userColor to startTurn on custom-FEN puzzles', () => {
    const pgn = `
[Event "Exercise with Null Move"]
[SetUp "1"]
[FEN "6k1/5ppp/8/8/8/8/5PPP/4R1K1 b - - 0 1"]
1... Kf8 -- 2. Re8# *

[Event "Exercise Starting With Null Move"]
[SetUp "1"]
[FEN "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1"]
1. -- Kf8 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c1' });
    const ch0 = res.chapters[0]!;
    const ch1 = res.chapters[1]!;

    // Even if effectiveColor is 'white', custom-FEN puzzle with Black to move uses startTurn ('black')
    const puzzle = extractExercisePuzzle('c1', ch0, 'white');
    expect(puzzle).not.toBeNull();
    expect(puzzle!.userColor).toBe('black');
    expect(puzzle!.solutionPath.map((n) => n.san)).toEqual(['Kf8']);

    // If first node is a null move, solutionPath is empty -> returns null
    const emptyPuzzle = extractExercisePuzzle('c1', ch1, 'white');
    expect(emptyPuzzle).toBeNull();
  });
});
