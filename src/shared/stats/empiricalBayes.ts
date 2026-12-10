import type {
  MistakeEventRecord,
  MistakeTagId,
  PlayerProfile,
  StyleCategoryStat,
  TagRecurrenceStat,
} from '../types';

export type CategoryFamily = 'color' | 'pawn_structure' | 'phase' | 'choice_node';

export interface RawCategoryInput {
  category: string;
  family: CategoryFamily;
  games: number;
  meanExpected: number;
  rawResidual: number;
  samplingVariance: number;
}

export interface FayHerriotOptions {
  populationTauSqPrior?: Partial<Record<CategoryFamily, number>>;
}

export interface FayHerriotResult {
  overallTrend: PlayerProfile['overallTrend'];
  categories: StyleCategoryStat[];
}

export interface ConversionGameInput {
  result: number;
  maxAdvantageCp: number | null;
  minAdvantageCp: number | null;
}

const MIN_VARIANCE = 1e-9;
const Z_95_TWO_SIDED = 1.96;

/**
 * Standard Elo expected score for `playerElo` against `oppElo`.
 */
export function expectedEloScore(playerElo: number, oppElo: number): number {
  return 1 / (1 + 10 ** ((oppElo - playerElo) / 400));
}

/**
 * First-order Elo-to-score residual threshold at `meanExpected` for `eloDelta` (default 30 Elo).
 * At `meanExpected = 0.5` and `eloDelta = 30`, returns `~0.043173`.
 */
export function eloResidualThreshold(meanExpected: number, eloDelta = 30): number {
  const clamped = Math.max(0, Math.min(1, meanExpected));
  return (Math.LN10 / 400) * clamped * (1 - clamped) * eloDelta;
}

/**
 * Converts a score residual back to an approximate Elo delta at `meanExpected`.
 */
export function residualToEloDelta(residual: number, meanExpected: number): number {
  const clamped = Math.max(0.05, Math.min(0.95, meanExpected));
  const slope = (Math.LN10 / 400) * clamped * (1 - clamped);
  if (slope <= MIN_VARIANCE) return 0;
  return residual / slope;
}

/**
 * Standard normal cumulative distribution function Phi(z) via Abramowitz & Stegun approximation.
 */
function normalCdf(z: number): number {
  if (!Number.isFinite(z)) return z > 0 ? 1 : 0;
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t) *
      Math.exp(-x * x);
  return 0.5 * (1 + sign * erf);
}

/**
 * Computes Fay-Herriot Empirical Bayes shrunk estimates with:
 * - DerSimonian-Laird heterogeneity `tauSq` (or `populationTauSqPrior[family]` override)
 * - Morris (1983) posterior variance correction: `v_i = (1 - B_i) * s_i^2 + B_i^2 * varMuHat`
 * - F3 baseline-relative surfacing (`relativeDelta = theta_i - muHat`) so uniform rating climb
 *   surfaces in `overallTrend` without creating false style strengths/weaknesses.
 */
export function computeFayHerriotProfile(
  categories: RawCategoryInput[],
  opts?: FayHerriotOptions,
): FayHerriotResult {
  if (categories.length === 0) {
    return {
      overallTrend: {
        pooledResidual: 0,
        ciLow: 0,
        ciHigh: 0,
        eloDelta: 0,
        status: 'on_rating',
      },
      categories: [],
    };
  }

  const safeVariances = categories.map((c) => Math.max(MIN_VARIANCE, c.samplingVariance));

  // Fixed-effects inverse-variance weights for DerSimonian-Laird Q statistic
  const feWeights = safeVariances.map((v) => 1 / v);
  const sumFeW = feWeights.reduce((acc, w) => acc + w, 0);
  const muFe =
    categories.reduce((acc, c, idx) => acc + (feWeights[idx] ?? 0) * c.rawResidual, 0) / sumFeW;

  let tauSqDl = 0;
  if (categories.length > 1) {
    const qStat = categories.reduce((acc, c, idx) => {
      const diff = c.rawResidual - muFe;
      return acc + (feWeights[idx] ?? 0) * diff * diff;
    }, 0);
    const sumFeWSq = feWeights.reduce((acc, w) => acc + w * w, 0);
    const cDenom = sumFeW - sumFeWSq / sumFeW;
    if (cDenom > MIN_VARIANCE) {
      tauSqDl = Math.max(0, (qStat - (categories.length - 1)) / cDenom);
    }
  }

  // Random-effects weights using prior tau^2 if supplied for a family, otherwise DL tau^2
  const tauSqPerCat = categories.map(
    (c) => opts?.populationTauSqPrior?.[c.family] ?? tauSqDl,
  );
  const reWeights = safeVariances.map((s2, idx) => 1 / (s2 + (tauSqPerCat[idx] ?? 0)));
  const sumReW = reWeights.reduce((acc, w) => acc + w, 0);
  const muHat =
    categories.reduce((acc, c, idx) => acc + (reWeights[idx] ?? 0) * c.rawResidual, 0) / sumReW;
  const varMuHat = 1 / sumReW;
  const sdMuHat = Math.sqrt(varMuHat);

  const totalGames = categories.reduce((acc, c) => acc + Math.max(0, c.games), 0);
  const overallMeanExpected =
    totalGames > 0
      ? categories.reduce((acc, c) => acc + c.meanExpected * Math.max(0, c.games), 0) / totalGames
      : categories.reduce((acc, c) => acc + c.meanExpected, 0) / categories.length;

  const overallCiLow = muHat - Z_95_TWO_SIDED * sdMuHat;
  const overallCiHigh = muHat + Z_95_TWO_SIDED * sdMuHat;
  const overallEloDelta = residualToEloDelta(muHat, overallMeanExpected);

  let overallStatus: PlayerProfile['overallTrend']['status'] = 'on_rating';
  if (overallCiLow > 0) {
    overallStatus = 'outperforming';
  } else if (overallCiHigh < 0) {
    overallStatus = 'underperforming';
  }

  const stats: StyleCategoryStat[] = categories.map((c, idx) => {
    const s2 = safeVariances[idx] ?? MIN_VARIANCE;
    const tauSq = Math.max(0, tauSqPerCat[idx] ?? 0);
    const denom = s2 + tauSq;
    const shrinkageB = denom > MIN_VARIANCE ? s2 / denom : 0;

    const shrunkEstimate = (1 - shrinkageB) * c.rawResidual + shrinkageB * muHat;
    // Morris (1983) variance correction
    const morrisVar = Math.max(
      0,
      (1 - shrinkageB) * s2 + shrinkageB * shrinkageB * varMuHat,
    );
    const posteriorSd = Math.sqrt(morrisVar);
    const ciLow = shrunkEstimate - Z_95_TWO_SIDED * posteriorSd;
    const ciHigh = shrunkEstimate + Z_95_TWO_SIDED * posteriorSd;

    const relativeDelta = shrunkEstimate - muHat;
    const probAboveBaseline =
      posteriorSd > MIN_VARIANCE
        ? normalCdf(relativeDelta / posteriorSd)
        : relativeDelta > 0
          ? 1
          : relativeDelta < 0
            ? 0
            : 0.5;

    const thresholdResidual30Elo = eloResidualThreshold(c.meanExpected, 30);
    const eloEquivalent = residualToEloDelta(relativeDelta, c.meanExpected);

    let status: StyleCategoryStat['status'] = 'neutral';
    if (probAboveBaseline >= 0.95 && relativeDelta >= thresholdResidual30Elo) {
      status = 'strength';
    } else if (probAboveBaseline <= 0.05 && -relativeDelta >= thresholdResidual30Elo) {
      status = 'weakness';
    }

    return {
      category: c.category,
      family: c.family,
      games: c.games,
      meanExpected: c.meanExpected,
      rawResidual: c.rawResidual,
      shrunkEstimate,
      relativeDelta,
      posteriorSd,
      ciLow,
      ciHigh,
      probAboveBaseline,
      eloEquivalent,
      thresholdResidual30Elo,
      status,
    };
  });

  return {
    overallTrend: {
      pooledResidual: muHat,
      ciLow: overallCiLow,
      ciHigh: overallCiHigh,
      eloDelta: overallEloDelta,
      status: overallStatus,
    },
    categories: stats,
  };
}

/**
 * Computes Advantage Capitalization (win% when maxAdvantageCp >= 500) and
 * Resourcefulness (draw/win% when minAdvantageCp <= -500).
 */
export function computeConversionMetrics(
  games: ConversionGameInput[],
): PlayerProfile['conversion'] {
  const winningGames = games.filter(
    (g) => g.maxAdvantageCp !== null && g.maxAdvantageCp >= 500,
  );
  const wins = winningGames.filter((g) => g.result >= 0.99).length;

  const worseGames = games.filter(
    (g) => g.minAdvantageCp !== null && g.minAdvantageCp <= -500,
  );
  const saved = worseGames.filter((g) => g.result >= 0.5).length;

  return {
    advantageCapitalization: {
      games: winningGames.length,
      wins,
      rate: winningGames.length > 0 ? wins / winningGames.length : null,
    },
    resourcefulness: {
      games: worseGames.length,
      saved,
      rate: worseGames.length > 0 ? saved / worseGames.length : null,
    },
  };
}

/**
 * F6 North-Star metric: staggered tag recurrence per 100 eligible positions.
 */
export function computeTagRecurrenceMetrics(
  mistakes: MistakeEventRecord[],
  trainedTagIds: Set<MistakeTagId> | MistakeTagId[],
  eligiblePositionsByTag: Partial<Record<MistakeTagId, number>>,
): TagRecurrenceStat[] {
  const trainedSet = trainedTagIds instanceof Set ? trainedTagIds : new Set(trainedTagIds);
  const counts = new Map<MistakeTagId, number>();

  for (const m of mistakes) {
    counts.set(m.tagId, (counts.get(m.tagId) ?? 0) + 1);
  }

  const allTags = new Set<MistakeTagId>([
    ...counts.keys(),
    ...trainedSet,
    ...(Object.keys(eligiblePositionsByTag) as MistakeTagId[]),
  ]);

  const result: TagRecurrenceStat[] = [];
  for (const tagId of allTags) {
    const mistakeCount = counts.get(tagId) ?? 0;
    const eligiblePositions = Math.max(0, eligiblePositionsByTag[tagId] ?? 0);
    const mistakesPer100Eligible =
      eligiblePositions > 0 ? (mistakeCount / eligiblePositions) * 100 : 0;

    result.push({
      tagId,
      trained: trainedSet.has(tagId),
      mistakesPer100Eligible,
      mistakeCount,
      eligiblePositions,
    });
  }

  return result.sort((a, b) => b.mistakesPer100Eligible - a.mistakesPer100Eligible);
}
