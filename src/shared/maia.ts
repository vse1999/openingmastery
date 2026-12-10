export const MAIA_BUCKETS = [
  1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900,
] as const;

export type MaiaBucket = (typeof MAIA_BUCKETS)[number];

export interface MaiaPriorStatus {
  available: boolean;
  modelUrl: string;
  statusCode?: number;
  reason?: string;
}

/**
 * Maps a Chess.com or Lichess rating to the nearest Maia rating bucket (1100..1900).
 * Chess.com ratings are shifted by +250 Elo to align with the Lichess rapid/blitz pool
 * that Maia models are trained on.
 */
export function mapRatingToMaiaBucket(
  rating: number,
  platform: 'lichess' | 'chesscom',
): MaiaBucket {
  const safeRating = Number.isFinite(rating) ? rating : 1500;
  const lichessEquivalent = platform === 'chesscom' ? safeRating + 250 : safeRating;

  let bestBucket: MaiaBucket = MAIA_BUCKETS[0];
  let bestDiff = Math.abs(lichessEquivalent - bestBucket);

  for (const bucket of MAIA_BUCKETS) {
    const diff = Math.abs(lichessEquivalent - bucket);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestBucket = bucket;
    }
  }

  return bestBucket;
}

/**
 * Probes whether an optional Maia-2 ONNX prior model artifact is reachable
 * without taking a hard runtime dependency on `onnxruntime-web`.
 */
export async function loadMaiaPriorStatus(modelUrl: string): Promise<MaiaPriorStatus> {
  if (!modelUrl || typeof fetch !== 'function') {
    return {
      available: false,
      modelUrl,
      reason: 'Fetch API unavailable or empty modelUrl',
    };
  }

  try {
    const response = await fetch(modelUrl, { method: 'HEAD' });
    if (response.ok) {
      return {
        available: true,
        modelUrl,
        statusCode: response.status,
      };
    }
    return {
      available: false,
      modelUrl,
      statusCode: response.status,
      reason: `HTTP ${response.status}`,
    };
  } catch (err) {
    return {
      available: false,
      modelUrl,
      reason: err instanceof Error ? err.message : 'Network error',
    };
  }
}
