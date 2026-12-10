export interface TagGateInput {
  successes: number;
  total: number;
  pairs: Array<[boolean, boolean]>;
  firingRate: number;
}

export interface TagGateResult {
  passed: boolean;
  total: number;
  precision: number;
  wilsonLb: number;
  kappa: number;
  ac1: number;
  firingRate: number;
  reasons: string[];
}

export const GOLDEN_SET_MIN_SAMPLES = 60;
export const GOLDEN_SET_MIN_WILSON_LB = 0.7;
export const GOLDEN_SET_MIN_KAPPA = 0.6;
export const GOLDEN_SET_MIN_FIRING_RATE = 0.005;
export const AUTO_DISABLE_MIN_SHOWN = 10;
export const AUTO_DISABLE_MIN_PRECISION = 0.7;

/**
 * Wilson score lower bound for a binomial proportion.
 * Default `z = 1.96` corresponds to a 95% confidence interval.
 */
export function wilsonLowerBound(successes: number, total: number, z = 1.96): number {
  if (total <= 0 || !Number.isFinite(total) || !Number.isFinite(successes)) {
    return 0;
  }
  const clampedSuccesses = Math.max(0, Math.min(total, successes));
  const p = clampedSuccesses / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = p + z2 / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total);
  return Math.max(0, (center - margin) / denom);
}

/**
 * Cohen's kappa (κ) for binary double-labeling pairs `[rater1, rater2]`.
 */
export function cohensKappa(pairs: Array<[boolean, boolean]>): number {
  const n = pairs.length;
  if (n === 0) return 0;

  let tt = 0;
  let tf = 0;
  let ft = 0;
  let ff = 0;

  for (const [a, b] of pairs) {
    if (a && b) tt++;
    else if (a && !b) tf++;
    else if (!a && b) ft++;
    else ff++;
  }

  const po = (tt + ff) / n;
  const p1Yes = (tt + tf) / n;
  const p2Yes = (tt + ft) / n;
  const p1No = (ft + ff) / n;
  const p2No = (tf + ff) / n;
  const pe = p1Yes * p2Yes + p1No * p2No;

  if (pe >= 1) {
    return po === 1 ? 1 : 0;
  }
  return (po - pe) / (1 - pe);
}

/**
 * Gwet's AC1 for binary double-labeling pairs `[rater1, rater2]`.
 * Resistant to the prevalence paradox when positive labels are rare.
 */
export function gwetsAc1(pairs: Array<[boolean, boolean]>): number {
  const n = pairs.length;
  if (n === 0) return 0;

  let tt = 0;
  let tf = 0;
  let ft = 0;
  let ff = 0;

  for (const [a, b] of pairs) {
    if (a && b) tt++;
    else if (a && !b) tf++;
    else if (!a && b) ft++;
    else ff++;
  }

  const po = (tt + ff) / n;
  const p1Yes = (tt + tf) / n;
  const p2Yes = (tt + ft) / n;
  const pi = 0.5 * (p1Yes + p2Yes);
  const pe = 2 * pi * (1 - pi);

  if (pe >= 1) {
    return po === 1 ? 1 : 0;
  }
  return (po - pe) / (1 - pe);
}

/**
 * Evaluates whether a tag passes the Golden-Set precision & agreement gate:
 * - `total >= 60`
 * - `wilsonLb >= 0.70`
 * - `kappa >= 0.60`
 * - `firingRate > 0.005`
 */
export function evaluateTagGate(stats: TagGateInput): TagGateResult {
  const precision = stats.total > 0 ? stats.successes / stats.total : 0;
  const wilsonLb = wilsonLowerBound(stats.successes, stats.total);
  const kappa = cohensKappa(stats.pairs);
  const ac1 = gwetsAc1(stats.pairs);
  const reasons: string[] = [];

  if (stats.total < GOLDEN_SET_MIN_SAMPLES) {
    reasons.push(`total ${stats.total} < ${GOLDEN_SET_MIN_SAMPLES}`);
  }
  if (wilsonLb < GOLDEN_SET_MIN_WILSON_LB) {
    reasons.push(`wilsonLb ${wilsonLb.toFixed(3)} < ${GOLDEN_SET_MIN_WILSON_LB}`);
  }
  if (kappa < GOLDEN_SET_MIN_KAPPA) {
    reasons.push(`kappa ${kappa.toFixed(3)} < ${GOLDEN_SET_MIN_KAPPA}`);
  }
  if (!(stats.firingRate > GOLDEN_SET_MIN_FIRING_RATE)) {
    reasons.push(`firingRate ${stats.firingRate.toFixed(4)} <= ${GOLDEN_SET_MIN_FIRING_RATE}`);
  }

  return {
    passed: reasons.length === 0,
    total: stats.total,
    precision,
    wilsonLb,
    kappa,
    ac1,
    firingRate: stats.firingRate,
    reasons,
  };
}

/**
 * Live auto-disable rule:
 * Disables a tag if `totalShown >= 10` and live precision `(totalShown - flaggedWrong) / totalShown < 0.70`.
 */
export function isTagAutoDisabled(totalShown: number, flaggedWrong: number): boolean {
  if (totalShown < AUTO_DISABLE_MIN_SHOWN) {
    return false;
  }
  const safeFlagged = Math.max(0, Math.min(totalShown, flaggedWrong));
  const livePrecision = (totalShown - safeFlagged) / totalShown;
  return livePrecision < AUTO_DISABLE_MIN_PRECISION;
}
