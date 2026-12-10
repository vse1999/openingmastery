#!/usr/bin/env node
/**
 * Build Tier 0 Opening Eval Book
 *
 * Reads Lichess eval NDJSON entries, enforces depth >= 18 (TIER0_MIN_DEPTH),
 * shards entries by 64-bit FNV-1a FEN hash prefix (matching src/shared/hash.ts
 * and src/worker/routes/scanner.ts GET /book-evals), and enforces a strict
 * <= 200 MB total compressed size cap across all shards.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { parseArgs } from 'node:util';
import zlib from 'node:zlib';

const TIER0_MIN_DEPTH = 18;
const MAX_TOTAL_COMPRESSED_BYTES = 200 * 1024 * 1024; // 200 MB hard cap

function printHelp() {
  console.log(`Usage: node scripts/build-tier0-book.mjs [options]

Options:
  --input <path>        Path to Lichess eval NDJSON file (required to build)
  --out-dir <path>      Output directory for FEN-prefix shards (default: dist/tier0-book)
  --min-depth <n>       Minimum search depth (enforced >= 18, default: 18)
  --max-mb <n>          Maximum total compressed book size in MB (enforced <= 200, default: 200)
  --prefix-len <n>      Hex prefix length for FEN hash sharding (default: 2)
  -h, --help            Show this help message and exit
`);
}

function normalizeFenKey(fen) {
  const parts = String(fen).trim().split(/\s+/);
  return parts.slice(0, 4).join(' ');
}

/**
 * Exact 64-bit FNV-1a style hash matching src/shared/hash.ts stableHash().
 */
function stableHash(input) {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function fenShardPrefix(fenKey, prefixLen) {
  return stableHash(fenKey).slice(0, prefixLen);
}

function pickBestEval(record) {
  if (!Array.isArray(record.evals) || record.evals.length === 0) {
    return null;
  }
  let best = null;
  for (const ev of record.evals) {
    if (typeof ev.depth !== 'number' || ev.depth < TIER0_MIN_DEPTH) continue;
    if (!best || ev.depth > best.depth) {
      best = ev;
    }
  }
  return best;
}

async function main() {
  const { values } = parseArgs({
    options: {
      input: { type: 'string', default: '' },
      'out-dir': { type: 'string', default: 'dist/tier0-book' },
      'min-depth': { type: 'string', default: String(TIER0_MIN_DEPTH) },
      'max-mb': { type: 'string', default: '200' },
      'prefix-len': { type: 'string', default: '2' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }

  const minDepth = Number(values['min-depth']);
  const maxMb = Number(values['max-mb']);
  const prefixLen = Number(values['prefix-len']);

  if (!Number.isFinite(minDepth) || minDepth < TIER0_MIN_DEPTH) {
    console.error(`[build-tier0-book] --min-depth must be >= ${TIER0_MIN_DEPTH} (got ${values['min-depth']})`);
    process.exit(1);
  }

  const maxBytes = maxMb * 1024 * 1024;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0 || maxBytes > MAX_TOTAL_COMPRESSED_BYTES) {
    console.error(`[build-tier0-book] --max-mb must be in (0, 200] (got ${values['max-mb']})`);
    process.exit(1);
  }

  if (!Number.isInteger(prefixLen) || prefixLen < 1 || prefixLen > 4) {
    console.error(`[build-tier0-book] --prefix-len must be an integer between 1 and 4 (got ${values['prefix-len']})`);
    process.exit(1);
  }

  if (!values.input) {
    console.error('[build-tier0-book] Missing required --input <path>. Run with --help for usage.');
    process.exit(1);
  }

  const inputPath = path.resolve(values.input);
  if (!fs.existsSync(inputPath)) {
    console.error(`[build-tier0-book] Input file not found: ${inputPath}`);
    process.exit(1);
  }

  const outDir = path.resolve(values['out-dir']);
  fs.mkdirSync(outDir, { recursive: true });

  const shards = new Map();
  let totalRead = 0;
  let totalKept = 0;

  const rl = readline.createInterface({
    input: fs.createReadStream(inputPath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    totalRead += 1;

    let record;
    try {
      record = JSON.parse(trimmed);
    } catch {
      continue;
    }

    if (!record.fen) continue;
    const best = pickBestEval(record);
    if (!best || best.depth < minDepth) continue;

    const topPv = Array.isArray(best.pvs) ? best.pvs[0] : null;
    if (!topPv) continue;

    const fenKey = normalizeFenKey(record.fen);
    const prefix = fenShardPrefix(fenKey, prefixLen);
    if (!shards.has(prefix)) {
      shards.set(prefix, {});
    }
    shards.get(prefix)[fenKey] = {
      fenKey,
      cp: typeof topPv.cp === 'number' ? topPv.cp : null,
      mate: typeof topPv.mate === 'number' ? topPv.mate : null,
      depth: best.depth,
      source: 'lichess_db_eval',
    };
    totalKept += 1;
  }

  let totalCompressedBytes = 0;
  const manifestShards = {};

  for (const [prefix, entries] of [...shards.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const jsonStr = JSON.stringify(entries);
    const compressed = zlib.gzipSync(Buffer.from(jsonStr, 'utf8'), { level: 9 });
    if (totalCompressedBytes + compressed.length > maxBytes) {
      console.warn(
        `[build-tier0-book] Reached ${maxMb} MB compressed cap (${totalCompressedBytes} bytes); stopping shard emission.`,
      );
      break;
    }
    const shardName = `${prefix}.json`;
    fs.writeFileSync(path.join(outDir, shardName), jsonStr, 'utf8');
    totalCompressedBytes += compressed.length;
    manifestShards[prefix] = {
      file: shardName,
      entries: Object.keys(entries).length,
      compressedBytes: compressed.length,
    };
  }

  const manifest = {
    version: 'tier0-v1',
    generatedAt: new Date().toISOString(),
    minDepth,
    maxCompressedBytes: maxBytes,
    totalCompressedBytes,
    prefixLen,
    totalRead,
    totalKept,
    shardCount: Object.keys(manifestShards).length,
    shards: manifestShards,
  };

  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log(
    `[build-tier0-book] Wrote ${manifest.shardCount} shards (${totalCompressedBytes} compressed bytes, depth >= ${minDepth}) to ${outDir}`,
  );
}

main().catch((err) => {
  console.error('[build-tier0-book] Fatal error:', err);
  process.exit(1);
});
