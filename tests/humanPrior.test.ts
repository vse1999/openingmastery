import { describe, expect, it, vi } from 'vitest';
import {
  clearHumanPriorCache,
  fetchHumanMoveWeights,
  selectWeightedOpponentChild,
} from '../src/shared/humanPrior';
import type { CourseNode, ExplorerResponse } from '../src/shared/types';

const INITIAL_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

function makeChild(uci: string, san: string): CourseNode {
  return {
    id: `n-${uci}`,
    ply: 1,
    san,
    uci,
    fen: INITIAL_FEN,
    turn: 'b',
    nags: [],
    comments: [],
    preComments: [],
    arrows: [],
    highlights: [],
    tquTags: [],
    isNullMove: false,
    children: [],
  };
}

describe('humanPrior', () => {
  it('selects weighted opponent child and falls back on missing weights', () => {
    const c1 = makeChild('e7e5', 'e5');
    const c2 = makeChild('c7c5', 'c5');
    const picked = selectWeightedOpponentChild([c1, c2], { e7e5: 900, c7c5: 10 }, () => 0.5);
    expect(picked.uci).toBe('e7e5');

    const fallback = selectWeightedOpponentChild([c1, c2], undefined, () => 0.8);
    expect(fallback.uci).toBe('c7c5');
  });

  it('caches Explorer responses and returns empty weights on error', async () => {
    clearHumanPriorCache();
    const mockGetExplorer = vi.fn(
      async (): Promise<ExplorerResponse> => ({
        db: 'lichess',
        fen: INITIAL_FEN,
        white: 100,
        draws: 20,
        black: 80,
        moves: [{ uci: 'e2e4', san: 'e4', white: 60, draws: 10, black: 30 }],
      }),
    );

    const w1 = await fetchHumanMoveWeights(INITIAL_FEN, 1600, mockGetExplorer);
    const w2 = await fetchHumanMoveWeights(INITIAL_FEN, 1600, mockGetExplorer);
    expect(w1).toEqual({ e2e4: 100 });
    expect(w2).toEqual({ e2e4: 100 });
    expect(mockGetExplorer).toHaveBeenCalledTimes(1);

    clearHumanPriorCache();
    const failingGetExplorer = vi.fn(async () => {
      throw new Error('network down');
    });
    const wErr = await fetchHumanMoveWeights(INITIAL_FEN, 1600, failingGetExplorer);
    expect(wErr).toEqual({});
  });
});
