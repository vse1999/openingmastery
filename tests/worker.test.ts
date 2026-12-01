import { describe, it, expect } from 'vitest';
import app from '../src/worker/index';
import type { Env } from '../src/worker/env';
import { formatDateWithOffset } from '../src/worker/routes/dashboard';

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
    expect(await getRes.json()).toEqual(sampleChunk);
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
              return [['c1', 'Course 1', 'white', 1, 1, 1000, 1000]];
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
    expect(deletedProgressIds).toEqual(['c1:stale-line']);
    expect(store.has('courses/c1/chunks/0.json')).toBe(false);
    expect(store.has('courses/c1/chunks/1.json')).toBe(false);
    expect(store.has('courses/c1/chapters/0.json')).toBe(false);
    expect(store.has('courses/c1/index.json')).toBe(true);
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
            if (sql.startsWith('INSERT INTO review_log')) {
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
});
