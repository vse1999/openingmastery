import type { PlyEvalRecord } from './types';

export type MoveClassification =
  | 'book'
  | 'best'
  | 'excellent'
  | 'good'
  | 'inaccuracy'
  | 'mistake'
  | 'blunder';

/**
 * Classifies a single evaluated ply by its Win% drop and book tier.
 */
export function classifyPlyMove(ply: PlyEvalRecord): MoveClassification {
  if (ply.tier === 0) return 'book';
  const drop = Math.max(0, ply.winPctDrop);
  if ((ply.bestUci && ply.playedUci === ply.bestUci) || drop <= 0.5) return 'best';
  if (drop <= 2) return 'excellent';
  if (drop <= 5) return 'good';
  if (drop <= 10) return 'inaccuracy';
  if (drop <= 20) return 'mistake';
  return 'blunder';
}

/**
 * Computes Lichess-style accuracy (0-100, 1 decimal) for a given side from ply Win% drops.
 */
export function computeGameAccuracy(plies: PlyEvalRecord[], color: 'white' | 'black'): number {
  const sidePlies = plies.filter((p) => p.moverColor === color);
  if (sidePlies.length === 0) return 100;

  const nonBook = sidePlies.filter((p) => p.tier > 0);
  const sample = nonBook.length > 0 ? nonBook : sidePlies;
  const avgDrop = sample.reduce((sum, p) => sum + Math.max(0, p.winPctDrop), 0) / sample.length;
  const raw = 103.1668 * Math.exp(-0.04354 * avgDrop) - 3.1669;
  const clamped = Math.min(100, Math.max(0, raw));
  return Math.round(clamped * 10) / 10;
}

export interface GameClassificationSummary {
  accuracy: number;
  totalMoves: number;
  counts: Record<MoveClassification, number>;
}

/**
 * Summarizes accuracy and move classification counts for one side in a game.
 */
export function summarizeGameClassifications(
  plies: PlyEvalRecord[],
  color: 'white' | 'black',
): GameClassificationSummary {
  const counts: Record<MoveClassification, number> = {
    book: 0,
    best: 0,
    excellent: 0,
    good: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
  };
  const sidePlies = plies.filter((p) => p.moverColor === color);
  for (const ply of sidePlies) {
    counts[classifyPlyMove(ply)]++;
  }
  return {
    accuracy: computeGameAccuracy(plies, color),
    totalMoves: sidePlies.length,
    counts,
  };
}
