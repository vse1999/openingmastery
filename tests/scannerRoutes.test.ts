import { describe, it, expect } from 'vitest';
import app from '../src/worker/index';
import type { Env } from '../src/worker/env';
import { SYSTEM_MISTAKES_COURSE_ID, type OpeningFeatureGraph, type PlayerProfile, type RepertoireReport } from '../src/shared/types';
import { normalizeFenKey, stableHash } from '../src/shared/hash';

interface LinkedAccountRow {
  id: string;
  platform: string;
  username: string;
  last_sync_ms: number | null;
  current_month_etag: string | null;
  time_classes_json: string;
  fsrs_credit_good_enabled: number;
  updated_at: number;
}

interface ImportedGameRow {
  id: string;
  platform: string;
  source_verified: number;
  end_time: number;
  time_class: string;
  player_color: string;
  player_elo: number | null;
  opp_elo: number | null;
  result: number;
  expected_score: number | null;
  eco: string | null;
  r2_pgn_key: string | null;
  r2_analysis_key: string | null;
  analysis_version: number;
  analysis_status: string;
  max_advantage_cp: number | null;
  min_advantage_cp: number | null;
  created_at: number;
}

interface RepertoireEventRow {
  id: string;
  game_id: string;
  ply: number;
  course_id: string | null;
  chapter_idx: number | null;
  card_id: string | null;
  fen_key: string;
  played_uci: string;
  expected_uci: string | null;
  outcome: string;
  fsrs_applied: number;
  game_end_time: number;
}

interface MistakeEventRow {
  id: string;
  game_id: string;
  ply: number;
  fen_key: string;
  played_uci: string;
  best_uci: string;
  win_pct_before: number;
  win_pct_after: number;
  win_pct_drop: number;
  pv_gap_win_pct: number | null;
  phase: string;
  pawn_structure: string;
  tag_id: string;
  is_quiet_loss: number;
  is_puzzle_eligible: number;
  mistake_card_id: string | null;
  user_flagged_wrong: number;
  game_end_time: number;
}

interface CourseRow {
  id: string;
  name: string;
  color: string;
  chapter_count: number;
  line_count: number;
  created_at: number;
  updated_at: number;
  content_version: number;
  kind: string;
}

interface SnapshotRow {
  id: string;
  computed_at: number;
  games_count: number;
  profile_json: string;
  coach_report_json: string | null;
  model_version: string | null;
}

function createMockBucket(initial: Record<string, string> = {}) {
  const store = new Map<string, ArrayBuffer>();
  for (const [k, v] of Object.entries(initial)) {
    store.set(k, new TextEncoder().encode(v).buffer as ArrayBuffer);
  }
  const bucket = {
    async put(key: string, value: ArrayBuffer | string) {
      const buf =
        typeof value === 'string'
          ? (new TextEncoder().encode(value).buffer as ArrayBuffer)
          : value;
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
        async text() {
          return new TextDecoder().decode(buf);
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

function createMockScannerDb() {
  const accounts = new Map<string, LinkedAccountRow>();
  const games = new Map<string, ImportedGameRow>();
  const repEvents = new Map<string, RepertoireEventRow>();
  const mistakes = new Map<string, MistakeEventRow>();
  const courses = new Map<string, CourseRow>();
  const chapters: Array<{ id: string; course_id: string; idx: number }> = [];
  const snapshots: SnapshotRow[] = [];
  const reviewLog: Array<{ card_id: string | null; course_id: string; timestamp: number }> = [];
  const cards: Array<{ id: string; difficulty: number }> = [];

  const execute = (sql: string, args: unknown[]) => {
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.startsWith('SELECT id, platform, username, last_sync_ms')) {
      return { results: Array.from(accounts.values()) };
    }

    if (norm.startsWith('INSERT INTO linked_accounts')) {
      const [id, platform, username, timeClassesJson, fsrsEnabled, updatedAt] = args as [
        string,
        string,
        string,
        string,
        number,
        number,
      ];
      const existing = accounts.get(id);
      accounts.set(id, {
        id,
        platform,
        username,
        last_sync_ms: existing?.last_sync_ms ?? null,
        current_month_etag: existing?.current_month_etag ?? null,
        time_classes_json: timeClassesJson,
        fsrs_credit_good_enabled: fsrsEnabled,
        updated_at: updatedAt,
      });
      return { results: [] };
    }

    if (norm.startsWith('UPDATE linked_accounts SET last_sync_ms')) {
      const [lastSyncMs, etag, updatedAt, id] = args as [
        number | null,
        string | null,
        number,
        string,
      ];
      const existing = accounts.get(id);
      if (existing) {
        if (lastSyncMs !== null) existing.last_sync_ms = lastSyncMs;
        if (etag !== null) existing.current_month_etag = etag;
        existing.updated_at = updatedAt;
      }
      return { results: [] };
    }

    if (norm.startsWith('INSERT INTO imported_games')) {
      const cols = 16;
      for (let i = 0; i < args.length; i += cols) {
        const id = args[i] as string;
        const existing = games.get(id);
        if (existing) {
          existing.r2_pgn_key = args[i + 11] as string | null;
          if (args[i + 10] !== null) existing.eco = args[i + 10] as string | null;
        } else {
          games.set(id, {
            id,
            platform: args[i + 1] as string,
            source_verified: args[i + 2] as number,
            end_time: args[i + 3] as number,
            time_class: args[i + 4] as string,
            player_color: args[i + 5] as string,
            player_elo: args[i + 6] as number | null,
            opp_elo: args[i + 7] as number | null,
            result: args[i + 8] as number,
            expected_score: args[i + 9] as number | null,
            eco: args[i + 10] as string | null,
            r2_pgn_key: args[i + 11] as string | null,
            r2_analysis_key: args[i + 12] as string | null,
            analysis_version: args[i + 13] as number,
            analysis_status: args[i + 14] as string,
            max_advantage_cp: null,
            min_advantage_cp: null,
            created_at: args[i + 15] as number,
          });
        }
      }
      return { results: [] };
    }

    if (norm.startsWith('SELECT COUNT(*) AS total FROM imported_games')) {
      let list = Array.from(games.values());
      let argIdx = 0;
      if (norm.includes('player_color = ?')) {
        const c = args[argIdx++];
        list = list.filter((g) => g.player_color === c);
      }
      if (norm.includes('analysis_status = ?')) {
        const s = args[argIdx++];
        list = list.filter((g) => g.analysis_status === s);
      }
      if (norm.includes('time_class = ?')) {
        const tc = args[argIdx++];
        list = list.filter((g) => g.time_class === tc);
      }
      return { results: [{ total: list.length }] };
    }

    if (norm.startsWith('SELECT id, platform, source_verified, end_time, time_class, player_color, player_elo, opp_elo, result, expected_score, eco, r2_pgn_key')) {
      let list = Array.from(games.values());
      let argIdx = 0;
      if (norm.includes('player_color = ?')) {
        const c = args[argIdx++];
        list = list.filter((g) => g.player_color === c);
      }
      if (norm.includes('analysis_status = ?')) {
        const s = args[argIdx++];
        list = list.filter((g) => g.analysis_status === s);
      }
      if (norm.includes('time_class = ?')) {
        const tc = args[argIdx++];
        list = list.filter((g) => g.time_class === tc);
      }
      list.sort((a, b) => b.end_time - a.end_time);
      const limit = args[argIdx++] as number;
      const offset = args[argIdx++] as number;
      return { results: list.slice(offset, offset + limit) };
    }

    if (norm.startsWith('SELECT id, platform, source_verified, end_time, time_class, player_color, player_elo, opp_elo, result, expected_score, eco, analysis_status')) {
      return {
        results: Array.from(games.values()).sort((a, b) => b.end_time - a.end_time),
      };
    }

    if (norm.startsWith('INSERT OR IGNORE INTO game_repertoire_events')) {
      const cols = 12;
      for (let i = 0; i < args.length; i += cols) {
        const id = args[i] as string;
        if (!repEvents.has(id)) {
          repEvents.set(id, {
            id,
            game_id: args[i + 1] as string,
            ply: args[i + 2] as number,
            course_id: args[i + 3] as string | null,
            chapter_idx: args[i + 4] as number | null,
            card_id: args[i + 5] as string | null,
            fen_key: args[i + 6] as string,
            played_uci: args[i + 7] as string,
            expected_uci: args[i + 8] as string | null,
            outcome: args[i + 9] as string,
            fsrs_applied: args[i + 10] as number,
            game_end_time: args[i + 11] as number,
          });
        }
      }
      return { results: [] };
    }

    if (norm.startsWith("UPDATE imported_games SET analysis_status = 'rep_done'")) {
      const idSet = new Set(args as string[]);
      for (const g of games.values()) {
        if (idSet.has(g.id) && g.analysis_status === 'pending') {
          g.analysis_status = 'rep_done';
        }
      }
      return { results: [] };
    }

    if (norm.startsWith('SELECT id, game_id, ply, course_id, chapter_idx, card_id, fen_key, played_uci, expected_uci, outcome, fsrs_applied, game_end_time FROM game_repertoire_events')) {
      return {
        results: Array.from(repEvents.values()).sort((a, b) => b.game_end_time - a.game_end_time),
      };
    }

    if (norm.startsWith('SELECT MIN(timestamp) AS first_ts FROM review_log')) {
      const minTs =
        reviewLog.length > 0 ? Math.min(...reviewLog.map((r) => r.timestamp)) : null;
      return { results: [{ first_ts: minTs }] };
    }

    if (norm.startsWith("UPDATE imported_games SET analysis_status = 'analyzed'")) {
      const [r2Key, ver, maxCp, minCp, gameId] = args as [
        string,
        number,
        number | null,
        number | null,
        string,
      ];
      const g = games.get(gameId);
      if (g) {
        g.analysis_status = 'analyzed';
        g.r2_analysis_key = r2Key;
        g.analysis_version = ver;
        g.max_advantage_cp = maxCp;
        g.min_advantage_cp = minCp;
      }
      return { results: [] };
    }

    if (norm.startsWith('INSERT OR REPLACE INTO mistake_events')) {
      const cols = 18;
      for (let i = 0; i < args.length; i += cols) {
        const id = args[i] as string;
        mistakes.set(id, {
          id,
          game_id: args[i + 1] as string,
          ply: args[i + 2] as number,
          fen_key: args[i + 3] as string,
          played_uci: args[i + 4] as string,
          best_uci: args[i + 5] as string,
          win_pct_before: args[i + 6] as number,
          win_pct_after: args[i + 7] as number,
          win_pct_drop: args[i + 8] as number,
          pv_gap_win_pct: args[i + 9] as number | null,
          phase: args[i + 10] as string,
          pawn_structure: args[i + 11] as string,
          tag_id: args[i + 12] as string,
          is_quiet_loss: args[i + 13] as number,
          is_puzzle_eligible: args[i + 14] as number,
          mistake_card_id: args[i + 15] as string | null,
          user_flagged_wrong: args[i + 16] as number,
          game_end_time: args[i + 17] as number,
        });
      }
      return { results: [] };
    }

    if (norm.startsWith('SELECT id, game_id, ply, fen_key, played_uci, best_uci')) {
      const limit = (args[0] as number | undefined) ?? 500;
      const list = Array.from(mistakes.values())
        .sort((a, b) => b.game_end_time - a.game_end_time)
        .slice(0, limit);
      return { results: list };
    }

    if (norm.startsWith('SELECT id, source_verified FROM imported_games WHERE id = ?')) {
      const g = games.get(args[0] as string);
      return { results: g ? [{ id: g.id, source_verified: g.source_verified }] : [] };
    }

    if (norm.startsWith('SELECT DISTINCT card_id FROM review_log')) {
      const cid = args[0] as string;
      const distinct = Array.from(
        new Set(reviewLog.filter((r) => r.course_id === cid).map((r) => r.card_id)),
      ).map((card_id) => ({ card_id }));
      return { results: distinct };
    }

    if (norm.startsWith('INSERT INTO player_profile_snapshots')) {
      const [id, computedAt, gamesCount, profileJson, coachReportJson, modelVersion] = args as [
        string,
        number,
        number,
        string,
        string | null,
        string | null,
      ];
      snapshots.push({
        id,
        computed_at: computedAt,
        games_count: gamesCount,
        profile_json: profileJson,
        coach_report_json: coachReportJson,
        model_version: modelVersion,
      });
      return { results: [] };
    }

    if (norm.startsWith('DELETE FROM player_profile_snapshots WHERE id NOT IN')) {
      snapshots.sort((a, b) => b.computed_at - a.computed_at);
      if (snapshots.length > 20) {
        snapshots.splice(20);
      }
      return { results: [] };
    }

    if (norm.startsWith('DELETE FROM player_profile_snapshots')) {
      snapshots.length = 0;
      return { results: [] };
    }

    if (norm.startsWith('SELECT id, computed_at, games_count, profile_json, coach_report_json FROM player_profile_snapshots')) {
      const sorted = [...snapshots].sort((a, b) => b.computed_at - a.computed_at);
      return { results: sorted.slice(0, 1) };
    }

    if (norm.startsWith('UPDATE player_profile_snapshots SET coach_report_json')) {
      const [reportJson, id] = args as [string, string];
      const snap = snapshots.find((s) => s.id === id);
      if (snap) snap.coach_report_json = reportJson;
      return { results: [] };
    }

    if (norm.startsWith('SELECT id, content_version, created_at FROM courses WHERE id = ?')) {
      const row = courses.get(args[0] as string);
      return { results: row ? [row] : [] };
    }

    if (norm.startsWith('INSERT INTO courses')) {
      const [id, name, color, chapterCount, lineCount, createdAt, updatedAt, contentVersion] =
        args as [string, string, string, number, number, number, number, number];
      courses.set(id, {
        id,
        name,
        color,
        chapter_count: chapterCount,
        line_count: lineCount,
        created_at: createdAt,
        updated_at: updatedAt,
        content_version: contentVersion,
        kind: 'system',
      });
      return { results: [] };
    }

    if (norm.startsWith('UPDATE courses SET chapter_count = ?')) {
      const [chapterCount, lineCount, updatedAt, contentVersion, id] = args as [
        number,
        number,
        number,
        number,
        string,
      ];
      const existing = courses.get(id);
      if (existing) {
        existing.chapter_count = chapterCount;
        existing.line_count = lineCount;
        existing.updated_at = updatedAt;
        existing.content_version = contentVersion;
        existing.kind = 'system';
      }
      return { results: [] };
    }

    if (norm.startsWith('DELETE FROM chapters WHERE course_id = ?')) {
      const cid = args[0] as string;
      for (let i = chapters.length - 1; i >= 0; i--) {
        if (chapters[i]?.course_id === cid) chapters.splice(i, 1);
      }
      return { results: [] };
    }

    if (norm.startsWith('INSERT INTO chapters')) {
      const cols = 8;
      for (let i = 0; i < args.length; i += cols) {
        chapters.push({
          id: args[i] as string,
          course_id: args[i + 1] as string,
          idx: args[i + 2] as number,
        });
      }
      return { results: [] };
    }

    if (norm.startsWith('SELECT id, tag_id FROM mistake_events WHERE id = ?')) {
      const m = mistakes.get(args[0] as string);
      return { results: m ? [{ id: m.id, tag_id: m.tag_id }] : [] };
    }

    if (norm.startsWith('UPDATE mistake_events SET user_flagged_wrong = ? WHERE id = ?')) {
      const [flagged, id] = args as [number, string];
      const m = mistakes.get(id);
      if (m) m.user_flagged_wrong = flagged;
      return { results: [] };
    }

    if (norm.startsWith('SELECT COUNT(*) AS total, SUM(CASE WHEN user_flagged_wrong = 1')) {
      const tagId = args[0] as string;
      const matching = Array.from(mistakes.values()).filter((m) => m.tag_id === tagId);
      const flagged = matching.filter((m) => m.user_flagged_wrong === 1).length;
      return { results: [{ total: matching.length, flagged }] };
    }

    if (norm.startsWith('SELECT COUNT(*) AS cnt FROM review_log WHERE timestamp >= ?')) {
      const since = args[0] as number;
      return { results: [{ cnt: reviewLog.filter((r) => r.timestamp >= since).length }] };
    }

    if (norm.startsWith('SELECT AVG(difficulty) AS avg_diff FROM cards')) {
      const avg =
        cards.length > 0 ? cards.reduce((a, b) => a + b.difficulty, 0) / cards.length : null;
      return { results: [{ avg_diff: avg }] };
    }

    if (norm.startsWith('SELECT eco, player_color, COUNT(*) AS games')) {
      const grouped = new Map<string, { eco: string; player_color: string; games: number; sumRes: number }>();
      for (const g of games.values()) {
        if (!g.eco || g.expected_score === null) continue;
        const key = `${g.eco}:${g.player_color}`;
        const cur = grouped.get(key);
        const res = g.result - g.expected_score;
        if (cur) {
          cur.games += 1;
          cur.sumRes += res;
        } else {
          grouped.set(key, { eco: g.eco, player_color: g.player_color, games: 1, sumRes: res });
        }
      }
      return {
        results: Array.from(grouped.values()).map((v) => ({
          eco: v.eco,
          player_color: v.player_color,
          games: v.games,
          residual: v.sumRes / v.games,
        })),
      };
    }

    return { results: [] };
  };

  const db = {
    prepare(sql: string) {
      let bound: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          bound = args;
          return stmt;
        },
        async all<T = unknown>() {
          return execute(sql, bound) as { results: T[] };
        },
        async first<T = unknown>() {
          const res = execute(sql, bound);
          return (res.results[0] as T | undefined) ?? null;
        },
        async run() {
          execute(sql, bound);
          return { success: true };
        },
        _exec() {
          return execute(sql, bound);
        },
      };
      return stmt;
    },
    async batch(stmts: Array<{ _exec: () => unknown }>) {
      return stmts.map((s) => s._exec());
    },
  } as unknown as D1Database;

  return { db, accounts, games, repEvents, mistakes, courses, snapshots };
}

function createEnv(overrides: Partial<Env> = {}) {
  const { bucket, store } = createMockBucket();
  const mockDb = createMockScannerDb();
  const env: Env = {
    DB: mockDb.db,
    BUCKET: bucket,
    DEV_AUTH_BYPASS: 'true',
    ...overrides,
  };
  return { env, bucketStore: store, ...mockDb };
}

describe('Scanner & Coach API routes', () => {
  it('saves and lists linked accounts', async () => {
    const { env } = createEnv();

    const putRes = await app.request(
      '/api/scanner/accounts',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: 'lichess',
          username: 'DrNykterstein',
          timeClasses: ['blitz', 'rapid'],
          fsrsCreditGoodEnabled: true,
        }),
      },
      env,
    );
    expect(putRes.status).toBe(200);
    const putBody = (await putRes.json()) as { account: { id: string; username: string } };
    expect(putBody.account.id).toBe('lichess:drnykterstein');

    const getRes = await app.request('/api/scanner/accounts', {}, env);
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as { accounts: Array<{ id: string }> };
    expect(getBody.accounts).toHaveLength(1);
    expect(getBody.accounts[0]?.id).toBe('lichess:drnykterstein');
  });

  it('syncs games to R2 & D1, filters GET /games, and serves GET /bundles/*', async () => {
    const { env, bucketStore } = createEnv();

    await app.request(
      '/api/scanner/accounts',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform: 'lichess', username: 'testuser' }),
      },
      env,
    );

    const samplePayload = btoa('{"games":[]}');
    const syncRes = await app.request(
      '/api/scanner/sync',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: 'lichess',
          username: 'testuser',
          bundleKey: 'batch-1.json.gz',
          bundleGzipBase64: samplePayload,
          lastSyncMs: 1700000000000,
          games: [
            {
              id: 'lichess:g1',
              platform: 'lichess',
              sourceVerified: true,
              endTime: 1700000001000,
              timeClass: 'blitz',
              playerColor: 'white',
              playerElo: 1800,
              oppElo: 1800,
              result: 1,
              expectedScore: 0.5,
              eco: 'C50',
              pgn: '1. e4 e5',
              movesUci: ['e2e4', 'e7e5'],
            },
            {
              id: 'lichess:g2',
              platform: 'lichess',
              sourceVerified: true,
              endTime: 1700000002000,
              timeClass: 'rapid',
              playerColor: 'black',
              playerElo: 1800,
              oppElo: 1800,
              result: 0,
              expectedScore: 0.5,
              eco: 'B20',
              pgn: '1. e4 c5',
              movesUci: ['e2e4', 'c7c5'],
            },
          ],
        }),
      },
      env,
    );
    expect(syncRes.status).toBe(200);
    expect(bucketStore.has('games/lichess/batch-1.json.gz')).toBe(true);

    const gamesRes = await app.request('/api/scanner/games?color=black&time_class=rapid', {}, env);
    expect(gamesRes.status).toBe(200);
    const gamesBody = (await gamesRes.json()) as { games: Array<{ id: string }>; total: number };
    expect(gamesBody.total).toBe(1);
    expect(gamesBody.games[0]?.id).toBe('lichess:g2');

    const bundleRes = await app.request('/api/scanner/bundles/games/lichess/batch-1.json.gz', {}, env);
    expect(bundleRes.status).toBe(200);
    expect(bundleRes.headers.get('Content-Encoding')).toBe('gzip');
    expect(bundleRes.headers.get('Cache-Control')).toContain('immutable');

    const badBundleRes = await app.request('/api/scanner/bundles/games/../secret.json', {}, env);
    expect(badBundleRes.status).toBe(400);
  });

  it('records repertoire events and aggregates repertoire-report', async () => {
    const { env } = createEnv();

    const now = Date.now();
    const res = await app.request(
      '/api/scanner/repertoire-events',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          events: [
            {
              id: 'ev1',
              gameId: 'lichess:g1',
              ply: 4,
              courseId: 'course-1',
              chapterIdx: 0,
              cardId: 'card-1',
              fenKey: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq -',
              playedUci: 'b8c6',
              expectedUci: 'g8f6',
              outcome: 'wrong',
              fsrsApplied: true,
              gameEndTime: now,
            },
            {
              id: 'ev2',
              gameId: 'lichess:g2',
              ply: 3,
              courseId: 'course-1',
              chapterIdx: 0,
              cardId: null,
              fenKey: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -',
              playedUci: 'f1c4',
              expectedUci: null,
              outcome: 'hole',
              fsrsApplied: false,
              gameEndTime: now - 86_400_000,
            },
          ],
        }),
      },
      env,
    );
    expect(res.status).toBe(200);

    const reportRes = await app.request('/api/scanner/repertoire-report', {}, env);
    expect(reportRes.status).toBe(200);
    const report = (await reportRes.json()) as RepertoireReport;
    expect(report.lapses).toHaveLength(1);
    expect(report.holes).toHaveLength(1);
    expect(report.deviationTrend.totalGames).toBe(2);
    expect(report.deviationTrend.rolling30dRate).toBeCloseTo(0.5, 4);
  });

  it('returns book-evals filtered by TIER0_MIN_DEPTH', async () => {
    const { env, bucketStore } = createEnv();
    const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const fenKey = normalizeFenKey(fen);
    const prefix = stableHash(fenKey).slice(0, 2);

    const shardPayload = {
      [fenKey]: { fenKey, cp: 25, mate: null, depth: 20, source: 'tier0' },
      shallow: { fenKey: 'shallow', cp: 10, mate: null, depth: 12, source: 'tier0' },
    };
    bucketStore.set(
      `static/tier0-opening-evals/${prefix}.json`,
      new TextEncoder().encode(JSON.stringify(shardPayload)).buffer as ArrayBuffer,
    );

    const res = await app.request(
      `/api/scanner/book-evals?fens=${encodeURIComponent(fen)},shallow`,
      {},
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { evals: Record<string, { depth: number }> };
    expect(body.evals[fenKey]?.depth).toBe(20);
    expect(body.evals['shallow']).toBeUndefined();
  });

  it('ingests analysis/batch, computes profile, syncs sys:my-game-mistakes (F9), and auto-disables flagged tags', async () => {
    const { env, snapshots } = createEnv();

    // Seed a game
    await app.request(
      '/api/scanner/sync',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: 'lichess',
          username: 'testuser',
          bundleKey: 'b1.json.gz',
          bundleGzipBase64: btoa('x'),
          games: [
            {
              id: 'lichess:g1',
              platform: 'lichess',
              sourceVerified: true,
              endTime: 1700000001000,
              timeClass: 'blitz',
              playerColor: 'white',
              playerElo: 1800,
              oppElo: 1800,
              result: 0,
              expectedScore: 0.5,
              eco: 'C50',
              pgn: '1. e4 e5',
              movesUci: ['e2e4', 'e7e5'],
            },
          ],
        }),
      },
      env,
    );

    // Tier 2 returns 501 for verified game
    const tier2Res = await app.request(
      '/api/scanner/tier2-eval',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameId: 'lichess:g1', plies: [5] }),
      },
      env,
    );
    expect(tier2Res.status).toBe(501);

    const tacticFen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
    const mistakesInput = Array.from({ length: 10 }, (_, idx) => ({
      id: `m_${idx}`,
      gameId: 'lichess:g1',
      ply: 5 + idx,
      fenKey: normalizeFenKey(tacticFen),
      fen: tacticFen,
      playedUci: 'f1c4',
      bestUci: 'f1b5',
      winPctBefore: 55,
      winPctAfter: 30,
      winPctDrop: 25,
      pvGapWinPct: 18,
      phase: 'opening' as const,
      pawnStructure: 'symmetrical' as const,
      tagId: 'fork' as const,
      isQuietLoss: false,
      isPuzzleEligible: true,
      mistakeCardId: `card_${idx}`,
      userFlaggedWrong: false,
      gameEndTime: 1700000001000 + idx,
      pvUci: ['f1b5', 'a7a6'],
    }));

    const batchRes = await app.request(
      '/api/scanner/analysis/batch',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          batchId: 'batch-a1',
          bundleGzipBase64: btoa('analysis-data'),
          games: [
            {
              gameId: 'lichess:g1',
              analysisVersion: 1,
              maxAdvantageCp: 100,
              minAdvantageCp: -600,
              mistakes: mistakesInput,
            },
          ],
        }),
      },
      env,
    );
    expect(batchRes.status).toBe(200);

    // GET /profile
    const profileRes = await app.request('/api/scanner/profile', {}, env);
    expect(profileRes.status).toBe(200);
    const profile = (await profileRes.json()) as PlayerProfile;
    expect(profile.gamesCount).toBe(1);
    expect(profile.analyzedGamesCount).toBe(1);
    expect(snapshots).toHaveLength(1);

    // Sync mistakes course (F9) -> contentVersion 1 then 2
    const syncCourse1 = await app.request(
      '/api/scanner/mistakes/sync-course',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mistakes: mistakesInput }),
      },
      env,
    );
    expect(syncCourse1.status).toBe(200);
    const sc1 = (await syncCourse1.json()) as { courseId: string; chapterCount: number; contentVersion: number };
    expect(sc1.courseId).toBe(SYSTEM_MISTAKES_COURSE_ID);
    expect(sc1.chapterCount).toBe(1); // deduped by (fenKey, playedUci)
    expect(sc1.contentVersion).toBe(1);

    const syncCourse2 = await app.request(
      '/api/scanner/mistakes/sync-course',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mistakes: mistakesInput }),
      },
      env,
    );
    const sc2 = (await syncCourse2.json()) as { contentVersion: number };
    expect(sc2.contentVersion).toBe(2);

    // Flag 4 out of 10 'fork' mistakes -> 60% precision (< 70%) => autoDisabled = true
    for (let i = 0; i < 4; i++) {
      const flagRes = await app.request(
        `/api/scanner/tags/m_${i}/flag`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ flagged: true }),
        },
        env,
      );
      expect(flagRes.status).toBe(200);
      const stat = (await flagRes.json()) as { autoDisabled: boolean; flaggedWrong: number };
      expect(stat.flaggedWrong).toBe(i + 1);
      expect(stat.autoDisabled).toBe(i === 3);
    }
  });

  it('serves opening recommendations from R2 feature graph', async () => {
    const graph: OpeningFeatureGraph = {
      version: '1.0.0',
      studyStatus: 'preregistered-baseline',
      validated: false,
      sampleSize: 0,
      populationTauSq: { color: 0.01, pawn_structure: 0.01, phase: 0.01, choice_node: 0.01 },
      nodes: [
        {
          id: 'italian-giuoco',
          name: 'Italian Game: Giuoco Piano',
          eco: 'C50',
          color: 'white',
          branchKey: '1.e4 e5',
          movesSan: '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5',
          sharpness: 0.5,
          drawRate: 0.3,
          oppositeCastlingRate: 0.1,
          queenRetentionMove20: 0.6,
          theoryDepth: 8,
          primaryStructures: ['symmetrical'],
          targetStyleVector: { tactical: 0.5, structural: 0.5, endgame: 0.5, attack: 0.5 },
        },
      ],
    };

    const { env, bucketStore } = createEnv();
    bucketStore.set(
      'static/opening-feature-graph.json',
      new TextEncoder().encode(JSON.stringify(graph)).buffer as ArrayBuffer,
    );

    const res = await app.request('/api/scanner/recommendations', {}, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { recommendations: Array<{ node: { id: string } }> };
    expect(body.recommendations).toHaveLength(1);
    expect(body.recommendations[0]?.node.id).toBe('italian-giuoco');
  });

  it('rejects hallucinated AI coach claims (F8) and falls back to template-fallback', async () => {
    const mockAi: NonNullable<Env['AI']> = {
      async run() {
        return {
          response: JSON.stringify({
            claims: [
              {
                tagId: 'fork',
                evidenceIds: ['m_real'],
                severity: 'high',
                summary: 'You missed Nxc7+ winning the rook on a8.', // hallucinated SAN/squares
              },
            ],
          }),
        };
      },
    };

    const { env } = createEnv({ AI: mockAi });

    await app.request(
      '/api/scanner/analysis/batch',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          batchId: 'b-coach',
          bundleGzipBase64: btoa('data'),
          games: [
            {
              gameId: 'lichess:g1',
              analysisVersion: 1,
              maxAdvantageCp: 100,
              minAdvantageCp: -100,
              mistakes: [
                {
                  id: 'm_real',
                  gameId: 'lichess:g1',
                  ply: 10,
                  fenKey: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -',
                  playedUci: 'e7e5',
                  bestUci: 'c7c5',
                  winPctBefore: 50,
                  winPctAfter: 35,
                  winPctDrop: 15,
                  pvGapWinPct: 18,
                  phase: 'opening',
                  pawnStructure: 'symmetrical',
                  tagId: 'fork',
                  isQuietLoss: false,
                  isPuzzleEligible: true,
                  mistakeCardId: null,
                  userFlaggedWrong: false,
                  gameEndTime: 1700000001000,
                },
              ],
            },
          ],
        }),
      },
      env,
    );

    const res = await app.request(
      '/api/scanner/coach-report',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceRefresh: true }),
      },
      env,
    );
    expect(res.status).toBe(200);
    const report = (await res.json()) as {
      provider: string;
      fallbackReason?: string;
      claims: Array<{ tagId: string }>;
    };
    expect(report.provider).toBe('template-fallback');
    expect(report.fallbackReason).toContain('validation-layer-3');
    expect(report.claims[0]?.tagId).toBe('fork');
  });

  it('serves bundled recommendations without R2 upload, preserves cached coachReport across profile/insights GETs, and lists mistakes', async () => {
    const { env } = createEnv();

    // No R2 upload: /recommendations still returns populated nodes from DEFAULT_OPENING_FEATURE_GRAPH
    const recRes = await app.request('/api/scanner/recommendations', {}, env);
    expect(recRes.status).toBe(200);
    const recBody = (await recRes.json()) as {
      recommendations: Array<{ node: { id: string } }>;
      studyStatus: string;
      validated: boolean;
    };
    expect(recBody.recommendations.length).toBeGreaterThan(0);
    expect(recBody.studyStatus).toBe('preregistered-baseline');
    expect(recBody.validated).toBe(false);

    // Ingest a mistake, generate coach report, then hit GET /profile and GET /insights
    await app.request(
      '/api/scanner/analysis/batch',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          batchId: 'b-preserve',
          bundleGzipBase64: btoa('data'),
          games: [
            {
              gameId: 'lichess:g1',
              analysisVersion: 1,
              maxAdvantageCp: 100,
              minAdvantageCp: -100,
              mistakes: [
                {
                  id: 'm_preserve',
                  gameId: 'lichess:g1',
                  ply: 10,
                  fenKey: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -',
                  playedUci: 'e7e5',
                  bestUci: 'c7c5',
                  winPctBefore: 50,
                  winPctAfter: 35,
                  winPctDrop: 15,
                  pvGapWinPct: 18,
                  phase: 'opening',
                  pawnStructure: 'symmetrical',
                  tagId: 'fork',
                  isQuietLoss: false,
                  isPuzzleEligible: true,
                  mistakeCardId: null,
                  userFlaggedWrong: false,
                  gameEndTime: 1700000001000,
                },
              ],
            },
          ],
        }),
      },
      env,
    );

    const coachRes = await app.request(
      '/api/scanner/coach-report',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceRefresh: true }),
      },
      env,
    );
    expect(coachRes.status).toBe(200);

    // GET /profile must NOT wipe cached coach_report_json
    const profRes = await app.request('/api/scanner/profile', {}, env);
    expect(profRes.status).toBe(200);

    const insightsRes = await app.request('/api/scanner/insights', {}, env);
    expect(insightsRes.status).toBe(200);
    const insightsBody = (await insightsRes.json()) as {
      coachReport: { claims: Array<{ tagId: string }> } | null;
      recommendations: Array<{ node: { id: string } }>;
    };
    expect(insightsBody.coachReport).not.toBeNull();
    expect(insightsBody.coachReport?.claims[0]?.tagId).toBe('fork');
    expect(insightsBody.recommendations.length).toBeGreaterThan(0);

    const mistakesRes = await app.request('/api/scanner/mistakes?limit=50', {}, env);
    expect(mistakesRes.status).toBe(200);
    const mistakesBody = (await mistakesRes.json()) as { mistakes: Array<{ id: string }> };
    expect(mistakesBody.mistakes.map((m) => m.id)).toContain('m_preserve');
  });
});
