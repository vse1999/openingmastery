import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import type { Env } from '../env';
import { getDb } from '../db/client';
import { explorerCache } from '../db/schema';
import { explorerQuerySchema } from '@shared/validation';
import { canonicalizeFenKey } from '@shared/hash';
import type { ExplorerMoveStat, ExplorerResponse } from '@shared/types';

export const explorerRoutes = new Hono<{ Bindings: Env }>();

interface LichessApiResponse {
  white?: number;
  draws?: number;
  black?: number;
  moves?: Array<{
    uci: string;
    san: string;
    white: number;
    draws: number;
    black: number;
    averageRating?: number;
  }>;
}

explorerRoutes.get('/', async (c) => {
  const parsed = explorerQuerySchema.safeParse({
    db: c.req.query('db') ?? 'masters',
    fen: c.req.query('fen') ?? '',
  });

  if (!parsed.success) {
    return c.json({ error: 'Invalid explorer query parameters' }, 400);
  }

  const { db: dbType, fen } = parsed.data;
  const cacheKey = `${dbType}:${canonicalizeFenKey(fen)}`;
  const now = Date.now();
  const drizzleDb = getDb(c.env.DB);

  const cached = await drizzleDb
    .select()
    .from(explorerCache)
    .where(eq(explorerCache.cacheKey, cacheKey))
    .get();

  if (cached && cached.expiresAt > now) {
    try {
      return c.json(JSON.parse(cached.data) as ExplorerResponse, 200, {
        'Cache-Control': 'private, max-age=3600',
      });
    } catch {
      // Ignore corrupted cache entry and re-fetch
    }
  }

  const baseUrl =
    dbType === 'masters'
      ? 'https://explorer.lichess.ovh/masters'
      : 'https://explorer.lichess.ovh/lichess';

  const url = `${baseUrl}?fen=${encodeURIComponent(fen)}&moves=12&topGames=0&recentGames=0`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'OpeningMastery/1.0',
  };
  if (c.env.LICHESS_TOKEN) {
    headers.Authorization = `Bearer ${c.env.LICHESS_TOKEN}`;
  }

  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
    if (!res.ok) {
      const errorMsg =
        res.status === 401 && !c.env.LICHESS_TOKEN
          ? 'Lichess database requires a LICHESS_TOKEN secret. Try the Masters database or configure LICHESS_TOKEN.'
          : `Lichess Explorer returned ${res.status}`;
      return c.json(
        { error: errorMsg, db: dbType, fen, white: 0, draws: 0, black: 0, moves: [] },
        res.status === 429 ? 429 : 502,
      );
    }

    const raw = (await res.json()) as LichessApiResponse;
    const moves: ExplorerMoveStat[] = (raw.moves ?? []).map((m) => ({
      uci: m.uci,
      san: m.san,
      white: m.white,
      draws: m.draws,
      black: m.black,
      averageRating: m.averageRating,
    }));

    const payload: ExplorerResponse = {
      db: dbType,
      fen,
      white: raw.white ?? 0,
      draws: raw.draws ?? 0,
      black: raw.black ?? 0,
      moves,
    };

    const ttlMs = dbType === 'masters' ? 24 * 60 * 60 * 1000 : 6 * 60 * 60 * 1000;
    await c.env.DB.prepare(
      `INSERT INTO explorer_cache (cache_key, data, expires_at)
       VALUES (?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET data = excluded.data, expires_at = excluded.expires_at`,
    )
      .bind(cacheKey, JSON.stringify(payload), now + ttlMs)
      .run();

    try {
      c.executionCtx.waitUntil(
        c.env.DB.prepare(`DELETE FROM explorer_cache WHERE expires_at < ?`).bind(now).run(),
      );
    } catch {
      /* ignore in test env */
    }

    return c.json(payload, 200, {
      'Cache-Control': 'private, max-age=3600',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Explorer network error';
    return c.json({ error: msg, db: dbType, fen, white: 0, draws: 0, black: 0, moves: [] }, 502);
  }
});
