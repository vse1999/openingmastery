import { normalizeFenKey } from './hash';
import { MAIA_BUCKETS, loadMaiaPriorStatus, mapRatingToMaiaBucket } from './maia';
import type { CourseNode, ExplorerResponse } from './types';

export { MAIA_BUCKETS, loadMaiaPriorStatus, mapRatingToMaiaBucket };

/**
 * Maps a user rating bucket into Lichess Explorer rating brackets.
 */
export function ratingBucketToExplorerParam(bucket: number): string {
  if (bucket <= 1200) return '1000,1200,1400';
  if (bucket <= 1400) return '1200,1400,1600';
  if (bucket <= 1600) return '1400,1600,1800';
  if (bucket <= 1800) return '1600,1800,2000';
  if (bucket <= 2000) return '1800,2000,2200';
  return '2200,2500';
}

/**
 * Selects an opponent child node weighted by human move frequencies (with +1 Laplace smoothing).
 * Falls back to uniform random selection when no matching move has positive weight.
 */
export function selectWeightedOpponentChild(
  children: CourseNode[],
  weights: Record<string, number> | undefined,
  rng: () => number = Math.random,
): CourseNode {
  if (children.length === 1) return children[0]!;
  if (!weights) {
    const idx = Math.min(children.length - 1, Math.floor(rng() * children.length));
    return children[idx]!;
  }

  let hasPositiveMatch = false;
  for (const child of children) {
    if ((weights[child.uci] ?? 0) > 0) {
      hasPositiveMatch = true;
      break;
    }
  }
  if (!hasPositiveMatch) {
    const idx = Math.min(children.length - 1, Math.floor(rng() * children.length));
    return children[idx]!;
  }

  const smoothed = children.map((child) => Math.max(0, weights[child.uci] ?? 0) + 1);
  const total = smoothed.reduce((sum, w) => sum + w, 0);
  let target = rng() * total;
  for (let i = 0; i < children.length; i++) {
    target -= smoothed[i]!;
    if (target <= 0) return children[i]!;
  }
  return children[children.length - 1]!;
}

const MAX_PRIOR_CACHE = 250;
const priorCache = new Map<string, Record<string, number>>();

export function clearHumanPriorCache(): void {
  priorCache.clear();
}

/**
 * Fetches rating-bucketed human move frequencies from the Explorer API with an in-memory LRU cache.
 */
export async function fetchHumanMoveWeights(
  fen: string,
  ratingBucket: number,
  getExplorerFn: (
    db: 'masters' | 'lichess',
    fen: string,
    signal?: AbortSignal,
    options?: { ratings?: string; speeds?: string; topGames?: number },
  ) => Promise<ExplorerResponse>,
  signal?: AbortSignal,
): Promise<Record<string, number>> {
  const key = `${ratingBucket}:${normalizeFenKey(fen)}`;
  const cached = priorCache.get(key);
  if (cached) {
    priorCache.delete(key);
    priorCache.set(key, cached);
    return cached;
  }

  try {
    const res = await getExplorerFn('lichess', fen, signal, {
      ratings: ratingBucketToExplorerParam(ratingBucket),
      speeds: 'blitz,rapid,classical',
    });
    const weights: Record<string, number> = {};
    for (const move of res.moves) {
      const total = move.white + move.draws + move.black;
      if (total > 0) weights[move.uci] = total;
    }
    if (priorCache.size >= MAX_PRIOR_CACHE) {
      const oldest = priorCache.keys().next().value;
      if (oldest !== undefined) priorCache.delete(oldest);
    }
    priorCache.set(key, weights);
    return weights;
  } catch {
    return {};
  }
}
