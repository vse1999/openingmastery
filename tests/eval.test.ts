import { describe, expect, it } from 'vitest';
import {
  CLAMP_CP,
  DECIDED_CP_THRESHOLD,
  MISTAKE_ALT_TOLERANCE_WIN_PCT,
  MISTAKE_UNIQUENESS_GAP_WIN_PCT,
  TIER0_MIN_DEPTH,
  TIER1_DEFAULT_NODES,
  TIER2_DEFAULT_NODES,
  TIER2_MAX_PLIES_PER_GAME,
  TIER2_TRIGGER_WIN_PCT_DROP,
  computeWinPctDrop,
  cpToWinPct,
  evalToClampedCp,
  evalToWinPct,
  getNodeBudgetForPosition,
  selectTier2CandidatePlies,
  type Tier1PlyCandidate,
} from '../src/shared/eval';
import { uciLinesToSan } from '../src/client/hooks/useStockfish';
import { runGameAnalysisPool } from '../src/client/workers/analysisPool';
import type { ParsedPlatformGame } from '../src/shared/types';

describe('eval constants', () => {
  it('exports the locked Phase 0.5a/F4/F7/A4 constants', () => {
    expect(CLAMP_CP).toBe(1000);
    expect(DECIDED_CP_THRESHOLD).toBe(800);
    expect(TIER0_MIN_DEPTH).toBe(18);
    expect(TIER1_DEFAULT_NODES).toBe(50_000);
    expect(TIER2_DEFAULT_NODES).toBe(200_000);
    expect(TIER2_TRIGGER_WIN_PCT_DROP).toBe(6);
    expect(TIER2_MAX_PLIES_PER_GAME).toBe(5);
    expect(MISTAKE_UNIQUENESS_GAP_WIN_PCT).toBe(15);
    expect(MISTAKE_ALT_TOLERANCE_WIN_PCT).toBe(3);
  });
});

describe('F7 evalToClampedCp', () => {
  it('maps positive mate to +1000 and negative mate to -1000', () => {
    expect(evalToClampedCp(null, 1)).toBe(1000);
    expect(evalToClampedCp(null, 12)).toBe(1000);
    expect(evalToClampedCp(350, 3)).toBe(1000);
    expect(evalToClampedCp(null, -1)).toBe(-1000);
    expect(evalToClampedCp(null, -8)).toBe(-1000);
    expect(evalToClampedCp(-200, -2)).toBe(-1000);
    expect(evalToClampedCp(null, 0)).toBe(0);
  });

  it('clamps centipawn scores to [-1000, +1000] and handles null/non-finite', () => {
    expect(evalToClampedCp(0, null)).toBe(0);
    expect(evalToClampedCp(-0, null)).toBe(0);
    expect(evalToClampedCp(245, null)).toBe(245);
    expect(evalToClampedCp(1850, null)).toBe(1000);
    expect(evalToClampedCp(-2500, null)).toBe(-1000);
    expect(evalToClampedCp(null, null)).toBe(0);
    expect(evalToClampedCp(Number.NaN, null)).toBe(0);
  });
});

describe('Lichess logistic Win% curve', () => {
  it('computes symmetric logistic Win% centered at 50%', () => {
    expect(cpToWinPct(0)).toBeCloseTo(50, 8);
    expect(cpToWinPct(1000)).toBeCloseTo(97.5448, 3);
    expect(cpToWinPct(-1000)).toBeCloseTo(2.4552, 3);
    expect(cpToWinPct(300) + cpToWinPct(-300)).toBeCloseTo(100, 8);
  });

  it('converts evals from White or Black perspective', () => {
    const whiteWin = evalToWinPct(200, null, 'white');
    const blackWin = evalToWinPct(200, null, 'black');
    expect(whiteWin).toBeGreaterThan(65);
    expect(whiteWin + blackWin).toBeCloseTo(100, 8);
    expect(evalToWinPct(null, -4, 'black')).toBeCloseTo(cpToWinPct(1000), 6);
  });

  it('computes non-negative Win% drops for both colors', () => {
    // White drops from +100 cp to -200 cp
    const whiteDrop = computeWinPctDrop(
      { scoreCp: 100, scoreMate: null },
      { scoreCp: -200, scoreMate: null },
      'white',
    );
    expect(whiteDrop).toBeCloseTo(cpToWinPct(100) - cpToWinPct(-200), 6);

    // Black drops from -150 cp (good for Black) to +150 cp (good for White)
    const blackDrop = computeWinPctDrop(
      { scoreCp: -150, scoreMate: null },
      { scoreCp: 150, scoreMate: null },
      'black',
    );
    expect(blackDrop).toBeCloseTo(cpToWinPct(150) - cpToWinPct(-150), 6);

    // Slight horizon improvement clamps to 0 drop
    expect(
      computeWinPctDrop(
        { scoreCp: 50, scoreMate: null },
        { scoreCp: 80, scoreMate: null },
        'white',
      ),
    ).toBe(0);
  });
});

describe('A4 getNodeBudgetForPosition', () => {
  it('keeps full node budget when prevCp is null or within [-800, 800]', () => {
    expect(getNodeBudgetForPosition(50_000, null)).toBe(50_000);
    expect(getNodeBudgetForPosition(50_000, 0)).toBe(50_000);
    expect(getNodeBudgetForPosition(50_000, 800)).toBe(50_000);
    expect(getNodeBudgetForPosition(50_000, -800)).toBe(50_000);
  });

  it('reduces node budget by 5x when |prevCp| > 800 and never hard-stops below 1000', () => {
    expect(getNodeBudgetForPosition(50_000, 801)).toBe(10_000);
    expect(getNodeBudgetForPosition(50_000, -950)).toBe(10_000);
    expect(getNodeBudgetForPosition(200_000, 1000)).toBe(40_000);
    expect(getNodeBudgetForPosition(3_000, -900)).toBe(1000);
  });
});

describe('F4 selectTier2CandidatePlies', () => {
  it('filters strictly to user-turn plies, skips PV=1 after-eval when in top-3 PV, and caps at 5 plies', () => {
    const plies: Tier1PlyCandidate[] = [
      // Opponent blunder: must be ignored
      { ply: 4, moverColor: 'black', playedUci: 'g8f6', winPctDrop: 28, unstable: true },
      // User ply below threshold & stable: ignored
      { ply: 5, moverColor: 'white', playedUci: 'e2e4', winPctDrop: 5.9, unstable: false },
      // User ply above threshold, playedUci in top-3 PV of ply k-1 -> needsAfterEval: false
      {
        ply: 7,
        moverColor: 'white',
        playedUci: 'd2d4',
        winPctDrop: 8.5,
        top3PvUcis: ['g1f3', 'd2d4', 'c2c4'],
      },
      // User ply unstable even with small drop -> included, needsAfterEval: true
      {
        ply: 9,
        moverColor: 'white',
        playedUci: 'a2a3',
        winPctDrop: 2.1,
        unstable: true,
        top3PvUcis: ['g1f3', 'd2d4', 'c2c4'],
      },
      // Larger user blunders
      { ply: 11, moverColor: 'white', playedUci: 'f3e5', winPctDrop: 18.2, top3PvUcis: ['e4d5'] },
      { ply: 15, moverColor: 'white', playedUci: 'd1h5', winPctDrop: 24.0 },
      { ply: 19, moverColor: 'white', playedUci: 'b1c3', winPctDrop: 12.4, top3PvUcis: ['c2c3'] },
      { ply: 23, moverColor: 'white', playedUci: 'f1c4', winPctDrop: 9.1, top3PvUcis: ['f1e2'] },
    ];

    const selected = selectTier2CandidatePlies(plies, 'white');

    // Capped at 5, sorted by largest winPctDrop descending; ply 9 (drop 2.1) is dropped by cap
    expect(selected.map((c) => c.ply.ply)).toEqual([15, 11, 19, 23, 7]);
    expect(selected.every((c) => c.ply.moverColor === 'white')).toBe(true);
    expect(selected.find((c) => c.ply.ply === 7)?.needsAfterEval).toBe(false);
    expect(selected.find((c) => c.ply.ply === 15)?.needsAfterEval).toBe(true);
    expect(selected.find((c) => c.ply.ply === 11)?.needsAfterEval).toBe(true);
  });

  it('includes unstable plies when under cap and respects custom options', () => {
    const plies: Tier1PlyCandidate[] = [
      { ply: 10, moverColor: 'black', playedUci: 'c7c5', winPctDrop: 3.5, unstable: true },
      { ply: 12, moverColor: 'black', playedUci: 'd7d6', winPctDrop: 4.5, unstable: false },
    ];

    const defaultSelected = selectTier2CandidatePlies(plies, 'black');
    expect(defaultSelected.map((c) => c.ply.ply)).toEqual([10]);
    expect(defaultSelected[0]?.needsAfterEval).toBe(true);

    const customSelected = selectTier2CandidatePlies(plies, 'black', {
      triggerThreshold: 4,
      maxPliesPerGame: 1,
    });
    expect(customSelected.map((c) => c.ply.ply)).toEqual([12]);
  });
});

describe('Performance optimizations (PV SAN cache & book-eval deduplication)', () => {
  it('reuses cached pvSan when only PV moves beyond ply 8 change', () => {
    const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const pv9 = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5a4', 'g8f6', 'e1g1'];
    const pv12 = [...pv9, 'f8e7', 'f1e1', 'b7b5'];
    const cachedSans = ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6'];
    const prevMap = new Map([[1, { pvUci: pv9, pvSan: cachedSans }]]);

    const result = uciLinesToSan(startFen, [{ pvUci: pv12 }], prevMap, [1]);
    expect(result[0]).toBe(cachedSans);
  });

  it('deduplicates repeated opening FEN book-eval requests across games', async () => {
    const requestedFens: string[][] = [];
    const makeGame = (id: string, endTime: number): ParsedPlatformGame => ({
      id,
      platform: 'lichess',
      sourceVerified: true,
      endTime,
      timeClass: 'blitz',
      playerColor: 'white',
      playerElo: 1600,
      oppElo: 1600,
      result: 1,
      expectedScore: 0.5,
      eco: 'C50',
      pgn: '1. e4 e5 2. Nf3 Nc6 *',
      movesUci: ['e2e4', 'e7e5', 'g1f3', 'b8c6'],
    });

    const memoryCheckpoints: Array<{ gameId: string }> = [];
    await runGameAnalysisPool({
      games: [makeGame('g1', 1000), makeGame('g2', 2000)],
      workerCount: 1,
      checkpointer: {
        store: {} as never,
        flushBatchSize: 10,
        getCompletedGameIds: async () => new Set<string>(),
        isGameCompleted: async () => false,
        recordGame: async (cp) => {
          memoryCheckpoints.push(cp);
          return { flushedBatch: null };
        },
        flush: async () => null,
      },
      fetchBookEvals: async (fens) => {
        requestedFens.push(fens);
        return {};
      },
      engineRunner: async () => ({
        lines: [{ multipv: 1, scoreCp: 20, scoreMate: null, pvUci: ['e2e4'] }],
      }),
    });

    expect(memoryCheckpoints).toHaveLength(2);
    // First game fetches the 5 unique FENs; second game has identical opening FENs so 0 extra calls
    expect(requestedFens).toHaveLength(1);
    expect(requestedFens[0]).toHaveLength(5);
  });
});
