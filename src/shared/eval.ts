export const CLAMP_CP = 1000;
export const DECIDED_CP_THRESHOLD = 800;
export const TIER0_MIN_DEPTH = 18;
export const TIER1_DEFAULT_NODES = 50_000;
export const TIER2_DEFAULT_NODES = 200_000;
export const TIER2_TRIGGER_WIN_PCT_DROP = 6;
export const TIER2_MAX_PLIES_PER_GAME = 5;
export const MISTAKE_UNIQUENESS_GAP_WIN_PCT = 15;
export const MISTAKE_ALT_TOLERANCE_WIN_PCT = 3;

export type EvalColor = 'white' | 'black';

export interface EvalScoreInput {
  scoreCp: number | null;
  scoreMate: number | null;
}

export interface Tier1PlyCandidate {
  ply: number;
  moverColor: EvalColor;
  playedUci: string;
  winPctDrop: number;
  unstable?: boolean;
  /** Top-3 PV UCIs from `ply k-1` (before this move was played). */
  top3PvUcis?: readonly string[];
}

export interface SelectTier2Options {
  triggerThreshold?: number;
  maxPliesPerGame?: number;
}

export interface Tier2CandidatePly<T extends Tier1PlyCandidate = Tier1PlyCandidate> {
  ply: T;
  /**
   * True when `ply k` needs a dedicated Tier 2 PV=1 after-eval.
   * False when `playedUci` was already in the top-3 PV of `ply k-1`.
   */
  needsAfterEval: boolean;
}

/**
 * F7: Clamps a White-perspective engine score to `[-1000, +1000]` centipawns.
 * Mate scores map to `+1000` (positive mate) or `-1000` (negative mate).
 */
export function evalToClampedCp(scoreCp: number | null, scoreMate: number | null): number {
  if (scoreMate !== null) {
    if (scoreMate > 0) return CLAMP_CP;
    if (scoreMate < 0) return -CLAMP_CP;
    return 0;
  }
  if (scoreCp === null || !Number.isFinite(scoreCp)) {
    return 0;
  }
  const clamped = Math.max(-CLAMP_CP, Math.min(CLAMP_CP, scoreCp));
  return clamped === 0 ? 0 : clamped;
}

/**
 * Lichess logistic Win% curve:
 * `50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clampedCp)) - 1)`
 */
export function cpToWinPct(clampedCp: number): number {
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clampedCp)) - 1);
}

/**
 * Converts a White-perspective `(scoreCp, scoreMate)` pair into Win%
 * from `perspective` (`'white'` or `'black'`).
 */
export function evalToWinPct(
  scoreCp: number | null,
  scoreMate: number | null,
  perspective: EvalColor = 'white',
): number {
  const clampedCp = evalToClampedCp(scoreCp, scoreMate);
  const whiteWinPct = cpToWinPct(clampedCp);
  return perspective === 'white' ? whiteWinPct : 100 - whiteWinPct;
}

/**
 * Computes non-negative Win% drop for `moverColor` between `beforeEval` and `afterEval`
 * (both provided in White perspective).
 */
export function computeWinPctDrop(
  beforeEval: EvalScoreInput,
  afterEval: EvalScoreInput,
  moverColor: EvalColor,
): number {
  const beforeWinPct = evalToWinPct(beforeEval.scoreCp, beforeEval.scoreMate, moverColor);
  const afterWinPct = evalToWinPct(afterEval.scoreCp, afterEval.scoreMate, moverColor);
  return Math.max(0, beforeWinPct - afterWinPct);
}

/**
 * A4: Reduces node budget by 5x (floor, minimum 1000 nodes, never hard-stop)
 * when the previous position is already decided (`|prevCp| > DECIDED_CP_THRESHOLD`).
 */
export function getNodeBudgetForPosition(baseNodes: number, prevCp: number | null): number {
  if (prevCp !== null && Math.abs(prevCp) > DECIDED_CP_THRESHOLD) {
    return Math.max(1000, Math.floor(baseNodes / 5));
  }
  return baseNodes;
}

/**
 * F4: Selects Tier 2 candidate plies strictly on user-turn plies (`moverColor === userColor`)
 * where `winPctDrop >= triggerThreshold` or `unstable` is true, marks whether `ply k`
 * requires a dedicated after-eval (`!top3PvUcis.includes(playedUci)`), sorts by largest
 * `winPctDrop` descending, and caps at `<= maxPliesPerGame`.
 */
export function selectTier2CandidatePlies<T extends Tier1PlyCandidate>(
  plies: readonly T[],
  userColor: EvalColor,
  opts: SelectTier2Options = {},
): Array<Tier2CandidatePly<T>> {
  const triggerThreshold = opts.triggerThreshold ?? TIER2_TRIGGER_WIN_PCT_DROP;
  const maxPliesPerGame = opts.maxPliesPerGame ?? TIER2_MAX_PLIES_PER_GAME;

  if (maxPliesPerGame <= 0) {
    return [];
  }

  const candidates = plies
    .filter(
      (ply) =>
        ply.moverColor === userColor &&
        (ply.winPctDrop >= triggerThreshold || Boolean(ply.unstable)),
    )
    .sort((a, b) => {
      if (b.winPctDrop !== a.winPctDrop) {
        return b.winPctDrop - a.winPctDrop;
      }
      return a.ply - b.ply;
    })
    .slice(0, maxPliesPerGame);

  return candidates.map((ply) => {
    const top3 = (ply.top3PvUcis ?? []).slice(0, 3);
    return {
      ply,
      needsAfterEval: !top3.includes(ply.playedUci),
    };
  });
}
