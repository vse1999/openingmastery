import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeFenKey, stableHash } from '../src/shared/hash';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Offline pipeline scripts', () => {
  it('build-tier0-book.mjs shards by stableHash prefix, filters depth >= 18, and emits Tier0EvalEntry format', () => {
    const dir = makeTempDir('tier0-test-');
    const inputPath = path.join(dir, 'evals.ndjson');
    const outDir = path.join(dir, 'out');

    const startFen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const lowDepthFen = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';

    const lines = [
      JSON.stringify({
        fen: startFen,
        evals: [
          { depth: 15, pvs: [{ cp: 15, line: 'e7e5' }] },
          { depth: 22, pvs: [{ cp: 24, line: 'c7c5 g1f3' }] },
        ],
      }),
      JSON.stringify({
        fen: lowDepthFen,
        evals: [{ depth: 12, pvs: [{ cp: 20, line: 'd7d5' }] }],
      }),
    ];
    fs.writeFileSync(inputPath, `${lines.join('\n')}\n`, 'utf8');

    execFileSync(
      process.execPath,
      ['scripts/build-tier0-book.mjs', '--input', inputPath, '--out-dir', outDir],
      { cwd: process.cwd(), stdio: 'pipe' },
    );

    const fenKey = normalizeFenKey(startFen);
    const expectedPrefix = stableHash(fenKey).slice(0, 2);
    const shardPath = path.join(outDir, `${expectedPrefix}.json`);
    expect(fs.existsSync(shardPath)).toBe(true);

    const shard = JSON.parse(fs.readFileSync(shardPath, 'utf8')) as Record<
      string,
      { fenKey: string; cp: number | null; mate: number | null; depth: number; source: string }
    >;
    expect(shard[fenKey]).toEqual({
      fenKey,
      cp: 24,
      mate: null,
      depth: 22,
      source: 'lichess_db_eval',
    });

    const lowKey = normalizeFenKey(lowDepthFen);
    const lowPrefix = stableHash(lowKey).slice(0, 2);
    if (fs.existsSync(path.join(outDir, `${lowPrefix}.json`))) {
      const lowShard = JSON.parse(
        fs.readFileSync(path.join(outDir, `${lowPrefix}.json`), 'utf8'),
      ) as Record<string, unknown>;
      expect(lowShard[lowKey]).toBeUndefined();
    }
  });

  it('golden-set-evaluate.mjs returns exit 0 on passing tag and exit 2 on failing tag', () => {
    const dir = makeTempDir('golden-test-');
    const passFile = path.join(dir, 'pass.jsonl');
    const failFile = path.join(dir, 'fail.jsonl');

    const passRows = Array.from({ length: 65 }, (_, i) =>
      JSON.stringify({
        tagId: 'fork',
        predicted: true,
        rater1: i < 58,
        rater2: i < 57,
      }),
    );
    fs.writeFileSync(passFile, `${passRows.join('\n')}\n`, 'utf8');

    const passOut = execFileSync(
      process.execPath,
      ['scripts/golden-set-evaluate.mjs', '--input', passFile, '--json'],
      { cwd: process.cwd(), encoding: 'utf8' },
    );
    const passJson = JSON.parse(passOut) as {
      allPassed: boolean;
      results: Record<string, { passed: boolean; total: number }>;
    };
    expect(passJson.allPassed).toBe(true);
    expect(passJson.results.fork?.passed).toBe(true);
    expect(passJson.results.fork?.total).toBe(65);

    const failRows = Array.from({ length: 10 }, () =>
      JSON.stringify({ tagId: 'pin', predicted: true, rater1: true, rater2: false }),
    );
    fs.writeFileSync(failFile, `${failRows.join('\n')}\n`, 'utf8');

    let exitCode = 0;
    try {
      execFileSync(
        process.execPath,
        ['scripts/golden-set-evaluate.mjs', '--input', failFile, '--json'],
        { cwd: process.cwd(), stdio: 'pipe' },
      );
    } catch (err) {
      exitCode = (err as { status?: number }).status ?? 1;
    }
    expect(exitCode).toBe(2);
  });

  it('phase-0.5b-study.mjs processes PGN games and outputs OpeningFeatureGraph + DiD report', () => {
    const dir = makeTempDir('study-test-');
    const pgnPath = path.join(dir, 'sample.pgn');
    const outGraph = path.join(dir, 'graph.json');
    const outReport = path.join(dir, 'report.json');

    const pgn = `[Event "Test"]
[White "Alice"]
[Black "Bob"]
[WhiteElo "1500"]
[BlackElo "1520"]
[ECO "C50"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. O-O Nf6 5. d3 O-O 1-0
`;
    fs.writeFileSync(pgnPath, pgn, 'utf8');

    execFileSync(
      process.execPath,
      [
        'scripts/phase-0.5b-study.mjs',
        '--input',
        pgnPath,
        '--sample-size',
        '10',
        '--out-graph',
        outGraph,
        '--out-report',
        outReport,
      ],
      { cwd: process.cwd(), stdio: 'pipe' },
    );

    const graph = JSON.parse(fs.readFileSync(outGraph, 'utf8')) as {
      validated: boolean;
      sampleSize: number;
      nodes: Array<{ eco: string }>;
    };
    expect(graph.validated).toBe(false);
    expect(graph.sampleSize).toBe(1);
    expect(graph.nodes[0]?.eco).toBe('C50');
  });
});
