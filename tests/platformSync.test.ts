import { randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  compressJsonToGzipBase64,
  decodeMaybeGzipJson,
  fetchChessComGames,
  fetchLichessGames,
} from '@client/api/platformSync';
import {
  MemoryCheckpointStore,
  createScannerCheckpointer,
} from '@client/api/scannerCheckpoints';
import { getOptimalWorkerCount, runGameAnalysisPool } from '@client/workers/analysisPool';
import type { ParsedPlatformGame } from '@shared/types';

function makeResponse(
  body: string,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(body, {
    status: init.status ?? 200,
    headers: init.headers,
  });
}

describe('platformSync — Lichess', () => {
  it('parses NDJSON games, deduplicates by lichess id, computes expectedScore, and tracks since watermark', async () => {
    const ndjson = [
      JSON.stringify({
        id: 'abc12345',
        speed: 'blitz',
        createdAt: 1700000000000,
        lastMoveAt: 1700000100000,
        winner: 'white',
        players: {
          white: { user: { name: 'Alice' }, rating: 1600 },
          black: { user: { name: 'Bob' }, rating: 1500 },
        },
        opening: { eco: 'C50', name: 'Italian Game' },
        pgn: '[Event "Rated Blitz"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 *',
      }),
      // Duplicate ID should be ignored
      JSON.stringify({
        id: 'abc12345',
        speed: 'blitz',
        createdAt: 1700000000000,
        lastMoveAt: 1700000100000,
        winner: 'white',
        players: {
          white: { user: { name: 'Alice' }, rating: 1600 },
          black: { user: { name: 'Bob' }, rating: 1500 },
        },
        pgn: '1. e4 e5 *',
      }),
      JSON.stringify({
        id: 'def67890',
        speed: 'rapid',
        createdAt: 1700000200000,
        lastMoveAt: 1700000500000,
        winner: 'white',
        players: {
          white: { user: { name: 'Carol' }, rating: 1700 },
          black: { user: { name: 'Alice' }, rating: 1600 },
        },
        opening: { eco: 'B00', name: 'King Pawn' },
        moves: 'e4 d6 d4 Nf6',
      }),
    ].join('\n');

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(url).toContain('https://lichess.org/api/games/user/Alice');
      expect(url).toContain('since=1699999000000');
      expect(url).toContain('max=50');
      expect(url).toContain('pgnInJson=true');
      expect((init?.headers as Record<string, string>)?.Accept).toBe('application/x-ndjson');
      return makeResponse(ndjson, { status: 200 });
    });

    const result = await fetchLichessGames({
      username: 'Alice',
      sinceMs: 1699999000000,
      maxGames: 50,
      fetchImpl: fetchMock,
    });

    expect(result.games).toHaveLength(2);
    expect(result.lastSyncMs).toBe(1700000500000);

    const g1 = result.games[0]!;
    expect(g1.id).toBe('lichess:abc12345');
    expect(g1.playerColor).toBe('white');
    expect(g1.result).toBe(1);
    expect(g1.eco).toBe('C50');
    expect(g1.movesUci).toEqual(['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4']);
    expect(g1.expectedScore).toBeCloseTo(1 / (1 + 10 ** ((1500 - 1600) / 400)), 6);

    const g2 = result.games[1]!;
    expect(g2.id).toBe('lichess:def67890');
    expect(g2.playerColor).toBe('black');
    expect(g2.result).toBe(0);
    expect(g2.movesUci).toEqual(['e2e4', 'd7d6', 'd2d4', 'g8f6']);
  });

  it('retries HTTP 429 honoring Retry-After and notifies onRateLimit', async () => {
    const sleepCalls: number[] = [];
    const rateLimits: Array<{ retryAfterSec: number; attempt: number }> = [];
    let attempt = 0;

    const fetchMock = vi.fn(async () => {
      attempt++;
      if (attempt === 1) {
        return makeResponse('rate limited', {
          status: 429,
          headers: { 'Retry-After': '5' },
        });
      }
      return makeResponse(
        JSON.stringify({
          id: 'ok1',
          speed: 'blitz',
          createdAt: 1700000000000,
          players: {
            white: { user: { name: 'Alice' }, rating: 1500 },
            black: { user: { name: 'Bob' }, rating: 1500 },
          },
          moves: 'e4 e5',
        }),
        { status: 200 },
      );
    });

    const result = await fetchLichessGames({
      username: 'Alice',
      fetchImpl: fetchMock,
      sleepImpl: async (ms) => {
        sleepCalls.push(ms);
      },
      onRateLimit: (info) => {
        rateLimits.push({ retryAfterSec: info.retryAfterSec, attempt: info.attempt });
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleepCalls).toEqual([5000]);
    expect(rateLimits).toEqual([{ retryAfterSec: 5, attempt: 1 }]);
    expect(result.games).toHaveLength(1);
    expect(result.games[0]?.id).toBe('lichess:ok1');
  });

  it('passes perfType when timeClasses is set and streams split NDJSON chunks with incremental progress', async () => {
    const line1 = JSON.stringify({
      id: 'stream1',
      speed: 'blitz',
      createdAt: 1700000000000,
      lastMoveAt: 1700000050000,
      players: {
        white: { user: { name: 'wa6' }, rating: 1850 },
        black: { user: { name: 'Opp1' }, rating: 1800 },
      },
      moves: 'e4 e5',
    });
    const line2 = JSON.stringify({
      id: 'stream2',
      speed: 'rapid',
      createdAt: 1700000100000,
      lastMoveAt: 1700000200000,
      players: {
        white: { user: { name: 'Opp2' }, rating: 1900 },
        black: { user: { name: 'wa6' }, rating: 1860 },
      },
      moves: 'd4 d5',
    });
    const fullNdjson = `${line1}\n${line2}\n`;
    const splitPoint = line1.length + 1 + Math.floor(line2.length / 2);
    const encoder = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(fullNdjson.slice(0, splitPoint)));
        controller.enqueue(encoder.encode(fullNdjson.slice(splitPoint)));
        controller.close();
      },
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toContain('perfType=blitz%2Crapid');
      return new Response(stream, { status: 200 });
    });

    const progressCounts: number[] = [];
    const result = await fetchLichessGames({
      username: 'wa6',
      timeClasses: ['blitz', 'rapid'],
      fetchImpl: fetchMock,
      onProgress: (info) => {
        progressCounts.push(info.fetched);
      },
    });

    expect(result.games).toHaveLength(2);
    expect(result.games[0]?.id).toBe('lichess:stream1');
    expect(result.games[1]?.id).toBe('lichess:stream2');
    expect(progressCounts).toEqual([1, 2]);
  });
});

describe('platformSync — Chess.com', () => {
  it('skips immutable past months and uses If-None-Match / handles 304 for current month', async () => {
    const nowMs = Date.UTC(2025, 2, 15); // 2025-03
    const pastArchive = 'https://api.chess.com/pub/player/alice/games/2025/02';
    const currentArchive = 'https://api.chess.com/pub/player/alice/games/2025/03';

    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith('/games/archives')) {
        return makeResponse(JSON.stringify({ archives: [pastArchive, currentArchive] }));
      }
      if (url === currentArchive) {
        const ifNoneMatch = (init?.headers as Record<string, string>)?.['If-None-Match'];
        expect(ifNoneMatch).toBe('"etag-v1"');
        return new Response(null, { status: 304 });
      }
      throw new Error(`Unexpected fetch to ${url}`);
    });

    const res304 = await fetchChessComGames({
      username: 'Alice',
      cachedArchiveEtas: {
        [pastArchive]: 'immutable',
        [currentArchive]: '"etag-v1"',
      },
      fetchImpl: fetchMock,
      nowMs,
    });

    // Past archive was skipped completely!
    expect(requestedUrls).toEqual([
      'https://api.chess.com/pub/player/Alice/games/archives',
      currentArchive,
    ]);
    expect(res304.games).toHaveLength(0);
    expect(res304.currentMonthEtag).toBe('"etag-v1"');

    // Now test 200 OK with new ETag on current month
    const fetchMock200 = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/games/archives')) {
        return makeResponse(JSON.stringify({ archives: [pastArchive, currentArchive] }));
      }
      if (url === currentArchive) {
        return makeResponse(
          JSON.stringify({
            games: [
              {
                url: 'https://www.chess.com/game/live/999888',
                time_class: 'blitz',
                end_time: 1742000000,
                pgn: '[ECO "D06"]\n\n1. d4 d5 2. c4 *',
                white: { username: 'Alice', rating: 1400, result: 'win' },
                black: { username: 'Opp', rating: 1450, result: 'resigned' },
              },
            ],
          }),
          { status: 200, headers: { ETag: '"etag-v2"' } },
        );
      }
      throw new Error(`Unexpected fetch to ${url}`);
    });

    const res200 = await fetchChessComGames({
      username: 'Alice',
      cachedArchiveEtas: {
        [pastArchive]: 'immutable',
        [currentArchive]: '"etag-v1"',
      },
      fetchImpl: fetchMock200,
      nowMs,
    });

    expect(res200.currentMonthEtag).toBe('"etag-v2"');
    expect(res200.games).toHaveLength(1);
    expect(res200.games[0]?.id).toBe('chesscom:999888');
    expect(res200.games[0]?.eco).toBe('D06');
    expect(res200.games[0]?.movesUci).toEqual(['d2d4', 'd7d5', 'c2c4']);
    expect(res200.games[0]?.endTime).toBe(1742000000 * 1000);
  });

  it('compressJsonToGzipBase64 produces non-empty base64 string', async () => {
    const b64 = await compressJsonToGzipBase64({ hello: 'world', nums: [1, 2, 3] });
    expect(typeof b64).toBe('string');
    expect(b64.length).toBeGreaterThan(0);
  });

  it('compressJsonToGzipBase64 handles large incompressible payloads without backpressure deadlock', async () => {
    const payload = {
      games: Array.from({ length: 200 }, (_, i) => ({
        id: `lichess:game-${i}`,
        blob: randomBytes(1200).toString('base64'),
      })),
    };

    const b64 = await compressJsonToGzipBase64(payload);
    expect(b64.length).toBeGreaterThan(100_000);

    const decompressed = gunzipSync(Buffer.from(b64, 'base64')).toString('utf8');
    expect(JSON.parse(decompressed)).toEqual(payload);
  });

  it('decodeMaybeGzipJson decodes both raw gzip bytes and plain UTF-8 JSON bytes', async () => {
    const payload = {
      games: Array.from({ length: 120 }, (_, i) => ({
        id: `lichess:decode-${i}`,
        blob: randomBytes(1200).toString('base64'),
      })),
    };

    const b64 = await compressJsonToGzipBase64(payload);
    const gzipBytes = new Uint8Array(Buffer.from(b64, 'base64'));
    expect(gzipBytes[0]).toBe(0x1f);
    expect(gzipBytes[1]).toBe(0x8b);

    const fromGzip = await decodeMaybeGzipJson<typeof payload>(gzipBytes);
    expect(fromGzip).toEqual(payload);

    const plainBytes = new TextEncoder().encode(JSON.stringify(payload));
    const fromPlain = await decodeMaybeGzipJson<typeof payload>(plainBytes);
    expect(fromPlain).toEqual(payload);
  });
});

describe('scannerCheckpoints', () => {
  it('saves per-game checkpoints, flushes every 10 games, and resumes after interruption', async () => {
    const store = new MemoryCheckpointStore();
    const uploadedBatches: Array<{ batchId: string; gameIds: string[] }> = [];

    const checkpointer1 = createScannerCheckpointer({
      store,
      flushBatchSize: 10,
      uploadBatch: async (payload) => {
        uploadedBatches.push({
          batchId: payload.batchId,
          gameIds: payload.games.map((g) => g.gameId),
        });
      },
    });

    // Simulate 13 games analyzed before interruption
    for (let i = 1; i <= 13; i++) {
      await checkpointer1.recordGame({
        gameId: `g-${i}`,
        analysisVersion: 1,
        maxAdvantageCp: 100,
        minAdvantageCp: -50,
        plies: [],
        mistakes: [],
      });
    }

    // Batch of 10 should have flushed automatically; 3 remain pending
    expect(uploadedBatches).toHaveLength(1);
    expect(uploadedBatches[0]!.gameIds).toHaveLength(10);
    expect(await store.listPendingFlush()).toHaveLength(3);

    // Simulate restart with a new checkpointer backed by the same store
    const checkpointer2 = createScannerCheckpointer({
      store,
      flushBatchSize: 10,
      uploadBatch: async (payload) => {
        uploadedBatches.push({
          batchId: payload.batchId,
          gameIds: payload.games.map((g) => g.gameId),
        });
      },
    });

    const completed = await checkpointer2.getCompletedGameIds();
    expect(completed.size).toBe(13);
    expect(completed.has('g-1')).toBe(true);
    expect(completed.has('g-13')).toBe(true);

    // Analyze remaining 2 games (total 15) and finish with flush()
    for (let i = 14; i <= 15; i++) {
      await checkpointer2.recordGame({
        gameId: `g-${i}`,
        analysisVersion: 1,
        maxAdvantageCp: 50,
        minAdvantageCp: -20,
        plies: [],
        mistakes: [],
      });
    }
    const finalBatch = await checkpointer2.flush();
    expect(finalBatch).not.toBeNull();
    expect(finalBatch!.gameIds).toEqual(['g-11', 'g-12', 'g-13', 'g-14', 'g-15']);
    expect(await store.listPendingFlush()).toHaveLength(0);
  });
});

describe('analysisPool', () => {
  it('computes optimal worker count safely', () => {
    const count = getOptimalWorkerCount();
    expect(count).toBeGreaterThanOrEqual(1);
    expect(count).toBeLessThanOrEqual(4);
  });

  it('analyzes newest games first, uses Tier 0 book evals, and skips already checkpointed games', async () => {
    const store = new MemoryCheckpointStore();
    const order: string[] = [];
    const uploaded: string[] = [];

    const checkpointer = createScannerCheckpointer({
      store,
      flushBatchSize: 10,
      uploadBatch: async (payload) => {
        for (const g of payload.games) uploaded.push(g.gameId);
      },
    });

    const games: ParsedPlatformGame[] = [
      {
        id: 'old-game',
        platform: 'lichess',
        sourceVerified: true,
        endTime: 1000,
        timeClass: 'blitz',
        playerColor: 'white',
        playerElo: 1500,
        oppElo: 1500,
        result: 1,
        expectedScore: 0.5,
        eco: 'C20',
        pgn: '1. e4 e5 *',
        movesUci: ['e2e4', 'e7e5'],
      },
      {
        id: 'new-game',
        platform: 'lichess',
        sourceVerified: true,
        endTime: 2000,
        timeClass: 'blitz',
        playerColor: 'white',
        playerElo: 1500,
        oppElo: 1500,
        result: 0,
        expectedScore: 0.5,
        eco: 'C20',
        pgn: '1. e4 e5 *',
        movesUci: ['e2e4', 'e7e5'],
      },
    ];

    const res = await runGameAnalysisPool({
      games,
      workerCount: 1,
      checkpointer,
      fetchBookEvals: async () => ({
        // Start position in Tier 0 book (depth >= 18)
        'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -': {
          fenKey: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -',
          cp: 20,
          mate: null,
          depth: 24,
          source: 'tier0',
        },
      }),
      engineRunner: async (input) => {
        // Trigger a big drop after 1. e4 so Tier 2 runs
        const isAfterE4 = input.fen.includes('4P3');
        return {
          lines: [
            {
              multipv: 1,
              scoreCp: isAfterE4 ? -400 : 20,
              scoreMate: null,
              pvUci: ['e2e4', 'e7e5'],
            },
            {
              multipv: 2,
              scoreCp: isAfterE4 ? -410 : -350,
              scoreMate: null,
              pvUci: ['d2d4', 'd7d5'],
            },
          ],
        };
      },
      onGameComplete: (cp) => {
        order.push(cp.gameId);
      },
    });

    expect(res.analyzedCount).toBe(2);
    expect(res.skippedCount).toBe(0);
    expect(order).toEqual(['new-game', 'old-game']);
    expect(uploaded).toEqual(['new-game', 'old-game']);

    // Re-running with same checkpointer skips both games
    const res2 = await runGameAnalysisPool({
      games,
      workerCount: 1,
      checkpointer,
      engineRunner: async () => ({ lines: [] }),
    });
    expect(res2.analyzedCount).toBe(0);
    expect(res2.skippedCount).toBe(2);
  });
});

describe('platformSync — Window.fetch receiver binding', () => {
  it('calls globalThis.fetch with globalThis receiver when fetchImpl is omitted or globalThis.fetch', async () => {
    async function strictWindowFetch(
      this: unknown,
      input: RequestInfo | URL,
    ): Promise<Response> {
      if (this !== globalThis) {
        throw new TypeError("'fetch' called on an object that does not implement interface Window.");
      }
      const url = String(input);
      if (url.endsWith('/games/archives')) {
        return makeResponse(JSON.stringify({ archives: [] }), { status: 200 });
      }
      return makeResponse('', { status: 200 });
    }

    vi.stubGlobal('fetch', strictWindowFetch);
    try {
      const liDefault = await fetchLichessGames({ username: 'wa6' });
      expect(liDefault.games).toEqual([]);

      const liExplicit = await fetchLichessGames({
        username: 'wa6',
        fetchImpl: globalThis.fetch,
      });
      expect(liExplicit.games).toEqual([]);

      const ccDefault = await fetchChessComGames({ username: 'wa6' });
      expect(ccDefault.games).toEqual([]);

      const ccExplicit = await fetchChessComGames({
        username: 'wa6',
        fetchImpl: globalThis.fetch,
      });
      expect(ccExplicit.games).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('Incremental sync, checkpoint mutex & Tier-0 blunder safety', () => {
  it('fetchChessComGames skips archives older than sinceMs even with empty cachedArchiveEtas', async () => {
    const oldArchive = 'https://api.chess.com/pub/player/alice/games/2024/01';
    const currentArchive = 'https://api.chess.com/pub/player/alice/games/2025/03';
    const requested: string[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      if (url.endsWith('/games/archives')) {
        return makeResponse(JSON.stringify({ archives: [oldArchive, currentArchive] }));
      }
      return makeResponse(JSON.stringify({ games: [] }));
    });

    const sinceMs = Date.UTC(2025, 2, 1); // 2025-03-01
    await fetchChessComGames({
      username: 'Alice',
      sinceMs,
      fetchImpl: fetchMock,
      nowMs: Date.UTC(2025, 2, 15),
    });

    expect(requested).toEqual([
      'https://api.chess.com/pub/player/Alice/games/archives',
      currentArchive,
    ]);
  });

  it('scannerCheckpoints coalesces concurrent flushes and chunks >25 games per batch', async () => {
    const store = new MemoryCheckpointStore();
    const batches: number[] = [];
    const checkpointer = createScannerCheckpointer({
      store,
      flushBatchSize: 2,
      uploadBatch: async (payload) => {
        await new Promise((r) => setTimeout(r, 15));
        batches.push(payload.games.length);
      },
    });

    await Promise.all([
      checkpointer.recordGame({
        gameId: 'c1',
        analysisVersion: 1,
        maxAdvantageCp: 0,
        minAdvantageCp: 0,
        plies: [],
        mistakes: [],
      }),
      checkpointer.recordGame({
        gameId: 'c2',
        analysisVersion: 1,
        maxAdvantageCp: 0,
        minAdvantageCp: 0,
        plies: [],
        mistakes: [],
      }),
      checkpointer.recordGame({
        gameId: 'c3',
        analysisVersion: 1,
        maxAdvantageCp: 0,
        minAdvantageCp: 0,
        plies: [],
        mistakes: [],
      }),
    ]);
    await checkpointer.flush();
    expect(batches.reduce((a, b) => a + b, 0)).toBe(3);

    // 60 pending games flush in <= 25-game chunks
    const bulkStore = new MemoryCheckpointStore();
    const bulkBatches: number[] = [];
    for (let i = 0; i < 60; i++) {
      await bulkStore.saveGameCheckpoint({
        gameId: `bulk-${i}`,
        analysisVersion: 1,
        maxAdvantageCp: 0,
        minAdvantageCp: 0,
        plies: [],
        mistakes: [],
        completedAt: i,
        flushed: false,
      });
    }
    const bulkCp = createScannerCheckpointer({
      store: bulkStore,
      uploadBatch: async (payload) => {
        bulkBatches.push(payload.games.length);
      },
    });
    await bulkCp.flush();
    expect(bulkBatches).toEqual([25, 25, 10]);
  });

  it('runGameAnalysisPool skips alreadyAnalyzedIds with 0 engine calls and resolves true bestUci on Tier-0 blunders', async () => {
    const engineCalls: string[] = [];
    const games: ParsedPlatformGame[] = [
      {
        id: 'already-done',
        platform: 'lichess',
        sourceVerified: true,
        endTime: 2000,
        timeClass: 'blitz',
        playerColor: 'white',
        playerElo: 1500,
        oppElo: 1500,
        result: 1,
        expectedScore: 0.5,
        eco: 'C20',
        pgn: '1. e4 e5 *',
        movesUci: ['e2e4', 'e7e5'],
      },
    ];

    const skippedRes = await runGameAnalysisPool({
      games,
      alreadyAnalyzedIds: new Set(['already-done']),
      checkpointer: createScannerCheckpointer({ store: new MemoryCheckpointStore() }),
      engineRunner: async (input) => {
        engineCalls.push(input.fen);
        return { lines: [] };
      },
    });
    expect(skippedRes.analyzedCount).toBe(0);
    expect(skippedRes.skippedCount).toBe(1);
    expect(engineCalls).toHaveLength(0);

    // Tier-0 blunder where Tier-2 is disabled (tier2TriggerWinPctDrop=999) still resolves true bestUci != playedUci
    const mistakes: string[] = [];
    await runGameAnalysisPool({
      games: [{ ...games[0]!, id: 'tier0-blunder' }],
      tier2TriggerWinPctDrop: 999,
      checkpointer: createScannerCheckpointer({
        store: new MemoryCheckpointStore(),
        uploadBatch: async () => {},
      }),
      fetchBookEvals: async () => ({
        'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -': {
          fenKey: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -',
          cp: 20,
          mate: null,
          depth: 24,
          source: 'tier0',
        },
        'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -': {
          fenKey: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -',
          cp: -400,
          mate: null,
          depth: 24,
          source: 'tier0',
        },
      }),
      engineRunner: async () => ({
        lines: [{ multipv: 1, scoreCp: 25, scoreMate: null, pvUci: ['d2d4', 'd7d5'] }],
      }),
      onGameComplete: (cp) => {
        for (const m of cp.mistakes) mistakes.push(m.bestUci);
      },
    });

    expect(mistakes).toEqual(['d2d4']);
  });
});
