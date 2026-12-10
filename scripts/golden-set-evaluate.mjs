#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const MIN_SAMPLES = 60;
const MIN_WILSON_LB = 0.7;
const MIN_KAPPA = 0.6;
const MIN_FIRING_RATE = 0.005;

function printHelp() {
  console.log(`Golden-Set Tag Evaluator

Usage:
  node scripts/golden-set-evaluate.mjs --input <path.jsonl> [--total-positions <n>] [--json]
  node scripts/golden-set-evaluate.mjs --help

Input JSONL format (one record per line):
  {
    "tagId": "fork",
    "predicted": true,
    "rater1": true,
    "rater2": true
  }
  Optional fields: "consensus" (boolean; defaults to rater1 && rater2).

Gate criteria per tag:
  - total >= ${MIN_SAMPLES}
  - wilsonLowerBound(95%) >= ${MIN_WILSON_LB}
  - cohensKappa >= ${MIN_KAPPA}
  - firingRate > ${MIN_FIRING_RATE}
`);
}

function wilsonLowerBound(successes, total, z = 1.96) {
  if (total <= 0) return 0;
  const clamped = Math.max(0, Math.min(total, successes));
  const p = clamped / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = p + z2 / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total);
  return Math.max(0, (center - margin) / denom);
}

function cohensKappa(pairs) {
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
  const pe = ((tt + tf) / n) * ((tt + ft) / n) + ((ft + ff) / n) * ((tf + ff) / n);
  if (pe >= 1) return po === 1 ? 1 : 0;
  return (po - pe) / (1 - pe);
}

function gwetsAc1(pairs) {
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
  const pi = 0.5 * ((tt + tf) / n + (tt + ft) / n);
  const pe = 2 * pi * (1 - pi);
  if (pe >= 1) return po === 1 ? 1 : 0;
  return (po - pe) / (1 - pe);
}

function evaluateTagGate({ successes, total, pairs, firingRate }) {
  const wilsonLb = wilsonLowerBound(successes, total);
  const kappa = cohensKappa(pairs);
  const ac1 = gwetsAc1(pairs);
  const reasons = [];
  if (total < MIN_SAMPLES) reasons.push(`total ${total} < ${MIN_SAMPLES}`);
  if (wilsonLb < MIN_WILSON_LB) reasons.push(`wilsonLb ${wilsonLb.toFixed(3)} < ${MIN_WILSON_LB}`);
  if (kappa < MIN_KAPPA) reasons.push(`kappa ${kappa.toFixed(3)} < ${MIN_KAPPA}`);
  if (!(firingRate > MIN_FIRING_RATE)) reasons.push(`firingRate ${firingRate.toFixed(4)} <= ${MIN_FIRING_RATE}`);
  return {
    passed: reasons.length === 0,
    total,
    precision: total > 0 ? successes / total : 0,
    wilsonLb,
    kappa,
    ac1,
    firingRate,
    reasons,
  };
}

function parseArgs(argv) {
  const args = { input: null, totalPositions: null, json: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--json') args.json = true;
    else if (arg === '--input' && argv[i + 1]) args.input = argv[++i];
    else if (arg === '--total-positions' && argv[i + 1]) args.totalPositions = Number(argv[++i]);
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    process.exit(0);
  }
  if (!args.input) {
    console.error('Error: --input <path.jsonl> is required. Run with --help for usage.');
    process.exit(1);
  }

  const resolved = path.resolve(process.cwd(), args.input);
  const raw = fs.readFileSync(resolved, 'utf8');
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const byTag = new Map();
  for (const line of lines) {
    const rec = JSON.parse(line);
    const tagId = String(rec.tagId || 'unknown');
    if (!byTag.has(tagId)) {
      byTag.set(tagId, { successes: 0, total: 0, fired: 0, pairs: [] });
    }
    const bucket = byTag.get(tagId);
    const r1 = Boolean(rec.rater1);
    const r2 = Boolean(rec.rater2);
    const predicted = rec.predicted !== undefined ? Boolean(rec.predicted) : true;
    const consensus = rec.consensus !== undefined ? Boolean(rec.consensus) : r1 && r2;

    bucket.pairs.push([r1, r2]);
    if (predicted) {
      bucket.fired++;
      bucket.total++;
      if (consensus) bucket.successes++;
    }
  }

  const denominator = args.totalPositions && args.totalPositions > 0 ? args.totalPositions : Math.max(1, lines.length);
  const results = {};
  let allPassed = true;

  for (const [tagId, bucket] of byTag.entries()) {
    const gate = evaluateTagGate({
      successes: bucket.successes,
      total: bucket.total,
      pairs: bucket.pairs,
      firingRate: bucket.fired / denominator,
    });
    results[tagId] = gate;
    if (!gate.passed) allPassed = false;
  }

  if (args.json) {
    console.log(JSON.stringify({ allPassed, results }, null, 2));
  } else {
    for (const [tagId, gate] of Object.entries(results)) {
      const status = gate.passed ? 'PASS' : 'FAIL';
      console.log(
        `[${status}] ${tagId}: n=${gate.total}, prec=${gate.precision.toFixed(3)}, wilsonLB=${gate.wilsonLb.toFixed(3)}, kappa=${gate.kappa.toFixed(3)}, ac1=${gate.ac1.toFixed(3)}, rate=${gate.firingRate.toFixed(4)}${gate.reasons.length ? ` (${gate.reasons.join('; ')})` : ''}`,
      );
    }
  }

  process.exit(allPassed ? 0 : 2);
}

main();
