import { describe, it, expect } from 'vitest';
import { makeCardId, normalizeFenKey } from '../src/shared/hash';
import { parsePgnCourse } from '../src/shared/pgn';
import {
  buildFindTheMovePool,
  buildMistakePuzzleChapter,
  computeFindMoveWeight,
  extractExercisePuzzle,
  pickNextWeightedExerciseIdx,
  sampleWeightedPuzzle,
} from '../src/shared/puzzles';
import { applyNodeEditsToChapters } from '../src/shared/training';
import { SYSTEM_MISTAKES_COURSE_ID, type MistakeEventRecord } from '../src/shared/types';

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

  it('buildMistakePuzzleChapter enforces F2 uniqueness gap >= 15, truncates to 6 plies, attaches alternatives, and sets stable cardId', () => {
    const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 2 3';
    const fenKey = normalizeFenKey(fen);
    const baseMistake: MistakeEventRecord = {
      id: 'm-1',
      gameId: 'g-1',
      ply: 5,
      fenKey,
      fen,
      playedUci: 'd2d3',
      bestUci: 'e1g1',
      winPctBefore: 55,
      winPctAfter: 35,
      winPctDrop: 20,
      pvGapWinPct: 18,
      phase: 'opening',
      pawnStructure: 'other',
      tagId: 'hanging_piece',
      isQuietLoss: false,
      isPuzzleEligible: true,
      mistakeCardId: null,
      userFlaggedWrong: false,
      gameEndTime: 1_700_000_000_000,
      pvUci: ['e1g1', 'g8f6', 'd2d4', 'e5d4', 'e4e5', 'd6e5', 'f1e1', 'f8e7'],
      alternativeUcis: ['e1g1', 'b1c3', 'c2c3'],
    };

    // Gap < 15 -> rejected
    expect(
      buildMistakePuzzleChapter({ ...baseMistake, pvGapWinPct: 14.9 }, 0, 2),
    ).toBeNull();
    expect(
      buildMistakePuzzleChapter({ ...baseMistake, pvGapWinPct: null }, 0, 2),
    ).toBeNull();
    expect(
      buildMistakePuzzleChapter({ ...baseMistake, isPuzzleEligible: false }, 0, 2),
    ).toBeNull();

    // Gap >= 15 -> accepted
    const ch = buildMistakePuzzleChapter(baseMistake, 0, 3);
    expect(ch).not.toBeNull();
    expect(ch!.isExercise).toBe(true);
    expect(ch!.headers.Recurrence).toBe('3');
    expect(ch!.headers.MistakeTag).toBe('hanging_piece');
    expect(ch!.headers.MistakeEventId).toBe('m-1');
    expect(ch!.headers.CardId).toBe(
      makeCardId(SYSTEM_MISTAKES_COURSE_ID, fenKey, 'e1g1'),
    );

    // Mainline normalized castling (e1g1 -> e1h1) and truncated to <= 6 plies
    const ex = extractExercisePuzzle(SYSTEM_MISTAKES_COURSE_ID, ch!, 'white');
    expect(ex).not.toBeNull();
    expect(ex!.solutionPath.length).toBeLessThanOrEqual(6);
    expect(ex!.solutionPath[0]!.uci).toBe('e1h1');
    expect(ex!.alternativeUcisByStep[0]).toEqual(['b1c3', 'c2c3']);
    expect(ex!.recurrenceWeight).toBe(3);
    expect(ex!.tagId).toBe('hanging_piece');
    expect(ex!.mistakeEventId).toBe('m-1');
    expect(ex!.cardId).toBe(ch!.headers.CardId);
  });

  it('extractExercisePuzzle normalizes castling alternatives and defaults Recurrence to 1', () => {
    const pgn = `
[Event "Castling Alternatives"]
[SetUp "1"]
[FEN "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 2 3"]
1. Nc3 (1. O-O) Nf6 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c1' });
    const ex = extractExercisePuzzle('c1', res.chapters[0]!, 'white');
    expect(ex).not.toBeNull();
    expect(ex!.alternativeUcisByStep[0]).toEqual(['e1h1']);
    expect(ex!.recurrenceWeight).toBe(1);
    expect(ex!.cardId).toBe(
      makeCardId('c1', normalizeFenKey(res.chapters[0]!.startFen), 'b1c3'),
    );
  });

  it('pickNextWeightedExerciseIdx weights by recurrenceWeight + lapses and excludes currentIdx', () => {
    const pgn = `
[Event "Ex 1"]
[SetUp "1"]
[FEN "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1"]
1. Re8# 1-0

[Event "Ex 2"]
[SetUp "1"]
[FEN "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1"]
1. Rd8# 1-0

[Event "Ex 3"]
[SetUp "1"]
[FEN "6k1/5ppp/8/8/8/8/5PPP/2R3K1 w - - 0 1"]
1. Rc8# 1-0
`;
    const res = parsePgnCourse(pgn, { courseId: SYSTEM_MISTAKES_COURSE_ID });
    const ex0 = {
      ...extractExercisePuzzle(SYSTEM_MISTAKES_COURSE_ID, res.chapters[0]!, 'white')!,
      recurrenceWeight: 1,
    };
    const ex1 = {
      ...extractExercisePuzzle(SYSTEM_MISTAKES_COURSE_ID, res.chapters[1]!, 'white')!,
      recurrenceWeight: 1,
    };
    const ex2 = {
      ...extractExercisePuzzle(SYSTEM_MISTAKES_COURSE_ID, res.chapters[2]!, 'white')!,
      recurrenceWeight: 10,
    };

    const exercises = [ex0, ex1, ex2];
    const lapses = { [ex1.cardId]: 5 };

    // Total excluding ex0 (idx 0): ex1 weight = 6, ex2 weight = 10 -> total 16
    // rng = 0.2 -> threshold = 3.2 -> picks ex1 (idx 1)
    expect(pickNextWeightedExerciseIdx(exercises, 0, lapses, () => 0.2)).toBe(1);
    // rng = 0.8 -> threshold = 12.8 -> picks ex2 (idx 2)
    expect(pickNextWeightedExerciseIdx(exercises, 0, lapses, () => 0.8)).toBe(2);
    // Single-item pool always returns 0
    expect(pickNextWeightedExerciseIdx([ex0], 0, lapses, () => 0.5)).toBe(0);
  });
});
