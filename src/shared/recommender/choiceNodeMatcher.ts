import { eloResidualThreshold } from '../stats/empiricalBayes';
import type {
  ChoiceNodeFeature,
  OpeningFeatureGraph,
  OpeningRecommendation,
  PlayerProfile,
} from '../types';

export interface PlayedEcoStat {
  eco: string;
  color: 'white' | 'black';
  games: number;
  residual: number;
}

interface StyleVector {
  tactical: number;
  structural: number;
  endgame: number;
  attack: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/**
 * Computes a normalized [0, 1] theory capacity score from daily review throughput
 * and average FSRS card difficulty.
 */
export function computeTheoryCapacity(
  dailyReviewThroughput: number,
  avgCardDifficulty: number,
): number {
  if (!Number.isFinite(dailyReviewThroughput) || dailyReviewThroughput <= 0) {
    return 0;
  }
  const safeDifficulty = Math.max(1, Number.isFinite(avgCardDifficulty) ? avgCardDifficulty : 5);
  return clamp01(dailyReviewThroughput / (dailyReviewThroughput + safeDifficulty * 4));
}

function derivePlayerStyleVector(profile: PlayerProfile): StyleVector {
  const byCategory = new Map<string, number>();
  for (const cat of profile.categories) {
    byCategory.set(`${cat.family}:${cat.category}`, cat.relativeDelta);
  }

  const capRate = profile.conversion.advantageCapitalization.rate ?? 0.5;
  const resRate = profile.conversion.resourcefulness.rate ?? 0.5;
  const endgameDelta = byCategory.get('phase:endgame') ?? 0;
  const middlegameDelta = byCategory.get('phase:middlegame') ?? 0;

  // Average pawn_structure relativeDelta as structural comfort signal
  const structureCats = profile.categories.filter((c) => c.family === 'pawn_structure');
  const avgStructureDelta =
    structureCats.length > 0
      ? structureCats.reduce((acc, c) => acc + c.relativeDelta, 0) / structureCats.length
      : 0;

  // Penalize tactical score slightly if tactical tags dominate topWeaknesses
  const tacticalWeaknessCount = profile.topWeaknesses
    .filter((w) =>
      [
        'hanging_piece',
        'fork',
        'pin',
        'skewer',
        'discovered_attack',
        'back_rank_mate',
        'mate_in_le_3',
        'trapped_piece',
      ].includes(w.tagId),
    )
    .reduce((acc, w) => acc + w.count, 0);
  const tacticalPenalty = Math.min(0.25, tacticalWeaknessCount * 0.02);

  return {
    tactical: clamp01(0.5 + middlegameDelta * 2.5 + (capRate - 0.5) * 0.4 - tacticalPenalty),
    structural: clamp01(0.5 + avgStructureDelta * 2.5 + (resRate - 0.5) * 0.3),
    endgame: clamp01(0.5 + endgameDelta * 3.0 + (resRate - 0.5) * 0.25),
    attack: clamp01(0.5 + (capRate - 0.5) * 0.5 + middlegameDelta * 2.0),
  };
}

function computeStyleMatch(player: StyleVector, target: ChoiceNodeFeature['targetStyleVector']): number {
  const diffSum =
    Math.abs(player.tactical - target.tactical) +
    Math.abs(player.structural - target.structural) +
    Math.abs(player.endgame - target.endgame) +
    Math.abs(player.attack - target.attack);
  return clamp01(1 - diffSum / 4);
}

function computeTheoryFit(theoryDepth: number, theoryCapacity: number): number {
  const normalizedDepth = clamp01(theoryDepth / 15);
  const cap = clamp01(theoryCapacity);
  if (normalizedDepth <= cap) {
    // Fits comfortably within capacity; slight preference for utilizing capacity well
    return clamp01(1 - (cap - normalizedDepth) * 0.35);
  }
  // Exceeds capacity: steeper penalty
  return clamp01(1 - (normalizedDepth - cap) * 1.4);
}

/**
 * Matches opening choice nodes to the player's profile, strictly scoped by
 * `color` and opponent branch (`node.branchKey`).
 * - Filters out already-played ECOs from `'recommended'`.
 * - Flags underperforming played ECOs as `'review_switch'`.
 */
export function matchChoiceNodeRecommendations(
  graph: OpeningFeatureGraph,
  profile: PlayerProfile,
  playedEcos: PlayedEcoStat[],
  theoryCapacity: number,
): OpeningRecommendation[] {
  const playerStyle = derivePlayerStyleVector(profile);
  const underperformThreshold = -eloResidualThreshold(0.5, 30);

  const playedByColorEco = new Map<string, PlayedEcoStat>();
  for (const played of playedEcos) {
    const key = `${played.color}:${played.eco.toUpperCase()}`;
    const existing = playedByColorEco.get(key);
    if (!existing || played.games > existing.games) {
      playedByColorEco.set(key, played);
    }
  }

  // Group nodes strictly by color + branchKey
  const branches = new Map<string, ChoiceNodeFeature[]>();
  for (const node of graph.nodes) {
    const branchId = `${node.color}:${node.branchKey}`;
    const list = branches.get(branchId);
    if (list) {
      list.push(node);
    } else {
      branches.set(branchId, [node]);
    }
  }

  const recommendations: OpeningRecommendation[] = [];

  for (const [, branchNodes] of branches) {
    for (const node of branchNodes) {
      const played = playedByColorEco.get(`${node.color}:${node.eco.toUpperCase()}`);
      const styleMatch = computeStyleMatch(playerStyle, node.targetStyleVector);
      const theoryFit = computeTheoryFit(node.theoryDepth, theoryCapacity);
      const matchScore = clamp01(0.65 * styleMatch + 0.35 * theoryFit);

      if (played) {
        if (played.games >= 5 && played.residual <= underperformThreshold) {
          recommendations.push({
            node,
            matchScore,
            theoryFit,
            reason: `Underperforming in ${node.branchKey} (${node.eco}, ${played.games} games, residual ${played.residual.toFixed(3)}). Consider switching.`,
            status: 'review_switch',
          });
        }
        // Already-played openings are never emitted as 'recommended'
        continue;
      }

      recommendations.push({
        node,
        matchScore,
        theoryFit,
        reason: `Fits ${node.branchKey} (${node.color}) with ${Math.round(styleMatch * 100)}% style alignment and ${Math.round(theoryFit * 100)}% theory fit.`,
        status: 'recommended',
      });
    }
  }

  return recommendations.sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === 'review_switch' ? -1 : 1;
    }
    return b.matchScore - a.matchScore;
  });
}
