import { describe, it, expect } from 'vitest';
import app from '../src/worker/index';
import type { Env } from '../src/worker/env';
import { buildDashboardFromResults, formatDateWithOffset } from '../src/worker/routes/dashboard';

function createMockEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: {} as D1Database,
    BUCKET: {} as R2Bucket,
    DEV_AUTH_BYPASS: 'true',
    ACCESS_TEAM_DOMAIN: '',
    ACCESS_AUD: '',
    ...overrides,
  };
}

describe('Worker health and auth middleware', () => {
  it('returns 200 on /api/health when DEV_AUTH_BYPASS is true', async () => {
    const res = await app.request('/api/health', {}, createMockEnv({ DEV_AUTH_BYPASS: 'true' }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; service: string };
    expect(body.ok).toBe(true);
    expect(body.service).toBe('opening-mastery');
  });

  it('returns 401 when DEV_AUTH_BYPASS is false and no Access token is provided', async () => {
    const res = await app.request(
      '/api/health',
      {},
      createMockEnv({
        DEV_AUTH_BYPASS: 'false',
        ACCESS_TEAM_DOMAIN: 'test.cloudflareaccess.com',
        ACCESS_AUD: 'test-aud',
      }),
    );
    expect(res.status).toBe(401);
  });

  it('returns 500 when DEV_AUTH_BYPASS is false and Access config is missing', async () => {
    const res = await app.request(
      '/api/health',
      {},
      createMockEnv({
        DEV_AUTH_BYPASS: 'false',
        ACCESS_TEAM_DOMAIN: '',
        ACCESS_AUD: '',
      }),
    );
    expect(res.status).toBe(500);
  });

  it('supports APP_PASSWORD login, signed session cookie, and logout', async () => {
    const env = createMockEnv({
      DEV_AUTH_BYPASS: 'false',
      APP_PASSWORD: 'knight-bishop-rook-42',
    });

    const unauth = await app.request('/api/health', {}, env);
    expect(unauth.status).toBe(401);

    const statusBefore = await app.request('/api/auth/status', {}, env);
    expect(statusBefore.status).toBe(200);
    expect(await statusBefore.json()).toEqual({ authenticated: false, mode: 'password' });

    const badLogin = await app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'wrong' }),
      },
      env,
    );
    expect(badLogin.status).toBe(401);

    const goodLogin = await app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'knight-bishop-rook-42' }),
      },
      env,
    );
    expect(goodLogin.status).toBe(200);
    const setCookie = goodLogin.headers.get('Set-Cookie') ?? '';
    expect(setCookie).toContain('om_session=');
    const cookiePair = setCookie.split(';')[0]!;

    const authedHealth = await app.request(
      '/api/health',
      { headers: { Cookie: cookiePair } },
      env,
    );
    expect(authedHealth.status).toBe(200);

    const logoutRes = await app.request('/api/auth/logout', { method: 'POST' }, env);
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('Set-Cookie')).toContain('Max-Age=0');
  });

function createMockBucket(initial: Record<string, string> = {}) {
  const store = new Map<string, ArrayBuffer>();
  for (const [k, v] of Object.entries(initial)) {
    store.set(k, new TextEncoder().encode(v).buffer);
  }
  const bucket = {
    async put(key: string, value: ArrayBuffer | string) {
      const buf = typeof value === 'string' ? new TextEncoder().encode(value).buffer : value;
      store.set(key, buf);
    },
    async get(key: string) {
      const buf = store.get(key);
      if (!buf) return null;
      return {
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(buf));
            controller.close();
          },
        }),
        async json() {
          return JSON.parse(new TextDecoder().decode(buf));
        },
      };
    },
    async list({ prefix }: { prefix?: string } = {}) {
      const keys = Array.from(store.keys()).filter((k) => !prefix || k.startsWith(prefix));
      return {
        objects: keys.map((key) => ({ key })),
        truncated: false,
      };
    },
    async delete(keys: string | string[]) {
      const arr = Array.isArray(keys) ? keys : [keys];
      for (const k of arr) store.delete(k);
    },
  } as unknown as R2Bucket;

  return { bucket, store };
}

  it('stores and retrieves chapter chunks via R2 and validates course/payload', async () => {
    const { bucket } = createMockBucket();
    const mockDb = {
      prepare(sql: string) {
        let boundArgs: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            boundArgs = args;
            return this;
          },
          async first() {
            if (sql.includes('FROM courses') && boundArgs[0] === 'c-chunk') {
              return { id: 'c-chunk' };
            }
            return null;
          },
        };
      },
    } as unknown as D1Database;

    const env = createMockEnv({ DB: mockDb, BUCKET: bucket });
    const sampleChunk = [{ idx: 0, id: 'ch0', title: 'Ch 0' }];

    const missingRes = await app.request(
      '/api/courses/missing-course/chunks/0',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sampleChunk),
      },
      env,
    );
    expect(missingRes.status).toBe(404);

    const badJsonRes = await app.request(
      '/api/courses/c-chunk/chunks/0',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notAnArray: true }),
      },
      env,
    );
    expect(badJsonRes.status).toBe(400);

    const putRes = await app.request(
      '/api/courses/c-chunk/chunks/0',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sampleChunk),
      },
      env,
    );
    expect(putRes.status).toBe(200);

    const getRes = await app.request('/api/courses/c-chunk/chunks/0', {}, env);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('Cache-Control')).toBe('private, max-age=300');
    expect(await getRes.json()).toEqual(sampleChunk);

    const versionedRes = await app.request('/api/courses/c-chunk/chunks/0?v=2', {}, env);
    expect(versionedRes.status).toBe(200);
    expect(versionedRes.headers.get('Cache-Control')).toBe(
      'private, max-age=31536000, immutable',
    );
    expect(await versionedRes.json()).toEqual(sampleChunk);
  });

  it('returns authenticated: false in access mode when Access config or JWT is missing', async () => {
    const noConfigRes = await app.request(
      '/api/auth/status',
      {},
      createMockEnv({ DEV_AUTH_BYPASS: 'false', ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '' }),
    );
    expect(noConfigRes.status).toBe(200);
    expect(await noConfigRes.json()).toMatchObject({
      authenticated: false,
      mode: 'access',
    });

    const noJwtRes = await app.request(
      '/api/auth/status',
      {},
      createMockEnv({
        DEV_AUTH_BYPASS: 'false',
        ACCESS_TEAM_DOMAIN: 'test.cloudflareaccess.com',
        ACCESS_AUD: 'test-aud',
      }),
    );
    expect(noJwtRes.status).toBe(200);
    expect(await noJwtRes.json()).toMatchObject({
      authenticated: false,
      mode: 'access',
    });
  });

  it('reimport prunes stale line_progress rows and deletes orphaned R2 chunks', async () => {
    const { bucket, store } = createMockBucket({
      'courses/c1/chunks/0.json': '[]',
      'courses/c1/chunks/1.json': '[]',
      'courses/c1/chapters/0.json': '{}',
    });

    const deletedProgressIds: string[] = [];
    const executedSql: string[] = [];
    const mockDb = {
      prepare(sql: string) {
        let boundArgs: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            boundArgs = args;
            return this;
          },
          async raw() {
            if (sql.includes('from "courses"') || sql.includes('FROM courses')) {
              return [['c1', 'Course 1', 'white', 1, 1, 1000, 1000, 2, 'user']];
            }
            if (sql.includes('from "line_progress"') || sql.includes('FROM line_progress')) {
              return [
                ['c1:keep-line', 'keep-line'],
                ['c1:stale-line', 'stale-line'],
              ];
            }
            return [];
          },
          async all() {
            return { results: [] };
          },
          async first() {
            return null;
          },
          async run() {
            executedSql.push(sql);
            if (sql.startsWith('DELETE FROM line_progress')) {
              deletedProgressIds.push(String(boundArgs[0]));
            }
            return { success: true };
          },
          _sql: sql,
          _args: () => boundArgs,
        };
      },
      async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
        for (const s of stmts) {
          await s.run();
        }
        return [];
      },
    } as unknown as D1Database;

    const env = createMockEnv({ DB: mockDb, BUCKET: bucket });
    const res = await app.request(
      '/api/courses/c1/reimport',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseIndex: {
            id: 'c1',
            name: 'Updated Course',
            color: 'white',
            createdAt: 1000,
            updatedAt: 2000,
            chapters: [
              {
                idx: 0,
                id: 'ch0',
                title: 'Chapter 1',
                headers: {},
                detectedColor: 'white',
                colorOverride: null,
                lineCount: 1,
                isExercise: false,
                startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
                moveCount: 2,
              },
            ],
          },
          validLineIds: ['keep-line'],
        }),
      },
      env,
    );

    expect(res.status).toBe(200);
    const reimportBody = (await res.json()) as { ok: boolean; contentVersion: number };
    expect(reimportBody).toEqual({ ok: true, contentVersion: 3 });
    expect(deletedProgressIds).toEqual(['c1:stale-line']);
    expect(store.has('courses/c1/chunks/0.json')).toBe(false);
    expect(store.has('courses/c1/chunks/1.json')).toBe(false);
    expect(store.has('courses/c1/chapters/0.json')).toBe(false);
    expect(store.has('courses/c1/index.json')).toBe(true);

    const savedIndex = JSON.parse(
      new TextDecoder().decode(store.get('courses/c1/index.json')!),
    ) as { contentVersion?: number };
    expect(savedIndex.contentVersion).toBe(3);
    expect(
      executedSql.some((s) => s.includes('content_version = content_version + 1')),
    ).toBe(true);
  });

  it('buckets timestamps by local timezone offset and returns updated puzzle stats with lapses', async () => {
    // 2026-03-10T02:00:00Z is March 9 at 21:00 in UTC-5 (tzOffset = +300)
    const utcMs = Date.UTC(2026, 2, 10, 2, 0, 0);
    expect(formatDateWithOffset(utcMs, 0)).toBe('2026-03-10');
    expect(formatDateWithOffset(utcMs, 300)).toBe('2026-03-09');

    let batchCalls = 0;
    const insertedLogs: unknown[] = [];
    const mockDb = {
      prepare(sql: string) {
        let boundArgs: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            boundArgs = args;
            return this;
          },
          async all() {
            if (sql.includes('FROM cards')) {
              return { results: [{ id: 'card-1', lapses: 2 }] };
            }
            if (sql.includes('GROUP BY card_id')) {
              return { results: [{ cardId: 'card-1', count: 3 }] };
            }
            if (sql.includes('count(*) AS total')) {
              return { results: [{ total: 2, correct: 1 }] };
            }
            if (sql.includes('SELECT rating FROM review_log')) {
              return { results: [{ rating: 1 }, { rating: 3 }] };
            }
            return { results: [] };
          },
          async first() {
            if (sql.includes('FROM courses') && boundArgs[0] === 'c1') {
              return { id: 'c1' };
            }
            return null;
          },
          async run() {
            if (sql.includes('INTO review_log')) {
              insertedLogs.push(boundArgs);
            }
            return { success: true };
          },
        };
      },
      async batch(stmts: Array<{ all: () => Promise<{ results: unknown[] }>; run: () => Promise<unknown> }>) {
        batchCalls++;
        const out = [];
        for (const s of stmts) {
          await s.run();
          out.push(await s.all());
        }
        return out;
      },
    } as unknown as D1Database;

    const env = createMockEnv({ DB: mockDb });
    const res = await app.request(
      '/api/puzzles/result',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId: 'c1', cardId: 'card-1', rating: 1 }),
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      stats: { totalSolved: number; accuracy: number; lapsesByCardKey: Record<string, number> };
    };
    expect(body.ok).toBe(true);
    expect(body.stats.totalSolved).toBe(2);
    expect(body.stats.accuracy).toBe(50);
    // 2 FSRS lapses + 3 failed puzzle attempts = 5
    expect(body.stats.lapsesByCardKey['card-1']).toBe(5);
    expect(insertedLogs.length).toBe(1);
    expect(batchCalls).toBe(1);

    // GET /api/puzzles/stats also uses a single batch() call
    const statsRes = await app.request('/api/puzzles/stats', {}, env);
    expect(statsRes.status).toBe(200);
    expect(batchCalls).toBe(2);
  });

  it('returns 400 (not 500) on malformed JSON bodies', async () => {
    const env = createMockEnv();
    const settingsRes = await app.request(
      '/api/settings',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid json',
      },
      env,
    );
    expect(settingsRes.status).toBe(400);

    const coursesRes = await app.request(
      '/api/courses',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'not-json-at-all',
      },
      env,
    );
    expect(coursesRes.status).toBe(400);
  });

  it('PATCH /api/settings updates only the changed key and returns full merged settings', async () => {
    const upserts: Array<{ key: string; value: string }> = [];
    const mockDb = {
      prepare(sql: string) {
        let boundArgs: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            boundArgs = args;
            return this;
          },
          async raw() {
            if (sql.includes('from "settings"')) {
              return [['dailyReviewLimit', '100', 1000]];
            }
            return [];
          },
          async run() {
            if (sql.includes('INSERT INTO settings')) {
              upserts.push({ key: String(boundArgs[0]), value: String(boundArgs[1]) });
            }
            return { success: true };
          },
        };
      },
      async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
        for (const s of stmts) {
          await s.run();
        }
        return [];
      },
    } as unknown as D1Database;

    const env = createMockEnv({ DB: mockDb });
    const res = await app.request(
      '/api/settings',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ darkMode: false }),
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { settings: { dailyReviewLimit: number; darkMode: boolean } };
    expect(body.settings.dailyReviewLimit).toBe(100);
    expect(body.settings.darkMode).toBe(false);
    expect(upserts).toEqual([{ key: 'darkMode', value: 'false' }]);
  });

  it('GET /api/auth/bootstrap returns unauthenticated with 0 D1 queries when not signed in', async () => {
    let dbCalls = 0;
    const mockDb = {
      prepare() {
        dbCalls++;
        return {};
      },
      batch() {
        dbCalls++;
        return Promise.resolve([]);
      },
    } as unknown as D1Database;

    const env = createMockEnv({
      DB: mockDb,
      DEV_AUTH_BYPASS: 'false',
      APP_PASSWORD: 'secret-password',
    });

    const res = await app.request('/api/auth/bootstrap', {}, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ authenticated: false, mode: 'password' });
    expect(dbCalls).toBe(0);
  });

  it('returns 400 on PATCH /api/courses/:id/chapters/not-a-number', async () => {
    const res = await app.request(
      '/api/courses/c1/chapters/not-a-number',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'New Title' }),
      },
      createMockEnv(),
    );
    expect(res.status).toBe(400);
  });

  it('chunk upload O(1) validation rejects non-array payloads', async () => {
    const { bucket } = createMockBucket();
    const mockDb = {
      prepare() {
        return {
          bind() {
            return this;
          },
          async first() {
            return { id: 'c1' };
          },
        };
      },
    } as unknown as D1Database;

    const env = createMockEnv({ DB: mockDb, BUCKET: bucket });
    const resObj = await app.request(
      '/api/courses/c1/chunks/0',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: '  {"not":"an-array"}  ',
      },
      env,
    );
    expect(resObj.status).toBe(400);

    const resEmpty = await app.request(
      '/api/courses/c1/chunks/0',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: '   ',
      },
      env,
    );
    expect(resEmpty.status).toBe(400);
  });

  it('GET /api/courses/:id/index?chapterIdx=0 returns nodeEdits across all chapters', async () => {
    const { bucket } = createMockBucket({
      'courses/c1/index.json': JSON.stringify({
        id: 'c1',
        name: 'Course 1',
        color: 'white',
        createdAt: 1000,
        updatedAt: 1000,
        chapters: [
          {
            idx: 0,
            id: 'ch0',
            title: 'Ch 0',
            headers: {},
            detectedColor: 'white',
            colorOverride: null,
            lineCount: 1,
            isExercise: false,
            startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
            moveCount: 1,
          },
          {
            idx: 1,
            id: 'ch1',
            title: 'Ch 1',
            headers: {},
            detectedColor: 'white',
            colorOverride: null,
            lineCount: 1,
            isExercise: false,
            startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
            moveCount: 1,
          },
        ],
      }),
      'courses/c1/chunks/0.json': JSON.stringify([{ idx: 0, id: 'ch0' }, { idx: 1, id: 'ch1' }]),
    });

    const mockDb = {
      prepare(sql: string) {
        return {
          bind() {
            return this;
          },
          async all() {
            if (sql.includes('FROM courses')) {
              return { results: [{ id: 'c1', name: 'Course 1', color: 'white' }] };
            }
            if (sql.includes('FROM chapters')) {
              return {
                results: [
                  { idx: 0, title: 'Ch 0', colorOverride: null },
                  { idx: 1, title: 'Ch 1', colorOverride: null },
                ],
              };
            }
            if (sql.includes('FROM node_edits')) {
              expect(sql).not.toContain('chapter_idx = ?');
              return {
                results: [
                  { nodeId: 'n-ch0', comment: 'Note ch0' },
                  { nodeId: 'n-ch1', comment: 'Note ch1' },
                ],
              };
            }
            return { results: [] };
          },
        };
      },
      async batch(stmts: Array<{ all: () => Promise<{ results: unknown[] }> }>) {
        return Promise.all(stmts.map((s) => s.all()));
      },
    } as unknown as D1Database;

    const env = createMockEnv({ DB: mockDb, BUCKET: bucket });
    const res = await app.request('/api/courses/c1/index?chapterIdx=0', {}, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { nodeEdits: Record<string, string> };
    expect(body.nodeEdits).toEqual({
      'n-ch0': 'Note ch0',
      'n-ch1': 'Note ch1',
    });
  });

  it('GET /api/explorer returns private Cache-Control header', async () => {
    const cachedData = {
      db: 'masters',
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      white: 10,
      draws: 5,
      black: 5,
      moves: [],
    };
    const mockDb = {
      prepare() {
        return {
          bind() {
            return this;
          },
          async raw() {
            return [['masters:rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -', JSON.stringify(cachedData), Date.now() + 60_000]];
          },
        };
      },
    } as unknown as D1Database;

    const env = createMockEnv({ DB: mockDb });
    const res = await app.request(
      `/api/explorer?db=masters&fen=${encodeURIComponent(cachedData.fen)}`,
      {},
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, max-age=3600');
  });

  it('GET /api/explorer?db=lichess returns helpful LICHESS_TOKEN message on upstream 401', async () => {
    const mockDb = {
      prepare() {
        return {
          bind() {
            return this;
          },
          async raw() {
            return [];
          },
        };
      },
    } as unknown as D1Database;

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response('Unauthorized', { status: 401 });
    try {
      const env = createMockEnv({ DB: mockDb, LICHESS_TOKEN: '' });
      const res = await app.request(
        `/api/explorer?db=lichess&fen=${encodeURIComponent('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')}`,
        {},
        env,
      );
      expect(res.status).toBe(502);
      const body = (await res.json()) as { error: string };
      expect(body.error).toContain('LICHESS_TOKEN');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('POST /api/training/complete-line and /complete-review are idempotent with logId and guard stale card updates', async () => {
    const cardsTable = new Map<
      string,
      { id: string; reps: number; lastReview: number | null; due: number }
    >();
    const reviewLogTable = new Map<string, { cardId: string; rating: number; mode: string }>();
    const lineProgressTable = new Set<string>();
    const executedSql: string[] = [];

    const mockDb = {
      prepare(sql: string) {
        let boundArgs: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            boundArgs = args;
            return this;
          },
          async first() {
            if (sql.includes('FROM courses') && boundArgs[0] === 'c1') {
              return { id: 'c1' };
            }
            return null;
          },
          async run() {
            executedSql.push(sql);
            if (sql.includes('INSERT INTO cards')) {
              expect(sql).toContain(
                'WHERE cards.last_review IS NULL OR excluded.last_review >= cards.last_review',
              );
              const [id, courseId, fen, uci, , due, , , , , reps, , , lastReview] = boundArgs as [
                string,
                string,
                string,
                string,
                string,
                number,
                number,
                number,
                number,
                number,
                number,
                number,
                number,
                number | null,
              ];
              const key = `${courseId}|${fen}|${uci}`;
              const existing = cardsTable.get(key);
              if (
                !existing ||
                existing.lastReview === null ||
                (lastReview !== null && lastReview >= existing.lastReview)
              ) {
                cardsTable.set(key, { id, reps, lastReview, due });
              }
            } else if (sql.includes('INSERT OR IGNORE INTO review_log')) {
              const [logId, cardId, , rating] = boundArgs as [string, string, string, number];
              const mode = sql.includes("'learn'") ? 'learn' : 'review';
              if (!reviewLogTable.has(logId)) {
                reviewLogTable.set(logId, { cardId, rating, mode });
              }
            } else if (sql.includes('INSERT INTO line_progress')) {
              lineProgressTable.add(String(boundArgs[0]));
            }
            return { success: true };
          },
        };
      },
      async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
        for (const s of stmts) {
          await s.run();
        }
        return [];
      },
    } as unknown as D1Database;

    const env = createMockEnv({ DB: mockDb });
    const baseCard = {
      id: 'card-1',
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -',
      uci: 'e2e4',
      san: 'e4',
      due: 2000,
      stability: 1.5,
      difficulty: 5.0,
      elapsedDays: 0,
      scheduledDays: 1,
      reps: 1,
      lapses: 0,
      state: 1,
      lastReview: 1000,
      rating: 3,
      logId: 'log-learn-1',
    };

    // 1. First complete-line call
    const res1 = await app.request(
      '/api/training/complete-line',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseId: 'c1',
          chapterIdx: 0,
          lineId: 'line-1',
          cards: [baseCard],
        }),
      },
      env,
    );
    expect(res1.status).toBe(200);
    expect(reviewLogTable.size).toBe(1);
    expect(lineProgressTable.has('c1:line-1')).toBe(true);

    // 2. Retry exact same complete-line payload -> no duplicate review_log
    const res1Retry = await app.request(
      '/api/training/complete-line',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseId: 'c1',
          chapterIdx: 0,
          lineId: 'line-1',
          cards: [baseCard],
        }),
      },
      env,
    );
    expect(res1Retry.status).toBe(200);
    expect(reviewLogTable.size).toBe(1);

    // 3. Newer complete-review updates card (lastReview 2000 > 1000)
    const newerCard = {
      ...baseCard,
      reps: 2,
      due: 5000,
      lastReview: 2000,
      rating: 4,
      logId: 'log-review-2',
    };
    const res2 = await app.request(
      '/api/training/complete-review',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId: 'c1', cards: [newerCard] }),
      },
      env,
    );
    expect(res2.status).toBe(200);
    expect(reviewLogTable.size).toBe(2);
    const cardKey = `c1|${baseCard.fen}|e2e4`;
    expect(cardsTable.get(cardKey)).toMatchObject({ reps: 2, lastReview: 2000, due: 5000 });

    // 4. Stale out-of-order complete-review (lastReview 1500 < 2000) does NOT overwrite card
    const staleCard = {
      ...baseCard,
      reps: 1,
      due: 3000,
      lastReview: 1500,
      rating: 2,
      logId: 'log-review-stale',
    };
    const resStale = await app.request(
      '/api/training/complete-review',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId: 'c1', cards: [staleCard] }),
      },
      env,
    );
    expect(resStale.status).toBe(200);
    expect(cardsTable.get(cardKey)).toMatchObject({ reps: 2, lastReview: 2000, due: 5000 });

    // 5. Retry newerCard with same logId -> still 3 logs total (no duplicate)
    const res2Retry = await app.request(
      '/api/training/complete-review',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId: 'c1', cards: [newerCard] }),
      },
      env,
    );
    expect(res2Retry.status).toBe(200);
    expect(reviewLogTable.size).toBe(3);
  });

  it('POST /api/puzzles/result is idempotent when retried with the same logId', async () => {
    const puzzleLogs = new Map<string, { cardId: string | null; rating: number }>();

    const mockDb = {
      prepare(sql: string) {
        let boundArgs: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            boundArgs = args;
            return this;
          },
          async first() {
            if (sql.includes('FROM courses') && boundArgs[0] === 'c1') {
              return { id: 'c1' };
            }
            return null;
          },
          async run() {
            if (sql.includes('INSERT OR IGNORE INTO review_log')) {
              const [logId, cardId, , rating] = boundArgs as [string, string | null, string, number];
              if (!puzzleLogs.has(logId)) {
                puzzleLogs.set(logId, { cardId, rating });
              }
            }
            return { success: true };
          },
          async all() {
            if (sql.includes('count(*) AS total')) {
              const total = puzzleLogs.size;
              const correct = Array.from(puzzleLogs.values()).filter((l) => l.rating >= 3).length;
              return { results: [{ total, correct }] };
            }
            if (sql.includes('SELECT rating FROM review_log')) {
              return {
                results: Array.from(puzzleLogs.values())
                  .reverse()
                  .map((l) => ({ rating: l.rating })),
              };
            }
            return { results: [] };
          },
        };
      },
      async batch(
        stmts: Array<{ all: () => Promise<{ results: unknown[] }>; run: () => Promise<unknown> }>,
      ) {
        const out = [];
        for (const s of stmts) {
          await s.run();
          out.push(await s.all());
        }
        return out;
      },
    } as unknown as D1Database;

    const env = createMockEnv({ DB: mockDb });
    const payload = { courseId: 'c1', cardId: 'card-1', rating: 3, logId: 'puzzle-log-1' };

    const res1 = await app.request(
      '/api/puzzles/result',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      env,
    );
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as { ok: boolean; stats: { totalSolved: number; currentStreak: number } };
    expect(body1.stats.totalSolved).toBe(1);
    expect(body1.stats.currentStreak).toBe(1);

    // Retry with identical logId -> count remains 1
    const res2 = await app.request(
      '/api/puzzles/result',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      env,
    );
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as { ok: boolean; stats: { totalSolved: number; currentStreak: number } };
    expect(body2.stats.totalSolved).toBe(1);
    expect(body2.stats.currentStreak).toBe(1);
    expect(puzzleLogs.size).toBe(1);
  });
});

describe('Course kind guardrail (F9)', () => {
  it('excludes kind=system from GET /api/courses by default and includes it with ?includeSystem=1', async () => {
    const allCourses = [
      {
        id: 'c-user',
        name: 'User Repertoire',
        color: 'white',
        kind: 'user',
        chapterCount: 2,
        lineCount: 10,
        contentVersion: 1,
        createdAt: 1000,
        updatedAt: 2000,
      },
      {
        id: 'sys:my-game-mistakes',
        name: 'My Game Mistakes',
        color: 'both',
        kind: 'system',
        chapterCount: 1,
        lineCount: 5,
        contentVersion: 1,
        createdAt: 1000,
        updatedAt: 3000,
      },
    ];

    const mockDb = {
      prepare(sql: string) {
        return {
          bind() {
            return this;
          },
          async all() {
            if (sql.includes('FROM courses')) {
              const filtered = sql.includes("WHERE kind = 'user'")
                ? allCourses.filter((c) => c.kind === 'user')
                : allCourses;
              return { results: filtered };
            }
            return { results: [] };
          },
        };
      },
      async batch(stmts: Array<{ all: () => Promise<{ results: unknown[] }> }>) {
        return Promise.all(stmts.map((s) => s.all()));
      },
    } as unknown as D1Database;

    const env = createMockEnv({ DB: mockDb });

    const defaultRes = await app.request('/api/courses', {}, env);
    expect(defaultRes.status).toBe(200);
    const defaultBody = (await defaultRes.json()) as {
      courses: Array<{ id: string; kind: string }>;
    };
    expect(defaultBody.courses).toHaveLength(1);
    expect(defaultBody.courses[0]?.id).toBe('c-user');
    expect(defaultBody.courses[0]?.kind).toBe('user');

    const includeRes = await app.request('/api/courses?includeSystem=1', {}, env);
    expect(includeRes.status).toBe(200);
    const includeBody = (await includeRes.json()) as {
      courses: Array<{ id: string; kind: string }>;
    };
    expect(includeBody.courses).toHaveLength(2);
    expect(includeBody.courses.map((c) => c.id)).toEqual(['c-user', 'sys:my-game-mistakes']);
    expect(includeBody.courses[1]?.kind).toBe('system');
  });

  it('blocks reimport, patch, and delete on system courses with 403', async () => {
    const mockDb = {
      prepare(sql: string) {
        return {
          bind() {
            return this;
          },
          async raw() {
            if (sql.includes('from "courses"') || sql.includes('FROM courses')) {
              if (sql.includes('"id", "kind"')) {
                return [['sys:my-game-mistakes', 'system']];
              }
              return [['sys:my-game-mistakes', 'My Game Mistakes', 'both', 1, 5, 1000, 1000, 1, 'system']];
            }
            return [];
          },
          async all() {
            return { results: [] };
          },
          async first() {
            return null;
          },
          async run() {
            return { success: true };
          },
        };
      },
    } as unknown as D1Database;

    const env = createMockEnv({ DB: mockDb });

    const reimportRes = await app.request(
      '/api/courses/sys:my-game-mistakes/reimport',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseIndex: {
            id: 'sys-my-game-mistakes',
            name: 'Hack',
            color: 'both',
            createdAt: 1000,
            updatedAt: 2000,
            chapters: [
              {
                idx: 0,
                id: 'ch0',
                title: 'Chapter 1',
                headers: {},
                detectedColor: 'both',
                colorOverride: null,
                lineCount: 1,
                isExercise: false,
                startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
                moveCount: 2,
              },
            ],
          },
        }),
      },
      env,
    );
    expect(reimportRes.status).toBe(403);
    expect(await reimportRes.json()).toEqual({ error: 'Cannot modify system course' });

    const patchRes = await app.request(
      '/api/courses/sys:my-game-mistakes',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Renamed System Course' }),
      },
      env,
    );
    expect(patchRes.status).toBe(403);
    expect(await patchRes.json()).toEqual({ error: 'Cannot modify system course' });

    const deleteRes = await app.request(
      '/api/courses/sys:my-game-mistakes',
      {
        method: 'DELETE',
      },
      env,
    );
    expect(deleteRes.status).toBe(403);
    expect(await deleteRes.json()).toEqual({ error: 'Cannot modify system course' });
  });
});

describe('Security & Scaling Hardening', () => {
  it('computes streaks beyond 30 days while keeping 30-day heatmap', () => {
    const now = Date.UTC(2026, 5, 15, 12, 0, 0);
    const dailyRows = Array.from({ length: 45 }, (_, i) => ({
      day: formatDateWithOffset(now - i * 86_400_000, 0),
      total: 4,
      correct: 3,
    }));

    const stats = buildDashboardFromResults(
      [
        { results: [] },
        { results: [] },
        { results: [] },
        { results: [] },
        { results: dailyRows },
      ] as unknown as D1Result<unknown>[],
      0,
      now,
    );

    expect(stats.heatmap).toHaveLength(30);
    expect(stats.currentStreak).toBe(45);
  });

  it('POST /api/puzzles/result?skipStats=1 skips aggregate queries', async () => {
    let queryCount = 0;
    const mockDb = {
      prepare(sql: string) {
        let boundArgs: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            boundArgs = args;
            return this;
          },
          async first() {
            if (sql.includes('FROM courses') && boundArgs[0] === 'c1') return { id: 'c1' };
            return null;
          },
          async run() {
            queryCount++;
            return { success: true };
          },
        };
      },
      async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
        expect(stmts).toHaveLength(2);
        for (const s of stmts) await s.run();
        return [{ results: [] }, { results: [] }];
      },
    } as unknown as D1Database;

    const res = await app.request(
      '/api/puzzles/result?skipStats=1',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId: 'c1', cardId: 'card-1', rating: 3 }),
      },
      createMockEnv({ DB: mockDb }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(queryCount).toBe(2);
  });

  it('enforces brute-force login lockout (429) and blocks cross-site CSRF mutations (403)', async () => {
    const env = createMockEnv({
      DEV_AUTH_BYPASS: 'false',
      APP_PASSWORD: 'super-secret-passphrase',
    });
    const ipHeaders = {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '203.0.113.99',
    };

    for (let i = 0; i < 8; i++) {
      const failRes = await app.request(
        '/api/auth/login',
        { method: 'POST', headers: ipHeaders, body: JSON.stringify({ password: 'wrong' }) },
        env,
      );
      expect(failRes.status).toBe(401);
    }

    const lockedRes = await app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: ipHeaders,
        body: JSON.stringify({ password: 'super-secret-passphrase' }),
      },
      env,
    );
    expect(lockedRes.status).toBe(429);
    expect(lockedRes.headers.get('Retry-After')).toBeTruthy();

    // Cross-site POST with valid session cookie is rejected with 403
    const cleanLogin = await app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.5' },
        body: JSON.stringify({ password: 'super-secret-passphrase' }),
      },
      env,
    );
    expect(cleanLogin.status).toBe(200);
    const cookiePair = (cleanLogin.headers.get('Set-Cookie') ?? '').split(';')[0]!;

    const csrfRes = await app.request(
      '/api/settings',
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
          'Sec-Fetch-Site': 'cross-site',
        },
        body: JSON.stringify({ darkMode: false }),
      },
      env,
    );
    expect(csrfRes.status).toBe(403);
  });

  it('persists and overlays course and chapter puzzle overrides', async () => {
    let savedCourseSet: Record<string, unknown> = {};
    let savedChapterSet: Record<string, unknown> = {};

    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...args: unknown[]) {
            return {
              async raw() {
                if (sql.includes('from "courses"') || sql.includes('FROM "courses"') || sql.includes('FROM courses')) {
                  return [['c1', 'Rakhmanov', 'both', 1, 1, 1, 1, 1, 'user', 0, 0]];
                }
                if (sql.includes('from "chapters"') || sql.includes('FROM "chapters"') || sql.includes('FROM chapters')) {
                  return [['c1-ch0', 'c1', 0, 'Puzzle 1', 'white', null, 1, 0, null, null]];
                }
                return [];
              },
              async first() {
                return null;
              },
              async all() {
                return { results: [] };
              },
              async run() {
                if (sql.toLowerCase().startsWith('update') && sql.includes('courses')) {
                  savedCourseSet = { sql, args };
                }
                if (sql.toLowerCase().startsWith('update') && sql.includes('chapters')) {
                  savedChapterSet = { sql, args };
                }
                return { success: true, meta: {} };
              },
            };
          },
          async all() {
            return { results: [] };
          },
        };
      },
      async batch(_stmts: Array<{ sql?: string }>) {
        return [
          {
            results: [
              {
                id: 'c1',
                name: 'Rakhmanov',
                color: 'both',
                contentVersion: 1,
                puzzleFirstMoveAuto: 1,
                treatAsExercises: 1,
              },
            ],
          },
          {
            results: [
              {
                idx: 0,
                title: 'Puzzle 1',
                colorOverride: null,
                exerciseOverride: 1,
                firstMoveAutoOverride: 0,
              },
            ],
          },
        ];
      },
    } as unknown as D1Database;

    const indexJson = {
      id: 'c1',
      name: 'Rakhmanov',
      color: 'both',
      createdAt: 1,
      updatedAt: 1,
      chapters: [
        {
          idx: 0,
          id: 'c1-ch0',
          title: 'Puzzle 1',
          headers: {},
          detectedColor: 'white',
          colorOverride: null,
          lineCount: 1,
          isExercise: false,
          startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
          moveCount: 2,
        },
      ],
    };

    const bucket = {
      async get(key: string) {
        if (key === 'courses/c1/index.json') {
          return {
            async json() {
              return JSON.parse(JSON.stringify(indexJson));
            },
          };
        }
        return null;
      },
    } as unknown as R2Bucket;

    const env = createMockEnv({ DB: mockDb, BUCKET: bucket });

    const patchCourseRes = await app.request(
      '/api/courses/c1',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ puzzleFirstMoveAuto: true, treatAsExercises: true }),
      },
      env,
    );
    expect(patchCourseRes.status).toBe(200);
    expect(Array.isArray(savedCourseSet.args)).toBe(true);

    const patchChapterRes = await app.request(
      '/api/courses/c1/chapters/0',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exerciseOverride: true, firstMoveAutoOverride: false }),
      },
      env,
    );
    expect(patchChapterRes.status).toBe(200);
    expect(Array.isArray(savedChapterSet.args)).toBe(true);

    const idxRes = await app.request('/api/courses/c1/index', {}, env);
    expect(idxRes.status).toBe(200);
    const idxBody = (await idxRes.json()) as {
      puzzleFirstMoveAuto: boolean;
      treatAsExercises: boolean;
      chapters: Array<{ exerciseOverride: boolean | null; firstMoveAutoOverride: boolean | null }>;
    };
    expect(idxBody.puzzleFirstMoveAuto).toBe(true);
    expect(idxBody.treatAsExercises).toBe(true);
    expect(idxBody.chapters[0]!.exerciseOverride).toBe(true);
    expect(idxBody.chapters[0]!.firstMoveAutoOverride).toBe(false);
  });

  it('never serves SPA HTML fallback for missing /assets/* files and sets no-cache on SPA routes', async () => {
    const mockAssets = {
      async fetch(req: Request) {
        const url = new URL(req.url);
        if (url.pathname === '/index.html') {
          return new Response('<html><body>SPA</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          });
        }
        return new Response('Not found', { status: 404 });
      },
    } as unknown as Fetcher;

    const env = createMockEnv({ ASSETS: mockAssets });

    const missingAssetRes = await app.request('/assets/missing-chunk.js', {}, env);
    expect(missingAssetRes.status).toBe(404);
    expect(missingAssetRes.headers.get('Cache-Control')).toBe('no-store');

    const spaRouteRes = await app.request('/puzzles', {}, env);
    expect(spaRouteRes.status).toBe(200);
    expect(spaRouteRes.headers.get('Cache-Control')).toBe('no-cache');
    expect(await spaRouteRes.text()).toContain('SPA');
  });

  it('handles suspend-line, mark-known, dashboard forecast/leeches, and settings export-backup', async () => {
    let suspendedFlag = 0;
    const mockDb = {
      prepare(sql: string) {
        let bound: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            bound = args;
            return this;
          },
          async first() {
            if (sql.includes('SELECT id FROM courses')) return { id: 'c1' };
            return null;
          },
          async run() {
            if (sql.includes('INSERT INTO line_progress') && bound.length >= 5) {
              expect(typeof bound[0]).toBe('string');
              expect(String(bound[0]).length).toBeGreaterThan(0);
              suspendedFlag = Number(bound[4] ?? 0);
            }
            return { success: true };
          },
          async all() {
            if (sql.includes('lapses >= 4')) return { results: [{ count: 2 }] };
            if (sql.includes('due >= ? AND due < ?')) {
              const today = new Date().toISOString().slice(0, 10);
              return { results: [{ day: today, count: 3 }] };
            }
            if (sql.includes('FROM courses')) {
              return {
                results: [
                  {
                    id: 'c1',
                    name: 'Sicilian',
                    color: 'black',
                    chapterCount: 1,
                    lineCount: 2,
                    tagsJson: '["e4","sicilian"]',
                    lichessStudyId: null,
                    createdAt: 1000,
                    updatedAt: 2000,
                  },
                ],
              };
            }
            if (sql.includes('FROM line_progress')) return { results: [{ courseId: 'c1', count: 1 }] };
            if (sql.includes('FROM cards')) return { results: [{ courseId: 'c1', count: 1 }] };
            if (sql.includes('FROM course_stats')) return { results: [] };
            if (sql.includes('FROM review_log')) return { results: [] };
            return { results: [] };
          },
        };
      },
      async batch(stmts: Array<{ all: () => Promise<{ results: unknown[] }>; run: () => Promise<unknown> }>) {
        const out = [];
        for (const s of stmts) {
          await s.run();
          out.push(await s.all());
        }
        return out;
      },
    } as unknown as D1Database;

    const env = createMockEnv({ DB: mockDb });

    const suspendRes = await app.request(
      '/api/training/suspend-line',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId: 'c1', chapterIdx: 0, lineId: 'l1', suspended: true }),
      },
      env,
    );
    expect(suspendRes.status).toBe(200);
    expect(suspendedFlag).toBe(1);

    const markKnownRes = await app.request(
      '/api/training/mark-known',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId: 'c1', chapterIdx: 0, lineId: 'l1', cards: [] }),
      },
      env,
    );
    expect(markKnownRes.status).toBe(200);

    // Verify malformed JSON returns 400 rather than 500
    const badSuspendRes = await app.request(
      '/api/training/suspend-line',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{bad',
      },
      env,
    );
    expect(badSuspendRes.status).toBe(400);

    const dashRes = await app.request('/api/dashboard?tzOffset=0', {}, env);
    expect(dashRes.status).toBe(200);
    const dashBody = (await dashRes.json()) as {
      forecast?: Array<{ date: string; dueCount: number }>;
      leechCount?: number;
      courses: Array<{ tags?: string[] }>;
    };
    expect(dashBody.forecast?.length).toBe(7);
    expect(dashBody.leechCount).toBe(2);
    expect(dashBody.courses[0]?.tags).toEqual(['e4', 'sicilian']);

    const backupRes = await app.request('/api/settings/export-backup', {}, env);
    expect(backupRes.status).toBe(200);
    const backupBody = (await backupRes.json()) as { version: number; courses: unknown[] };
    expect(backupBody.version).toBe(1);
    expect(backupBody.courses.length).toBe(1);
  });
});
