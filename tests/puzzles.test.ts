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

  it('infers firstMoveAuto from [%mdl]/What do you do? and blunder NAGs, respects Hellsten Black-to-move, and supports overrides', () => {
    const pgn = `
[Event "Rakhmanov Puzzle #1"]
[SetUp "1"]
[FEN "r4bk1/1p3p1p/p1r1p1p1/q2p4/3P4/2NQP1P1/PPR2P1P/2R3K1 w - - 0 1"]
1. a3 { [%mdl 32768] What do you do? } 1... Rac8 *

[Event "Blunder NAG ply 1"]
[SetUp "1"]
[FEN "6k1/5ppp/8/8/8/8/5PPP/3R2K1 b - - 0 1"]
1... Kf8?? 2. Rd8# 1-0

[Event "Hellsten Black-to-move exercise in white course"]
[SetUp "1"]
[FEN "r2q1rk1/pp2bppp/2n1bn2/3p4/3P4/2N1PN2/PP2BPPP/R1BQ1RK1 b - - 0 10"]
10... Ne4 11. Nxe4 dxe4 *

[Event "1-ply exercise"]
[SetUp "1"]
[FEN "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1"]
1. Re8# 1-0

[Event "Strategy standard-FEN chapter"]
1. d4 d5 2. c4 e6 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c-auto' });
    const [chRakh, chNag, chHellsten, chOnePly, chStrat] = res.chapters;

    // 1. Rakhmanov: ply 1 is White's setup move, user plays Black from ply 2
    const exRakh = extractExercisePuzzle('c-auto', chRakh!, 'both');
    expect(exRakh).not.toBeNull();
    expect(exRakh!.firstMoveAuto).toBe(true);
    expect(exRakh!.firstMoveAutoSource).toBe('inferred');
    expect(exRakh!.userColor).toBe('black');
    expect(exRakh!.setupComment).toBe('What do you do?');
    expect(exRakh!.cardId).toBe(
      makeCardId('c-auto', normalizeFenKey(chRakh!.root.children[0]!.fen), 'a8c8'),
    );

    // 2. Blunder NAG on ply 1 -> auto-play Kf8, user plays White Rd8#
    const exNag = extractExercisePuzzle('c-auto', chNag!, 'white');
    expect(exNag!.firstMoveAuto).toBe(true);
    expect(exNag!.userColor).toBe('white');

    // 3. Hellsten regression: Black-to-move custom FEN in 'white' course without override stays Black
    const exHellsten = extractExercisePuzzle('c-auto', chHellsten!, 'white');
    expect(exHellsten!.firstMoveAuto).toBe(false);
    expect(exHellsten!.userColor).toBe('black');

    // 4. 1-ply exercise guard: never auto-completes even if courseFirstMoveAuto is true
    const exOnePly = extractExercisePuzzle('c-auto', chOnePly!, 'white', {
      courseFirstMoveAuto: true,
    });
    expect(exOnePly!.firstMoveAuto).toBe(false);
    expect(exOnePly!.userColor).toBe('white');

    // 5. Strategy chapter: excluded by default, included when treatAsExercises or includeAllChapters
    expect(extractExercisePuzzle('c-auto', chStrat!, 'white')).toBeNull();
    const exStratCourse = extractExercisePuzzle('c-auto', chStrat!, 'white', {
      treatAsExercises: true,
    });
    expect(exStratCourse).not.toBeNull();
    expect(exStratCourse!.userColor).toBe('white');

    // 6. Explicit chapter override can disable inferred firstMoveAuto
    const exRakhOverrideOff = extractExercisePuzzle('c-auto', chRakh!, 'both', {
      firstMoveAutoOverride: false,
    });
    expect(exRakhOverrideOff!.firstMoveAuto).toBe(false);
    expect(exRakhOverrideOff!.userColor).toBe('white');
  });

  it('does not trigger firstMoveAuto on bare [%mdl 32768] without prompt (Techniques), infers it on opening repertoire side mismatch (Banzea), and skips setup ply 0 in Find the Move', () => {
    const pgn = `
[Event "Techniques: Botvinnik-Boleslavsky"]
[SetUp "1"]
[FEN "r2q1rk1/pp2bppp/2n1bn2/3p4/3P4/2N1PN2/PP2BPPP/R1BQ1RK1 w - - 0 10"]
10. g3 { [%mdl 32768] The last move was 24... Qd6-c6. } 10... Rd6 *

[Event "Banzea: What is an open file?"]
[SetUp "1"]
[FEN "r5k1/pp3ppp/3qpn2/3p4/8/3PP3/PPRN1PPP/3Q2K1 b - - 0 2"]
2... Qd7 { This is a position coming from the Copycat chapter. } 3. Qc1 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c-real' });
    const [chTech, chBanzea] = res.chapters;

    // Techniques: bare [%mdl 32768] without question prompt must NOT invert userColor
    const exTech = extractExercisePuzzle('c-real', chTech!, 'both');
    expect(exTech!.firstMoveAuto).toBe(false);
    expect(exTech!.userColor).toBe('white');

    // Banzea: White opening repertoire course + Black-start custom FEN -> auto-play ply 1, user plays White
    const exBanzea = extractExercisePuzzle('c-real', chBanzea!, 'white', {
      isOpeningRepertoireCourse: true,
    });
    expect(exBanzea!.firstMoveAuto).toBe(true);
    expect(exBanzea!.userColor).toBe('white');

    // Find the Move skips ply-0 setup move when chapter is in skipRootFirstMoveChapterIdxs
    const findPool = buildFindTheMovePool(
      'c-real',
      [chBanzea!],
      { 1: 'both' },
      {},
      new Set([chBanzea!.idx]),
    );
    expect(findPool.map((p) => p.expectedSan)).toEqual(['Qc1']);
  });

  it('excludes blunder/mistake NAG sidelines (?, ??, ?!) from accepted puzzle alternatives and Find the Move pool', () => {
    const pgn = `
[Event "Blunder sideline excluded"]
[SetUp "1"]
[FEN "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1"]
1. Re8# (1. Kf1? f6) (1. Re7?? Kf8) (1. g3?! h6) (1. Re6? fxe6) 1-0
`;
    const res = parsePgnCourse(pgn, { courseId: 'c-nag-filter' });
    const ch = res.chapters[0]!;
    const ex = extractExercisePuzzle('c-nag-filter', ch, 'white');
    expect(ex).not.toBeNull();
    expect(ex!.alternativeUcisByStep[0]).toBeUndefined();

    const pool = buildFindTheMovePool('c-nag-filter', [ch], { 0: 'white' }, {});
    expect(pool.map((p) => p.expectedSan)).toEqual(['Re8#']);
  });
});
