import { describe, expect, it } from 'vitest';
import { Rating, State } from '@shared/fsrs';
import { makeCardId, normalizeFenKey } from '@shared/hash';
import { parsePgnCourse } from '@shared/pgn';
import {
  buildColorScopedRepertoireIndex,
  computeGameEvidenceCardUpdates,
  GOOD_CREDIT_COOLDOWN_MS,
  scanGameAgainstRepertoire,
} from '@shared/repertoireScan';
import type { CardRecord, ChapterData, CourseIndex } from '@shared/types';
import { trainingWorkerClient } from '../src/client/workers/trainingWorkerClient';

function makeLearnedCard(
  courseId: string,
  fenKey: string,
  uci: string,
  san: string,
  overrides: Partial<CardRecord> = {},
): CardRecord {
  return {
    id: makeCardId(courseId, fenKey, uci),
    courseId,
    fen: fenKey,
    uci,
    san,
    due: 10_000,
    stability: 4,
    difficulty: 5,
    elapsedDays: 2,
    scheduledDays: 4,
    reps: 3,
    lapses: 0,
    state: State.Review,
    lastReview: 1_000_000,
    ...overrides,
  };
}

describe('Repertoire Scan Engine & F1 Game Evidence', () => {
  it('excludes system courses and exercise chapters, and scopes strictly by color', () => {
    const whiteCourse = parsePgnCourse(
      `[Event "White Rep"]
1. e4 e5 2. Nf3 Nc6 *

[Event "Exercise: Tactics"]
1. d4 d5 2. c4 *
`,
      { courseId: 'c-white', courseName: 'White Course' },
    );
    whiteCourse.courseIndex.color = 'white';
    whiteCourse.chapters[1]!.isExercise = true;
    whiteCourse.courseIndex.chapters[1]!.isExercise = true;

    const systemCourse = parsePgnCourse(
      `[Event "System Mistakes"]
1. c4 e5 *`,
      { courseId: 'sys:my-game-mistakes', courseName: 'Mistakes' },
    );
    systemCourse.courseIndex.color = 'white';
    systemCourse.courseIndex.kind = 'system';

    const blackCourse = parsePgnCourse(
      `[Event "Black Rep"]
1. d4 d5 2. c4 c6 *`,
      { courseId: 'c-black', courseName: 'Black Course' },
    );
    blackCourse.courseIndex.color = 'black';

    const courses: CourseIndex[] = [
      whiteCourse.courseIndex,
      systemCourse.courseIndex,
      blackCourse.courseIndex,
    ];
    const chaptersByCourse: Record<string, ChapterData[]> = {
      'c-white': whiteCourse.chapters,
      'sys:my-game-mistakes': systemCourse.chapters,
      'c-black': blackCourse.chapters,
    };

    const index = buildColorScopedRepertoireIndex(courses, chaptersByCourse);
    const startFenKey = normalizeFenKey(whiteCourse.chapters[0]!.startFen);

    // White index has e2e4, not d2d4 (exercise) or c2c4 (system) or black's d2d4
    expect(index.whiteIndex.repertoireMap.get(startFenKey)?.has('e2e4')).toBe(true);
    expect(index.whiteIndex.repertoireMap.get(startFenKey)?.has('d2d4')).toBe(false);
    expect(index.whiteIndex.repertoireMap.get(startFenKey)?.has('c2c4')).toBe(false);

    // Black index only has black's user moves (after 1. d4 -> d7d5), not 1. d4 as user move
    expect(index.blackIndex.repertoireMap.has(startFenKey)).toBe(false);
  });

  it('handles transpositions, castling UCI normalization, and multi-course alternatives', () => {
    // Course A: 1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O
    const courseA = parsePgnCourse(
      `[Event "Ruy Lopez"]
1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O *`,
      { courseId: 'c-a', courseName: 'Ruy' },
    );
    courseA.courseIndex.color = 'white';
    // Course B: 1. d4 d5 2. c4 (alternative on move 1)
    const courseB = parsePgnCourse(
      `[Event "Queen's Gambit"]
1. d4 d5 2. c4 *`,
      { courseId: 'c-b', courseName: 'QG' },
    );
    courseB.courseIndex.color = 'white';
    // Transposition in Course A: 1. Nf3 Nc6 2. e4 e5 reaches same position after 2...Nc6
    const courseC = parsePgnCourse(
      `[Event "Transpose"]
1. Nf3 Nc6 2. e4 e5 *`,
      { courseId: 'c-c', courseName: 'Trans' },
    );
    courseC.courseIndex.color = 'white';

    const index = buildColorScopedRepertoireIndex(
      [courseA.courseIndex, courseB.courseIndex, courseC.courseIndex],
      {
        'c-a': courseA.chapters,
        'c-b': courseB.chapters,
        'c-c': courseC.chapters,
      },
    );

    const startFenKey = normalizeFenKey(courseA.chapters[0]!.startFen);
    const e4Card = makeLearnedCard('c-a', startFenKey, 'e2e4', 'e4');

    // Find the FEN right before 5. O-O in Course A
    let node = courseA.chapters[0]!.root;
    while (node.children[0] && node.children[0].san !== 'O-O') {
      node = node.children[0];
    }
    const castleParentFenKey = normalizeFenKey(node.fen);
    // Castling in chessops is e1h1
    const castleCard = makeLearnedCard('c-a', castleParentFenKey, 'e1h1', 'O-O');

    const cardsById = new Map<string, CardRecord>([
      [e4Card.id, e4Card],
      [castleCard.id, castleCard],
    ]);

    // Game 1: plays Course A including standard e1g1 castling notation
    const game1Events = scanGameAgainstRepertoire(
      {
        id: 'g-castle',
        endTime: 2_000_000,
        playerColor: 'white',
        movesUci: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5a4', 'g8f6', 'e1g1'],
      },
      index,
      cardsById,
    );
    const castleEvt = game1Events.find((e) => e.ply === 9);
    expect(castleEvt).toBeDefined();
    expect(castleEvt!.outcome).toBe('correct');
    expect(castleEvt!.playedUci).toBe('e1h1');
    expect(castleEvt!.cardId).toBe(castleCard.id);

    // Game 2: plays 1. d4 from Course B -> should be 'alternative', not 'wrong'
    const game2Events = scanGameAgainstRepertoire(
      {
        id: 'g-alt',
        endTime: 2_000_000,
        playerColor: 'white',
        movesUci: ['d2d4', 'd7d5'],
      },
      index,
      cardsById,
    );
    expect(game2Events[0]!.outcome).toBe('alternative');
    expect(game2Events[0]!.courseId).toBe('c-b');

    // Game 3: transposes via 1. Nf3 Nc6 2. e4 e5 -> reaches Ruy position at ply 5 (Bb5)
    const game3Events = scanGameAgainstRepertoire(
      {
        id: 'g-trans',
        endTime: 2_000_000,
        playerColor: 'white',
        movesUci: ['g1f3', 'b8c6', 'e2e4', 'e7e5', 'f1b5'],
      },
      index,
      cardsById,
    );
    expect(game3Events.some((e) => e.ply === 5 && e.playedUci === 'f1b5')).toBe(true);
  });

  it('classifies opponent hole, unstudied position, and learned card memory lapse', () => {
    const course = parsePgnCourse(
      `[Event "Main"]
1. e4 e5 2. Nf3 Nc6 *`,
      { courseId: 'c-1', courseName: 'Main' },
    );
    course.courseIndex.color = 'white';
    const index = buildColorScopedRepertoireIndex([course.courseIndex], {
      'c-1': course.chapters,
    });

    const root = course.chapters[0]!.root;
    const e4Node = root.children[0]!;
    const e5Node = e4Node.children[0]!;
    const startFenKey = normalizeFenKey(root.fen);
    const afterE5FenKey = normalizeFenKey(e5Node.fen);

    const e4Card = makeLearnedCard('c-1', startFenKey, 'e2e4', 'e4');
    const nf3Card = makeLearnedCard('c-1', afterE5FenKey, 'g1f3', 'Nf3');

    // 1. Opponent deviates on move 1 (1...c5 instead of 1...e5) -> 'hole'
    const holeEvents = scanGameAgainstRepertoire(
      {
        id: 'g-hole',
        endTime: 2_000_000,
        playerColor: 'white',
        movesUci: ['e2e4', 'c7c5', 'g1f3'],
      },
      index,
      new Map([[e4Card.id, e4Card]]),
    );
    expect(holeEvents).toHaveLength(2);
    expect(holeEvents[0]!.outcome).toBe('correct');
    expect(holeEvents[1]!.outcome).toBe('hole');
    expect(holeEvents[1]!.ply).toBe(2);

    // 2. Unstudied position: user plays wrong move at 2. Nc3, but nf3Card is NOT in cardsById -> 'unstudied'
    const unstudiedEvents = scanGameAgainstRepertoire(
      {
        id: 'g-unstudied',
        endTime: 2_000_000,
        playerColor: 'white',
        movesUci: ['e2e4', 'e7e5', 'b1c3'],
      },
      index,
      new Map([[e4Card.id, e4Card]]),
    );
    expect(unstudiedEvents).toHaveLength(2);
    expect(unstudiedEvents[1]!.outcome).toBe('unstudied');

    // 3. Learned card + wrong move -> 'wrong' (Memory Lapse)
    const lapseEvents = scanGameAgainstRepertoire(
      {
        id: 'g-lapse',
        endTime: 2_000_000,
        playerColor: 'white',
        movesUci: ['e2e4', 'e7e5', 'b1c3'],
      },
      index,
      new Map([
        [e4Card.id, e4Card],
        [nf3Card.id, nf3Card],
      ]),
    );
    expect(lapseEvents).toHaveLength(2);
    expect(lapseEvents[1]!.outcome).toBe('wrong');
    expect(lapseEvents[1]!.cardId).toBe(nf3Card.id);
  });

  it('enforces F1 watermark, Rating.Again on lapse, and opt-in 24h rate-limited Good credit', () => {
    const fenKey = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -';
    const card = makeLearnedCard('c-1', fenKey, 'e2e4', 'e4', {
      lastReview: 10_000_000,
      scheduledDays: 4,
      state: State.Review,
    });
    const cardsById = new Map([[card.id, card]]);

    // Watermark: gameEndTime <= lastReview -> skipped
    const staleUpdates = computeGameEvidenceCardUpdates(
      [
        {
          id: 'e-stale-review',
          gameId: 'g-1',
          ply: 1,
          courseId: 'c-1',
          chapterIdx: 0,
          cardId: card.id,
          fenKey,
          playedUci: 'd2d4',
          expectedUci: 'e2e4',
          outcome: 'wrong',
          fsrsApplied: false,
          gameEndTime: 10_000_000,
        },
      ],
      cardsById,
    );
    expect(staleUpdates).toHaveLength(0);

    // Watermark: gameEndTime <= cardFirstLearnedAt -> skipped
    const staleLearnedUpdates = computeGameEvidenceCardUpdates(
      [
        {
          id: 'e-stale-learned',
          gameId: 'g-2',
          ply: 1,
          courseId: 'c-1',
          chapterIdx: 0,
          cardId: card.id,
          fenKey,
          playedUci: 'd2d4',
          expectedUci: 'e2e4',
          outcome: 'wrong',
          fsrsApplied: false,
          gameEndTime: 15_000_000,
        },
      ],
      cardsById,
      { cardFirstLearnedAtById: new Map([[card.id, 20_000_000]]) },
    );
    expect(staleLearnedUpdates).toHaveLength(0);

    // Good credit disabled by default
    const threeDaysLater = 10_000_000 + 3 * GOOD_CREDIT_COOLDOWN_MS;
    const disabledGood = computeGameEvidenceCardUpdates(
      [
        {
          id: 'e-good-off',
          gameId: 'g-3',
          ply: 1,
          courseId: 'c-1',
          chapterIdx: 0,
          cardId: card.id,
          fenKey,
          playedUci: 'e2e4',
          expectedUci: 'e2e4',
          outcome: 'correct',
          fsrsApplied: false,
          gameEndTime: threeDaysLater,
        },
      ],
      cardsById,
      { fsrsCreditGoodEnabled: false },
    );
    expect(disabledGood).toHaveLength(0);

    // Good credit enabled: 2 events within 24h -> only 1 Good credit applied
    const enabledGood = computeGameEvidenceCardUpdates(
      [
        {
          id: 'e-good-1',
          gameId: 'g-4',
          ply: 1,
          courseId: 'c-1',
          chapterIdx: 0,
          cardId: card.id,
          fenKey,
          playedUci: 'e2e4',
          expectedUci: 'e2e4',
          outcome: 'correct',
          fsrsApplied: false,
          gameEndTime: threeDaysLater,
        },
        {
          id: 'e-good-2',
          gameId: 'g-5',
          ply: 1,
          courseId: 'c-1',
          chapterIdx: 0,
          cardId: card.id,
          fenKey,
          playedUci: 'e2e4',
          expectedUci: 'e2e4',
          outcome: 'correct',
          fsrsApplied: false,
          gameEndTime: threeDaysLater + 60_000,
        },
      ],
      cardsById,
      { fsrsCreditGoodEnabled: true },
    );
    expect(enabledGood).toHaveLength(1);
    expect(enabledGood[0]!.cardUpdate.rating).toBe(Rating.Good);
    expect(enabledGood[0]!.baseLastReview).toBe(10_000_000);
    expect(enabledGood[0]!.event.fsrsApplied).toBe(true);

    // Lapse -> Rating.Again
    const lapseUpdates = computeGameEvidenceCardUpdates(
      [
        {
          id: 'e-lapse',
          gameId: 'g-6',
          ply: 1,
          courseId: 'c-1',
          chapterIdx: 0,
          cardId: card.id,
          fenKey,
          playedUci: 'd2d4',
          expectedUci: 'e2e4',
          outcome: 'wrong',
          fsrsApplied: false,
          gameEndTime: threeDaysLater,
        },
      ],
      cardsById,
    );
    expect(lapseUpdates).toHaveLength(1);
    expect(lapseUpdates[0]!.cardUpdate.rating).toBe(Rating.Again);
    expect(lapseUpdates[0]!.cardUpdate.lapses).toBe(1);
  });

  it('runs scanGamesRepertoire via trainingWorkerClient with sync fallback', async () => {
    const course = parsePgnCourse(
      `[Event "Worker Scan"]
1. e4 e5 2. Nf3 Nc6 *`,
      { courseId: 'c-w', courseName: 'Worker Course' },
    );
    course.courseIndex.color = 'white';
    const startFenKey = normalizeFenKey(course.chapters[0]!.startFen);
    const e4Card = makeLearnedCard('c-w', startFenKey, 'e2e4', 'e4', {
      lastReview: 1_000,
    });

    const result = await trainingWorkerClient.scanGamesRepertoire({
      courses: [course.courseIndex],
      chaptersByCourse: { 'c-w': course.chapters },
      cards: [e4Card],
      games: [
        {
          id: 'g-w1',
          endTime: 500_000,
          playerColor: 'white',
          movesUci: ['d2d4'],
        },
      ],
    });

    expect(result.events).toHaveLength(1);
    expect(result.events[0]!.outcome).toBe('wrong');
    expect(result.cardUpdates).toHaveLength(1);
    expect(result.cardUpdates[0]!.cardUpdate.rating).toBe(Rating.Again);
    trainingWorkerClient.dispose();
  });
});
