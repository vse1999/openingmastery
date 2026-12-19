import { describe, expect, it } from 'vitest';
import {
  classifyPlyMove,
  computeGameAccuracy,
  summarizeGameClassifications,
} from '../src/shared/gameReview';
import type { PlyEvalRecord } from '../src/shared/types';

function makePly(overrides: Partial<PlyEvalRecord> = {}): PlyEvalRecord {
  return {
    ply: 1,
    fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
    fenKey: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -',
    playedUci: 'e2e4',
    moverColor: 'white',
    tier: 1,
    scoreCp: 30,
    scoreMate: null,
    winPctBefore: 52,
    winPctAfter: 52,
    winPctDrop: 0,
    bestUci: 'e2e4',
    ...overrides,
  };
}

describe('gameReview', () => {
  it('classifies ply moves across all thresholds', () => {
    expect(classifyPlyMove(makePly({ tier: 0 }))).toBe('book');
    expect(classifyPlyMove(makePly({ bestUci: 'e2e4', playedUci: 'e2e4', winPctDrop: 3 }))).toBe('best');
    expect(classifyPlyMove(makePly({ bestUci: 'd2d4', winPctDrop: 1.5 }))).toBe('excellent');
    expect(classifyPlyMove(makePly({ bestUci: 'd2d4', winPctDrop: 4 }))).toBe('good');
    expect(classifyPlyMove(makePly({ bestUci: 'd2d4', winPctDrop: 8 }))).toBe('inaccuracy');
    expect(classifyPlyMove(makePly({ bestUci: 'd2d4', winPctDrop: 15 }))).toBe('mistake');
    expect(classifyPlyMove(makePly({ bestUci: 'd2d4', winPctDrop: 25 }))).toBe('blunder');
  });

  it('computes accuracy and summarizes counts per color', () => {
    const plies: PlyEvalRecord[] = [
      makePly({ ply: 1, moverColor: 'white', tier: 0, winPctDrop: 0 }),
      makePly({ ply: 2, moverColor: 'black', tier: 1, bestUci: 'c7c5', playedUci: 'c7c5', winPctDrop: 0 }),
      makePly({ ply: 3, moverColor: 'white', tier: 1, bestUci: 'g1f3', playedUci: 'a2a3', winPctDrop: 22 }),
    ];

    const whiteSummary = summarizeGameClassifications(plies, 'white');
    expect(whiteSummary.totalMoves).toBe(2);
    expect(whiteSummary.counts.book).toBe(1);
    expect(whiteSummary.counts.blunder).toBe(1);
    expect(whiteSummary.accuracy).toBeLessThan(60);

    expect(computeGameAccuracy(plies, 'black')).toBe(100);
  });
});
