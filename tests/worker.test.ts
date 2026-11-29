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

    const insertedLogs: unknown[] = [];
    const mockDb = {
      prepare(sql: string) {
        let boundArgs: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            boundArgs = args;
            return this;
          },
          async raw() {
            if (sql.includes('from "cards"')) {
              return [['card-1', 2]];
            }
            if (sql.includes('count(*)') && sql.includes('group by')) {
              return [['card-1', 3]];
            }
            if (sql.includes('count(*)')) {
              return [[2, 1]];
            }
            if (sql.includes('from "review_log"')) {
              return [[1], [3]];
            }
            return [];
          },
          async first() {
            if (sql.includes('FROM courses') && boundArgs[0] === 'c1') {
              return { id: 'c1' };
            }
            return null;
          },
          async run() {
            if (sql.startsWith('insert into "review_log"')) {
              insertedLogs.push(boundArgs);
            }
            return { success: true };
          },
        };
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
});
