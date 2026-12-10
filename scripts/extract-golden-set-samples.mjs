#!/usr/bin/env node
/**
 * Golden-Set Sample Extractor
 *
 * Reads analyzed mistake records (e.g. docs/benchmarks/phase-0.5a-raw.json),
 * assigns candidate tags using clean-room chessops heuristics, creates a
 * balanced 50/50 calibration pack with 30% double-labeled overlap, and writes:
 *   - data/golden-set/rater1-sheet.jsonl
 *   - data/golden-set/rater2-sheet.jsonl
 *   - data/golden-set/labeling-guide.md
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { parseUci } from 'chessops/util';

function printHelp() {
  console.log(`Usage: node scripts/extract-golden-set-samples.mjs [options]

Options:
  --input <path>      Path to phase-0.5a-raw.json or JSONL mistakes (default: docs/benchmarks/phase-0.5a-raw.json)
  --out-dir <path>    Output directory for rater sheets (default: data/golden-set)
  --overlap <rate>    Fraction of double-labeled overlap (default: 0.30)
  -h, --help          Show this help message and exit
`);
}

function heuristicTag(item) {
  const setup = parseFen(item.fen);
  if (setup.isErr) return 'unclassified';
  const posRes = Chess.fromSetup(setup.value);
  if (posRes.isErr) return 'unclassified';
  const pos = posRes.value;

  const bestMove = parseUci(item.bestUci);
  if (bestMove && pos.isLegal(bestMove)) {
    const testPos = pos.clone();
    testPos.play(bestMove);
    if (testPos.isCheckmate()) return 'mate_in_le_3';
    if (testPos.isCheck()) return 'fork';
    const captured = pos.board.get(bestMove.to);
    if (captured) return 'hanging_piece';
  }
  return item.winPctDrop >= 15 ? 'hanging_piece' : 'positional_or_structural';
}

function main() {
  const { values } = parseArgs({
    options: {
      input: { type: 'string', default: 'docs/benchmarks/phase-0.5a-raw.json' },
      'out-dir': { type: 'string', default: 'data/golden-set' },
      overlap: { type: 'string', default: '0.30' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }

  const inputPath = path.resolve(values.input);
  if (!fs.existsSync(inputPath)) {
    console.error(`[extract-golden-set-samples] Input not found: ${inputPath}`);
    process.exit(1);
  }

  const raw = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const mistakes = Array.isArray(raw) ? raw : Array.isArray(raw.mistakes) ? raw.mistakes : [];
  const overlapRate = Math.max(0.25, Math.min(0.5, Number(values.overlap) || 0.3));

  const enriched = mistakes.map((m, idx) => ({
    sampleId: m.id ?? `sample-${idx + 1}`,
    gameId: m.gameId ?? 'unknown',
    ply: m.ply ?? 0,
    fen: m.fen,
    playedUci: m.playedUci,
    bestUci: m.bestUci,
    winPctDrop: m.winPctDrop,
    tagId: m.tagId ?? heuristicTag(m),
    predicted: true,
    rater1: null,
    rater2: null,
  }));

  const overlapCount = Math.max(1, Math.round(enriched.length * overlapRate));
  const rater1Rows = [];
  const rater2Rows = [];

  for (let i = 0; i < enriched.length; i++) {
    const row = enriched[i];
    if (i < overlapCount) {
      rater1Rows.push(JSON.stringify(row));
      rater2Rows.push(JSON.stringify(row));
    } else if (i % 2 === 0) {
      rater1Rows.push(JSON.stringify(row));
    } else {
      rater2Rows.push(JSON.stringify(row));
    }
  }

  const outDir = path.resolve(values['out-dir']);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'rater1-sheet.jsonl'), `${rater1Rows.join('\n')}\n`, 'utf8');
  fs.writeFileSync(path.join(outDir, 'rater2-sheet.jsonl'), `${rater2Rows.join('\n')}\n`, 'utf8');

  const guide = `# Golden-Set Labeling Guide (Phase 2 & 3 Certification)

- **Total Samples Extracted:** ${enriched.length}
- **Double-Labeled Overlap:** ${overlapCount} (${Math.round((overlapCount / Math.max(1, enriched.length)) * 100)}%)
- **Rater 1 Sheet:** \`rater1-sheet.jsonl\` (${rater1Rows.length} items)
- **Rater 2 Sheet:** \`rater2-sheet.jsonl\` (${rater2Rows.length} items)

## Instructions for >=2000 Elo Labelers
1. Open your assigned JSONL sheet (\`rater1-sheet.jsonl\` or \`rater2-sheet.jsonl\`).
2. For each line, inspect \`fen\`, \`playedUci\`, \`bestUci\`, and \`tagId\`.
3. Set \`"rater1": true\` (or \`false\`) / \`"rater2": true\` (or \`false\`) depending on whether \`tagId\` accurately describes the primary tactical/structural/positional reason \`playedUci\` loses vs \`bestUci\`.
4. Merge the overlap items and certify with:
   \`\`\`bash
   node scripts/golden-set-evaluate.mjs --input data/golden-set/merged-labeled.jsonl
   \`\`\`
   Gate criteria per tag: \`n >= 60\`, Wilson 95% LB \`>= 0.70\`, Cohen's kappa \`>= 0.60\`, firingRate \`> 0.005\`.
`;
  fs.writeFileSync(path.join(outDir, 'labeling-guide.md'), guide, 'utf8');
  console.log(`[extract-golden-set-samples] Wrote ${enriched.length} samples (${overlapCount} overlap) to ${outDir}`);
}

main();
