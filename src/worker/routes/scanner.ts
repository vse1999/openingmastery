import { Hono } from 'hono';
import type { Env } from '../env';
import {
  CHAPTER_CHUNK_SIZE,
  SYSTEM_MISTAKES_COURSE_ID,
  type ChapterData,
  type ChapterMeta,
  type CoachReport,
  type CourseColor,
  type CourseIndex,
  type ImportedGameSummary,
  type LinkedAccount,
  type MistakeEventRecord,
  type MistakeTagId,
  type OpeningFeatureGraph,
  type Platform,
  type PlayerProfile,
  type RepertoireOutcome,
  type RepertoireReport,
  type TagPrecisionStat,
  type Tier0EvalEntry,
  type TimeClass,
} from '@shared/types';
import {
  analysisBatchSchema,
  flagTagSchema,
  repertoireEventsBatchSchema,
  saveAccountSchema,
  syncGamesBatchSchema,
  syncMistakesCourseSchema,
  tier2EvalRequestSchema,
} from '@shared/validation';
import { TIER0_MIN_DEPTH } from '@shared/eval';
import { canonicalizeFenKey, stableHash } from '@shared/hash';
import { buildMistakePuzzleChapter } from '@shared/puzzles';
import { isTagAutoDisabled } from '@shared/taggers/index';
import {
  computeTheoryCapacity,
  matchChoiceNodeRecommendations,
  type PlayedEcoStat,
} from '@shared/recommender/choiceNodeMatcher';
import { DEFAULT_OPENING_FEATURE_GRAPH } from '@shared/recommender/defaultOpeningGraph';
import {
  coachRoutes,
  computePlayerProfileFromDb,
  loadMistakeEventsFromDb,
} from './coach';

export const scannerRoutes = new Hono<{ Bindings: Env }>();

const MAX_STATEMENTS_PER_BATCH = 50;

function decodeBase64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function runBatchChunked(
  db: D1Database,
  stmts: D1PreparedStatement[],
): Promise<void> {
  for (let i = 0; i < stmts.length; i += MAX_STATEMENTS_PER_BATCH) {
    const chunk = stmts.slice(i, i + MAX_STATEMENTS_PER_BATCH);
    if (chunk.length > 0) {
      await db.batch(chunk);
    }
  }
}

function parseTimeClasses(raw: string): TimeClass[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed as TimeClass[];
    }
  } catch {
    // fallback
  }
  return ['blitz', 'rapid', 'classical'];
}

interface LinkedAccountDbRow {
  id: string;
  platform: string;
  username: string;
  last_sync_ms: number | null;
  current_month_etag: string | null;
  time_classes_json: string;
  fsrs_credit_good_enabled: number;
  updated_at: number;
}

function mapLinkedAccountRow(row: LinkedAccountDbRow): LinkedAccount {
  return {
    id: row.id,
    platform: row.platform as Platform,
    username: row.username,
    lastSyncMs: row.last_sync_ms,
    currentMonthEtag: row.current_month_etag,
    timeClasses: parseTimeClasses(row.time_classes_json),
    fsrsCreditGoodEnabled: Boolean(row.fsrs_credit_good_enabled),
    updatedAt: row.updated_at,
  };
}

scannerRoutes.get('/accounts', async (c) => {
  const res = await c.env.DB.prepare(
    `SELECT id, platform, username, last_sync_ms, current_month_etag, time_classes_json,
            fsrs_credit_good_enabled, updated_at
     FROM linked_accounts
     ORDER BY updated_at DESC`,
  ).all<LinkedAccountDbRow>();

  const accounts = (res.results ?? []).map(mapLinkedAccountRow);
  return c.json({ accounts });
});

scannerRoutes.put('/accounts', async (c) => {
  const rawBody = await c.req.json().catch(() => null);
  const parsed = saveAccountSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Invalid account payload', details: parsed.error.issues }, 400);
  }

  const { platform, username, timeClasses, fsrsCreditGoodEnabled } = parsed.data;
  const id = `${platform}:${username.toLowerCase()}`;
  const now = Date.now();
  const timeClassesJson = JSON.stringify(timeClasses);

  await c.env.DB.prepare(
    `INSERT INTO linked_accounts (id, platform, username, time_classes_json, fsrs_credit_good_enabled, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       username = excluded.username,
       time_classes_json = excluded.time_classes_json,
       fsrs_credit_good_enabled = excluded.fsrs_credit_good_enabled,
       updated_at = excluded.updated_at`,
  )
    .bind(id, platform, username, timeClassesJson, fsrsCreditGoodEnabled ? 1 : 0, now)
    .run();

  const row = await c.env.DB.prepare(
    `SELECT id, platform, username, last_sync_ms, current_month_etag, time_classes_json,
            fsrs_credit_good_enabled, updated_at
     FROM linked_accounts
     WHERE id = ?`,
  )
    .bind(id)
    .first<LinkedAccountDbRow>();

  return c.json({
    account: row
      ? mapLinkedAccountRow(row)
      : {
          id,
          platform,
          username,
          lastSyncMs: null,
          currentMonthEtag: null,
          timeClasses,
          fsrsCreditGoodEnabled,
          updatedAt: now,
        },
  });
});

scannerRoutes.post('/sync', async (c) => {
  const rawBody = await c.req.json().catch(() => null);
  const parsed = syncGamesBatchSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Invalid sync payload', details: parsed.error.issues }, 400);
  }

  const { platform, username, bundleKey, bundleGzipBase64, lastSyncMs, currentMonthEtag, games } =
    parsed.data;

  if (bundleKey.includes('..')) {
    return c.json({ error: 'Invalid bundleKey' }, 400);
  }

  const r2Key = bundleKey.startsWith('games/') ? bundleKey : `games/${platform}/${bundleKey}`;
  const gzipBytes = decodeBase64ToUint8Array(bundleGzipBase64);
  await c.env.BUCKET.put(r2Key, gzipBytes.buffer as ArrayBuffer);

  const now = Date.now();
  const ROWS_PER_STMT = 5; // 5 * 16 = 80 params (< 100 D1 param limit)
  const stmts: D1PreparedStatement[] = [];

  for (let i = 0; i < games.length; i += ROWS_PER_STMT) {
    const slice = games.slice(i, i + ROWS_PER_STMT);
    const placeholders = slice
      .map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .join(', ');
    const bindings: Array<string | number | null> = [];
    for (const g of slice) {
      bindings.push(
        g.id,
        g.platform,
        g.sourceVerified ? 1 : 0,
        g.endTime,
        g.timeClass,
        g.playerColor,
        g.playerElo,
        g.oppElo,
        g.result,
        g.expectedScore,
        g.eco,
        r2Key,
        null,
        1,
        'pending',
        now,
      );
    }
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO imported_games (
           id, platform, source_verified, end_time, time_class, player_color,
           player_elo, opp_elo, result, expected_score, eco, r2_pgn_key,
           r2_analysis_key, analysis_version, analysis_status, created_at
         ) VALUES ${placeholders}
         ON CONFLICT(id) DO UPDATE SET
           r2_pgn_key = excluded.r2_pgn_key,
           eco = COALESCE(excluded.eco, imported_games.eco)`,
      ).bind(...bindings),
    );
  }

  stmts.push(c.env.DB.prepare(`DELETE FROM player_profile_snapshots`));

  await runBatchChunked(c.env.DB, stmts);

  const accountId = `${platform}:${username.toLowerCase()}`;
  await c.env.DB.prepare(
    `UPDATE linked_accounts
     SET last_sync_ms = COALESCE(?, last_sync_ms),
         current_month_etag = COALESCE(?, current_month_etag),
         updated_at = ?
     WHERE id = ?`,
  )
    .bind(lastSyncMs ?? null, currentMonthEtag ?? null, now, accountId)
    .run();

  return c.json({
    syncedCount: games.length,
    bundleKey: r2Key,
  });
});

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

scannerRoutes.get('/games', async (c) => {
  const rawLimit = Number(c.req.query('limit') ?? '50');
  const rawOffset = Number(c.req.query('offset') ?? '0');
  const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.trunc(rawLimit))) : 50;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.trunc(rawOffset)) : 0;

  const color = c.req.query('color');
  const status = c.req.query('status');
  const timeClass = c.req.query('time_class');

  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (color === 'white' || color === 'black') {
    conditions.push('player_color = ?');
    params.push(color);
  }
  if (status === 'pending' || status === 'rep_done' || status === 'analyzed') {
    conditions.push('analysis_status = ?');
    params.push(status);
  }
  if (timeClass && timeClass.trim().length > 0) {
    conditions.push('time_class = ?');
    params.push(timeClass.trim());
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countRow = await c.env.DB.prepare(
    `SELECT COUNT(*) AS total FROM imported_games ${whereClause}`,
  )
    .bind(...params)
    .first<{ total: number }>();

  const rowsRes = await c.env.DB.prepare(
    `SELECT id, platform, source_verified, end_time, time_class, player_color,
            player_elo, opp_elo, result, expected_score, eco, r2_pgn_key,
            r2_analysis_key, analysis_version, analysis_status,
            max_advantage_cp, min_advantage_cp, created_at
     FROM imported_games
     ${whereClause}
     ORDER BY end_time DESC
     LIMIT ? OFFSET ?`,
  )
    .bind(...params, limit, offset)
    .all<ImportedGameRow>();

  const games: ImportedGameSummary[] = (rowsRes.results ?? []).map((r) => ({
    id: r.id,
    platform: r.platform as Platform,
    sourceVerified: Boolean(r.source_verified),
    endTime: r.end_time,
    timeClass: r.time_class,
    playerColor: r.player_color as 'white' | 'black',
    playerElo: r.player_elo,
    oppElo: r.opp_elo,
    result: r.result,
    expectedScore: r.expected_score,
    eco: r.eco,
    r2PgnKey: r.r2_pgn_key,
    r2AnalysisKey: r.r2_analysis_key,
    analysisVersion: r.analysis_version,
    analysisStatus: r.analysis_status as ImportedGameSummary['analysisStatus'],
    maxAdvantageCp: r.max_advantage_cp,
    minAdvantageCp: r.min_advantage_cp,
    createdAt: r.created_at,
  }));

  return c.json({
    games,
    total: countRow?.total ?? games.length,
    limit,
    offset,
  });
});

scannerRoutes.get('/bundles/*', async (c) => {
  const marker = '/bundles/';
  const idx = c.req.path.indexOf(marker);
  const rawKey = idx >= 0 ? c.req.path.slice(idx + marker.length) : '';
  const key = decodeURIComponent(rawKey);

  if (
    !key ||
    key.includes('..') ||
    (!key.startsWith('games/') && !key.startsWith('analysis/'))
  ) {
    return c.json({ error: 'Invalid bundle key' }, 400);
  }

  const obj = await c.env.BUCKET.get(key);
  if (!obj) {
    return c.json({ error: 'Bundle not found' }, 404);
  }

  const headers = new Headers();
  headers.set('Cache-Control', 'private, max-age=31536000, immutable');
  headers.set('Content-Type', 'application/json');
  const isGzip = key.endsWith('.gz');
  if (isGzip) {
    headers.set('Content-Encoding', 'gzip');
  }

  const init: ResponseInit & { encodeBody?: 'automatic' | 'manual' } = {
    status: 200,
    headers,
    ...(isGzip ? { encodeBody: 'manual' as const } : {}),
  };

  return new Response(obj.body, init);
});

scannerRoutes.post('/repertoire-events', async (c) => {
  const rawBody = await c.req.json().catch(() => null);
  const parsed = repertoireEventsBatchSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Invalid repertoire events', details: parsed.error.issues }, 400);
  }

  const { events } = parsed.data;
  const ROWS_PER_STMT = 8; // 8 * 12 = 96 params (< 100)
  const stmts: D1PreparedStatement[] = [];

  for (let i = 0; i < events.length; i += ROWS_PER_STMT) {
    const slice = events.slice(i, i + ROWS_PER_STMT);
    const placeholders = slice.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
    const bindings: Array<string | number | null> = [];
    for (const ev of slice) {
      bindings.push(
        ev.id,
        ev.gameId,
        ev.ply,
        ev.courseId,
        ev.chapterIdx,
        ev.cardId,
        ev.fenKey,
        ev.playedUci,
        ev.expectedUci,
        ev.outcome,
        ev.fsrsApplied ? 1 : 0,
        ev.gameEndTime,
      );
    }
    stmts.push(
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO game_repertoire_events (
           id, game_id, ply, course_id, chapter_idx, card_id, fen_key,
           played_uci, expected_uci, outcome, fsrs_applied, game_end_time
         ) VALUES ${placeholders}`,
      ).bind(...bindings),
    );
  }

  const gameIds = Array.from(new Set(events.map((ev) => ev.gameId)));
  const ID_CHUNK_SIZE = 50;
  for (let i = 0; i < gameIds.length; i += ID_CHUNK_SIZE) {
    const idSlice = gameIds.slice(i, i + ID_CHUNK_SIZE);
    const placeholders = idSlice.map(() => '?').join(', ');
    stmts.push(
      c.env.DB.prepare(
        `UPDATE imported_games
         SET analysis_status = 'rep_done'
         WHERE id IN (${placeholders}) AND analysis_status = 'pending'`,
      ).bind(...idSlice),
    );
  }

  stmts.push(c.env.DB.prepare(`DELETE FROM player_profile_snapshots`));

  await runBatchChunked(c.env.DB, stmts);

  return c.json({ insertedCount: events.length, gamesUpdated: gameIds.length });
});

interface RepertoireEventDbRow {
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

scannerRoutes.get('/repertoire-report', async (c) => {
  const res = await c.env.DB.prepare(
    `SELECT id, game_id, ply, course_id, chapter_idx, card_id, fen_key,
            played_uci, expected_uci, outcome, fsrs_applied, game_end_time
     FROM game_repertoire_events
     ORDER BY game_end_time DESC`,
  ).all<RepertoireEventDbRow>();

  const rows = res.results ?? [];

  const firstReviewRow = await c.env.DB.prepare(
    `SELECT MIN(timestamp) AS first_ts FROM review_log`,
  ).first<{ first_ts: number | null }>();
  const firstDrillTs = firstReviewRow?.first_ts ?? null;

  const lapseMap = new Map<string, RepertoireReport['lapses'][number]>();
  const unstudiedMap = new Map<string, RepertoireReport['unstudied'][number]>();
  const holeMap = new Map<string, RepertoireReport['holes'][number]>();

  const gameStats = new Map<
    string,
    { gameEndTime: number; hasDeviation: boolean; hasFsrsApplied: boolean }
  >();

  for (const r of rows) {
    const outcome = r.outcome as RepertoireOutcome;

    const existingGame = gameStats.get(r.game_id);
    if (existingGame) {
      if (outcome === 'wrong') existingGame.hasDeviation = true;
      if (r.fsrs_applied) existingGame.hasFsrsApplied = true;
    } else {
      gameStats.set(r.game_id, {
        gameEndTime: r.game_end_time,
        hasDeviation: outcome === 'wrong',
        hasFsrsApplied: Boolean(r.fsrs_applied),
      });
    }

    if (outcome === 'wrong') {
      const key = `${r.course_id ?? ''}:${r.fen_key}:${r.played_uci}`;
      const existing = lapseMap.get(key);
      if (existing) {
        existing.count += 1;
        if (r.game_end_time > existing.lastSeen) {
          existing.lastSeen = r.game_end_time;
          existing.sampleGameId = r.game_id;
        }
      } else {
        lapseMap.set(key, {
          fenKey: r.fen_key,
          courseId: r.course_id ?? '',
          chapterIdx: r.chapter_idx,
          cardId: r.card_id,
          expectedUci: r.expected_uci,
          playedUci: r.played_uci,
          count: 1,
          lastSeen: r.game_end_time,
          sampleGameId: r.game_id,
        });
      }
    } else if (outcome === 'unstudied') {
      const key = `${r.course_id ?? ''}:${r.fen_key}:${r.expected_uci ?? ''}`;
      const existing = unstudiedMap.get(key);
      if (existing) {
        existing.count += 1;
        if (r.game_end_time > existing.lastSeen) {
          existing.lastSeen = r.game_end_time;
          existing.sampleGameId = r.game_id;
        }
      } else {
        unstudiedMap.set(key, {
          fenKey: r.fen_key,
          courseId: r.course_id ?? '',
          chapterIdx: r.chapter_idx,
          expectedUci: r.expected_uci,
          count: 1,
          lastSeen: r.game_end_time,
          sampleGameId: r.game_id,
        });
      }
    } else if (outcome === 'hole') {
      const key = `${r.course_id ?? ''}:${r.fen_key}:${r.played_uci}`;
      const existing = holeMap.get(key);
      if (existing) {
        existing.count += 1;
        if (r.game_end_time > existing.lastSeen) {
          existing.lastSeen = r.game_end_time;
          existing.sampleGameId = r.game_id;
        }
      } else {
        holeMap.set(key, {
          fenKey: r.fen_key,
          courseId: r.course_id,
          chapterIdx: r.chapter_idx,
          opponentMoveUci: r.played_uci,
          count: 1,
          lastSeen: r.game_end_time,
          sampleGameId: r.game_id,
        });
      }
    }
  }

  const now = Date.now();
  const thirtyDaysAgo = now - 30 * 86_400_000;
  let games30d = 0;
  let devs30d = 0;
  let preGames = 0;
  let preDevs = 0;
  let postGames = 0;
  let postDevs = 0;
  const dailyMap = new Map<string, { games: number; deviations: number }>();

  for (const g of gameStats.values()) {
    if (g.gameEndTime >= thirtyDaysAgo) {
      games30d += 1;
      if (g.hasDeviation) devs30d += 1;
    }

    if (firstDrillTs !== null) {
      if (g.gameEndTime < firstDrillTs) {
        preGames += 1;
        if (g.hasDeviation) preDevs += 1;
      } else {
        postGames += 1;
        if (g.hasDeviation) postDevs += 1;
      }
    }

    const dateStr = new Date(g.gameEndTime).toISOString().slice(0, 10);
    const day = dailyMap.get(dateStr);
    if (day) {
      day.games += 1;
      if (g.hasDeviation) day.deviations += 1;
    } else {
      dailyMap.set(dateStr, { games: 1, deviations: g.hasDeviation ? 1 : 0 });
    }
  }

  const series = Array.from(dailyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, d]) => ({
      date,
      games: d.games,
      deviations: d.deviations,
      rate: d.games > 0 ? d.deviations / d.games : 0,
    }));

  const report: RepertoireReport = {
    lapses: Array.from(lapseMap.values()).sort(
      (a, b) => b.count - a.count || b.lastSeen - a.lastSeen,
    ),
    unstudied: Array.from(unstudiedMap.values()).sort(
      (a, b) => b.count - a.count || b.lastSeen - a.lastSeen,
    ),
    holes: Array.from(holeMap.values()).sort(
      (a, b) => b.count - a.count || b.lastSeen - a.lastSeen,
    ),
    deviationTrend: {
      rolling30dRate: games30d > 0 ? devs30d / games30d : null,
      preDrillRate: preGames > 0 ? preDevs / preGames : null,
      postDrillRate: postGames > 0 ? postDevs / postGames : null,
      totalGames: gameStats.size,
      series,
    },
  };

  return c.json(report);
});

scannerRoutes.get('/book-evals', async (c) => {
  const fensParam = c.req.query('fens') ?? '';
  if (!fensParam.trim()) {
    return c.json({ evals: {} });
  }

  const fenList = fensParam
    .split(',')
    .map((f) => f.trim())
    .filter((f) => f.length > 0);

  if (fenList.length > 50) {
    return c.json({ error: 'Maximum 50 FENs allowed per request' }, 400);
  }

  const shardToFenKeys = new Map<string, string[]>();
  for (const fen of fenList) {
    const fenKey = canonicalizeFenKey(fen);
    const prefix = stableHash(fenKey).slice(0, 2);
    const list = shardToFenKeys.get(prefix);
    if (list) {
      list.push(fenKey);
    } else {
      shardToFenKeys.set(prefix, [fenKey]);
    }
  }

  const evals: Record<string, Tier0EvalEntry> = {};

  for (const [prefix, fenKeys] of shardToFenKeys.entries()) {
    const obj = await c.env.BUCKET.get(`static/tier0-opening-evals/${prefix}.json`);
    if (!obj) continue;

    try {
      const shardData = (await obj.json()) as
        | Record<string, Tier0EvalEntry>
        | { evals?: Record<string, Tier0EvalEntry> };

      const entriesMap: Record<string, Tier0EvalEntry> =
        'evals' in shardData && shardData.evals && typeof shardData.evals === 'object'
          ? (shardData.evals as Record<string, Tier0EvalEntry>)
          : (shardData as Record<string, Tier0EvalEntry>);

      for (const fk of fenKeys) {
        const entry = entriesMap[fk];
        if (entry && entry.depth >= TIER0_MIN_DEPTH) {
          evals[fk] = entry;
        }
      }
    } catch {
      // Ignore malformed shard
    }
  }

  return c.json({ evals });
});

scannerRoutes.post('/analysis/batch', async (c) => {
  const rawBody = await c.req.json().catch(() => null);
  const parsed = analysisBatchSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Invalid analysis batch payload', details: parsed.error.issues }, 400);
  }

  const { batchId, bundleGzipBase64, games } = parsed.data;
  if (batchId.includes('..') || batchId.includes('/')) {
    return c.json({ error: 'Invalid batchId' }, 400);
  }

  const r2Key = `analysis/${batchId}.json.gz`;
  const gzipBytes = decodeBase64ToUint8Array(bundleGzipBase64);
  await c.env.BUCKET.put(r2Key, gzipBytes.buffer as ArrayBuffer);

  const stmts: D1PreparedStatement[] = [];
  const allMistakes = [];

  for (const g of games) {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE imported_games
         SET analysis_status = 'analyzed',
             r2_analysis_key = ?,
             analysis_version = ?,
             max_advantage_cp = ?,
             min_advantage_cp = ?
         WHERE id = ?`,
      ).bind(r2Key, g.analysisVersion, g.maxAdvantageCp, g.minAdvantageCp, g.gameId),
    );
    for (const m of g.mistakes) {
      allMistakes.push(m);
    }
  }

  const ROWS_PER_STMT = 5; // 5 * 18 = 90 params (< 100 D1 param limit)
  for (let i = 0; i < allMistakes.length; i += ROWS_PER_STMT) {
    const slice = allMistakes.slice(i, i + ROWS_PER_STMT);
    const placeholders = slice
      .map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .join(', ');
    const bindings: Array<string | number | null> = [];
    for (const m of slice) {
      bindings.push(
        m.id,
        m.gameId,
        m.ply,
        m.fenKey,
        m.playedUci,
        m.bestUci,
        m.winPctBefore,
        m.winPctAfter,
        m.winPctDrop,
        m.pvGapWinPct,
        m.phase,
        m.pawnStructure,
        m.tagId,
        m.isQuietLoss ? 1 : 0,
        m.isPuzzleEligible ? 1 : 0,
        m.mistakeCardId,
        m.userFlaggedWrong ? 1 : 0,
        m.gameEndTime,
      );
    }
    stmts.push(
      c.env.DB.prepare(
        `INSERT OR REPLACE INTO mistake_events (
           id, game_id, ply, fen_key, played_uci, best_uci, win_pct_before, win_pct_after,
           win_pct_drop, pv_gap_win_pct, phase, pawn_structure, tag_id, is_quiet_loss,
           is_puzzle_eligible, mistake_card_id, user_flagged_wrong, game_end_time
         ) VALUES ${placeholders}`,
      ).bind(...bindings),
    );
  }

  stmts.push(c.env.DB.prepare(`DELETE FROM player_profile_snapshots`));

  await runBatchChunked(c.env.DB, stmts);

  return c.json({
    batchId,
    r2Key,
    gamesUpdated: games.length,
    mistakesInserted: allMistakes.length,
  });
});

scannerRoutes.post('/tier2-eval', async (c) => {
  const rawBody = await c.req.json().catch(() => null);
  const parsed = tier2EvalRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Invalid tier2-eval request', details: parsed.error.issues }, 400);
  }

  const row = await c.env.DB.prepare(
    `SELECT id, source_verified FROM imported_games WHERE id = ?`,
  )
    .bind(parsed.data.gameId)
    .first<{ id: string; source_verified: number }>();

  if (!row) {
    return c.json({ error: 'Game not found' }, 404);
  }
  if (!row.source_verified) {
    return c.json({ error: 'Game is not source-verified' }, 403);
  }

  return c.json(
    {
      error: 'Server-side Tier 2 requires Track B Containers; use browser WASM Tier 2 in Track A.',
    },
    501,
  );
});

interface ProfileSnapshotRow {
  id: string;
  computed_at: number;
  games_count: number;
  profile_json: string;
  coach_report_json: string | null;
}

async function getOrComputeProfileWithSnapshot(
  db: D1Database,
  force = false,
): Promise<{ profile: PlayerProfile; coachReport: CoachReport | null }> {
  if (!force) {
    const [latestSnapshot, countRow] = await Promise.all([
      db
        .prepare(
          `SELECT id, computed_at, games_count, profile_json, coach_report_json
           FROM player_profile_snapshots
           ORDER BY computed_at DESC
           LIMIT 1`,
        )
        .first<ProfileSnapshotRow>(),
      db.prepare(`SELECT COUNT(*) AS total FROM imported_games`).first<{ total: number }>(),
    ]);

    const totalGames = countRow?.total ?? 0;
    if (latestSnapshot && latestSnapshot.games_count === totalGames) {
      try {
        const profile = JSON.parse(latestSnapshot.profile_json) as PlayerProfile;
        let coachReport: CoachReport | null = null;
        if (latestSnapshot.coach_report_json) {
          try {
            coachReport = JSON.parse(latestSnapshot.coach_report_json) as CoachReport;
          } catch {
            coachReport = null;
          }
        }
        return { profile, coachReport };
      } catch {
        // Corrupted snapshot JSON: fall through to recompute
      }
    }
  }

  const { profile } = await computePlayerProfileFromDb(db);
  const snapshotId = `snap_${profile.computedAt}_${Math.random().toString(36).slice(2, 8)}`;
  await db
    .prepare(
      `INSERT INTO player_profile_snapshots (id, computed_at, games_count, profile_json, coach_report_json, model_version)
       VALUES (?, ?, ?, ?, NULL, ?)`,
    )
    .bind(snapshotId, profile.computedAt, profile.gamesCount, JSON.stringify(profile), 'fh-v1')
    .run();

  await db
    .prepare(
      `DELETE FROM player_profile_snapshots
       WHERE id NOT IN (
         SELECT id FROM player_profile_snapshots ORDER BY computed_at DESC LIMIT 20
       )`,
    )
    .run();

  return { profile, coachReport: null };
}

scannerRoutes.get('/profile', async (c) => {
  const force = c.req.query('force') === '1';
  const { profile } = await getOrComputeProfileWithSnapshot(c.env.DB, force);
  return c.json(profile);
});

scannerRoutes.get('/mistakes', async (c) => {
  const rawLimit = Number(c.req.query('limit') ?? '100');
  const limit = Number.isFinite(rawLimit) ? Math.min(500, Math.max(1, Math.trunc(rawLimit))) : 100;
  const mistakes = await loadMistakeEventsFromDb(c.env.DB, limit);
  return c.json({ mistakes });
});

scannerRoutes.post('/mistakes/sync-course', async (c) => {
  let rawBody: unknown = {};
  try {
    const text = await c.req.text();
    if (text.trim().length > 0) {
      rawBody = JSON.parse(text);
    }
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = syncMistakesCourseSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Invalid sync-course payload', details: parsed.error.issues }, 400);
  }

  let mistakes: MistakeEventRecord[];
  if (parsed.data.mistakes && parsed.data.mistakes.length > 0) {
    mistakes = parsed.data.mistakes.map((m) => ({
      id: m.id,
      gameId: m.gameId,
      ply: m.ply,
      fenKey: m.fenKey,
      fen: m.fen,
      playedUci: m.playedUci,
      bestUci: m.bestUci,
      winPctBefore: m.winPctBefore,
      winPctAfter: m.winPctAfter,
      winPctDrop: m.winPctDrop,
      pvGapWinPct: m.pvGapWinPct,
      phase: m.phase,
      pawnStructure: m.pawnStructure,
      tagId: m.tagId,
      isQuietLoss: m.isQuietLoss,
      isPuzzleEligible: m.isPuzzleEligible,
      mistakeCardId: m.mistakeCardId,
      userFlaggedWrong: m.userFlaggedWrong,
      gameEndTime: m.gameEndTime,
      pvUci: m.pvUci,
      alternativeUcis: m.alternativeUcis,
    }));
  } else {
    mistakes = (await loadMistakeEventsFromDb(c.env.DB, 500)).filter(
      (m) => m.isPuzzleEligible && !m.userFlaggedWrong,
    );
  }

  // Dedupe by (fenKey, playedUci) with recurrence count
  const deduped = new Map<string, { mistake: MistakeEventRecord; count: number }>();
  for (const m of mistakes) {
    if (!m.isPuzzleEligible || m.userFlaggedWrong) continue;
    const key = `${m.fenKey}:${m.playedUci}`;
    const existing = deduped.get(key);
    if (existing) {
      existing.count += 1;
      if (m.gameEndTime > existing.mistake.gameEndTime) {
        existing.mistake = m;
      }
    } else {
      deduped.set(key, { mistake: m, count: 1 });
    }
  }

  const builtChapters: ChapterData[] = [];
  let chapterIdx = 0;
  for (const entry of deduped.values()) {
    const ch = buildMistakePuzzleChapter(entry.mistake, chapterIdx, entry.count);
    if (ch) {
      builtChapters.push(ch);
      chapterIdx += 1;
    }
  }

  const existingCourse = await c.env.DB.prepare(
    `SELECT id, content_version, created_at FROM courses WHERE id = ?`,
  )
    .bind(SYSTEM_MISTAKES_COURSE_ID)
    .first<{ id: string; content_version: number | null; created_at: number }>();

  const now = Date.now();
  const createdAt = existingCourse?.created_at ?? now;
  const contentVersion = existingCourse ? (existingCourse.content_version ?? 1) + 1 : 1;

  const chapterMetas: ChapterMeta[] = builtChapters.map((ch) => ({
    idx: ch.idx,
    id: ch.id,
    title: ch.title,
    headers: ch.headers,
    detectedColor: ch.detectedColor as CourseColor,
    colorOverride: null,
    lineCount: ch.lineCount,
    isExercise: ch.isExercise,
    startFen: ch.startFen,
    moveCount: 1,
  }));

  const courseIndex: CourseIndex = {
    id: SYSTEM_MISTAKES_COURSE_ID,
    name: 'My Game Mistakes',
    color: 'both',
    kind: 'system',
    createdAt,
    updatedAt: now,
    chunkSize: CHAPTER_CHUNK_SIZE,
    contentVersion,
    chapters: chapterMetas,
  };

  await c.env.BUCKET.put(
    `courses/${SYSTEM_MISTAKES_COURSE_ID}/index.json`,
    JSON.stringify(courseIndex),
  );

  const chunkCount = Math.max(1, Math.ceil(builtChapters.length / CHAPTER_CHUNK_SIZE));
  for (let chunkIdx = 0; chunkIdx < chunkCount; chunkIdx++) {
    const slice = builtChapters.slice(
      chunkIdx * CHAPTER_CHUNK_SIZE,
      (chunkIdx + 1) * CHAPTER_CHUNK_SIZE,
    );
    await c.env.BUCKET.put(
      `courses/${SYSTEM_MISTAKES_COURSE_ID}/chunks/${chunkIdx}.json`,
      JSON.stringify(slice),
    );
  }

  const stmts: D1PreparedStatement[] = [];
  if (existingCourse) {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE courses
         SET chapter_count = ?, line_count = ?, updated_at = ?, content_version = ?, kind = 'system'
         WHERE id = ?`,
      ).bind(builtChapters.length, builtChapters.length, now, contentVersion, SYSTEM_MISTAKES_COURSE_ID),
    );
  } else {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO courses (id, name, color, chapter_count, line_count, created_at, updated_at, content_version, kind)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'system')`,
      ).bind(
        SYSTEM_MISTAKES_COURSE_ID,
        'My Game Mistakes',
        'both',
        builtChapters.length,
        builtChapters.length,
        createdAt,
        now,
        contentVersion,
      ),
    );
  }

  stmts.push(
    c.env.DB.prepare(`DELETE FROM chapters WHERE course_id = ?`).bind(SYSTEM_MISTAKES_COURSE_ID),
  );

  const ROWS_PER_STMT = 10; // 10 * 8 = 80 params (< 100)
  for (let i = 0; i < chapterMetas.length; i += ROWS_PER_STMT) {
    const slice = chapterMetas.slice(i, i + ROWS_PER_STMT);
    const placeholders = slice.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
    const bindings: Array<string | number | null> = [];
    for (const ch of slice) {
      bindings.push(
        ch.id,
        SYSTEM_MISTAKES_COURSE_ID,
        ch.idx,
        ch.title,
        ch.detectedColor,
        ch.colorOverride,
        ch.lineCount,
        ch.isExercise ? 1 : 0,
      );
    }
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO chapters (id, course_id, idx, title, detected_color, color_override, line_count, is_exercise)
         VALUES ${placeholders}`,
      ).bind(...bindings),
    );
  }

  stmts.push(c.env.DB.prepare(`DELETE FROM player_profile_snapshots`));

  await runBatchChunked(c.env.DB, stmts);

  return c.json({
    courseId: SYSTEM_MISTAKES_COURSE_ID,
    chapterCount: builtChapters.length,
    contentVersion,
  });
});

scannerRoutes.post('/tags/:tagEventId/flag', async (c) => {
  const tagEventId = c.req.param('tagEventId');
  const rawBody = await c.req.json().catch(() => ({}));
  const parsed = flagTagSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Invalid flag payload', details: parsed.error.issues }, 400);
  }

  const targetRow = await c.env.DB.prepare(
    `SELECT id, tag_id FROM mistake_events WHERE id = ?`,
  )
    .bind(tagEventId)
    .first<{ id: string; tag_id: string }>();

  if (!targetRow) {
    return c.json({ error: 'Mistake tag event not found' }, 404);
  }

  await c.env.DB.prepare(`UPDATE mistake_events SET user_flagged_wrong = ? WHERE id = ?`)
    .bind(parsed.data.flagged ? 1 : 0, tagEventId)
    .run();

  await c.env.DB.prepare(`DELETE FROM player_profile_snapshots`).run();

  const statsRow = await c.env.DB.prepare(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN user_flagged_wrong = 1 THEN 1 ELSE 0 END) AS flagged
     FROM mistake_events
     WHERE tag_id = ?`,
  )
    .bind(targetRow.tag_id)
    .first<{ total: number; flagged: number | null }>();

  const totalShown = statsRow?.total ?? 0;
  const flaggedWrong = statsRow?.flagged ?? 0;
  const livePrecision = totalShown > 0 ? (totalShown - flaggedWrong) / totalShown : 1;
  const autoDisabled = isTagAutoDisabled(totalShown, flaggedWrong);

  const stat: TagPrecisionStat = {
    tagId: targetRow.tag_id as MistakeTagId,
    totalShown,
    flaggedWrong,
    livePrecision,
    autoDisabled,
  };

  return c.json(stat);
});

async function computeRecommendationsForProfile(
  bucket: R2Bucket,
  db: D1Database,
  profile: PlayerProfile,
) {
  let graph: OpeningFeatureGraph = DEFAULT_OPENING_FEATURE_GRAPH;
  const graphObj = await bucket.get('static/opening-feature-graph.json');
  if (graphObj) {
    try {
      graph = (await graphObj.json()) as OpeningFeatureGraph;
    } catch {
      // Fallback to bundled graph
    }
  }

  const thirtyDaysAgo = Date.now() - 30 * 86_400_000;
  const throughputRow = await db
    .prepare(`SELECT COUNT(*) AS cnt FROM review_log WHERE timestamp >= ?`)
    .bind(thirtyDaysAgo)
    .first<{ cnt: number }>();
  const dailyThroughput = (throughputRow?.cnt ?? 0) / 30;

  const diffRow = await db.prepare(`SELECT AVG(difficulty) AS avg_diff FROM cards`).first<{
    avg_diff: number | null;
  }>();
  const avgDifficulty = diffRow?.avg_diff ?? 5;
  const theoryCapacity = computeTheoryCapacity(dailyThroughput, avgDifficulty);

  const ecoRes = await db
    .prepare(
      `SELECT eco, player_color, COUNT(*) AS games, AVG(result - expected_score) AS residual
       FROM imported_games
       WHERE eco IS NOT NULL AND expected_score IS NOT NULL
       GROUP BY eco, player_color`,
    )
    .all<{ eco: string; player_color: string; games: number; residual: number }>();

  const playedEcos: PlayedEcoStat[] = (ecoRes.results ?? []).map((r) => ({
    eco: r.eco,
    color: r.player_color as 'white' | 'black',
    games: r.games,
    residual: r.residual,
  }));

  const recommendations = matchChoiceNodeRecommendations(
    graph,
    profile,
    playedEcos,
    theoryCapacity,
  );

  return {
    recommendations,
    theoryCapacity,
    graphVersion: graph.version,
    studyStatus: graph.studyStatus,
    validated: graph.validated,
  };
}

scannerRoutes.get('/recommendations', async (c) => {
  const { profile } = await getOrComputeProfileWithSnapshot(c.env.DB);
  const rec = await computeRecommendationsForProfile(c.env.BUCKET, c.env.DB, profile);
  return c.json(rec);
});

scannerRoutes.get('/insights', async (c) => {
  const force = c.req.query('force') === '1';
  const { profile, coachReport } = await getOrComputeProfileWithSnapshot(c.env.DB, force);
  const rec = await computeRecommendationsForProfile(c.env.BUCKET, c.env.DB, profile);
  return c.json({
    profile,
    coachReport,
    ...rec,
  });
});

scannerRoutes.get('/models/maia2.onnx', async (c) => {
  const obj = await c.env.BUCKET.get('static/models/maia2.onnx');
  if (!obj) {
    return c.json({ error: 'Maia 2 model not found' }, 404);
  }
  const headers = new Headers();
  headers.set('Content-Type', 'application/octet-stream');
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  return new Response(obj.body, { status: 200, headers });
});

scannerRoutes.route('/coach-report', coachRoutes);
