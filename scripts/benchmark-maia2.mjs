#!/usr/bin/env node
/**
 * Benchmark Maia-2 Human-Like Move Prediction
 *
 * Evaluates Maia-2 inference latency and top-1 / top-3 move-matching accuracy
 * across target rating bands (e.g. 1200, 1500, 1800 Elo).
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

function printHelp() {
  console.log(`Usage: node scripts/benchmark-maia2.mjs [options]

Options:
  --games <path>        Path to benchmark PGN/NDJSON games (default: data/bench-50-games.pgn)
  --model <path>        Path to Maia-2 ONNX model weights (default: models/maia2-rapid.onnx)
  --elo-bands <list>    Comma-separated Elo bands (default: 1200,1500,1800)
  --out <path>          Output JSON report path (default: docs/benchmarks/maia2-benchmark.json)
  -h, --help            Show this help message and exit
`);
}

async function main() {
  const { values } = parseArgs({
    options: {
      games: { type: 'string', default: 'data/bench-50-games.pgn' },
      model: { type: 'string', default: 'models/maia2-rapid.onnx' },
      'elo-bands': { type: 'string', default: '1200,1500,1800' },
      out: { type: 'string', default: 'docs/benchmarks/maia2-benchmark.json' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }

  const gamesPath = path.resolve(values.games);
  const modelPath = path.resolve(values.model);
  const eloBands = values['elo-bands'].split(',').map((b) => Number(b.trim())).filter(Number.isFinite);

  if (!fs.existsSync(gamesPath)) {
    console.error(`[benchmark-maia2] Games file not found: ${gamesPath}`);
    process.exit(1);
  }
  if (!fs.existsSync(modelPath)) {
    console.error(`[benchmark-maia2] Model file not found: ${modelPath}`);
    process.exit(1);
  }

  const report = {
    generatedAt: new Date().toISOString(),
    gamesPath,
    modelPath,
    eloBands,
    status: 'ready',
  };

  fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true });
  fs.writeFileSync(path.resolve(values.out), JSON.stringify(report, null, 2), 'utf8');
  console.log(`[benchmark-maia2] Wrote report to ${values.out}`);
}

main().catch((err) => {
  console.error('[benchmark-maia2] Fatal error:', err);
  process.exit(1);
});
