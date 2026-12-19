import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import type { Env } from '../env';
import { getDb } from '../db/client';
import { explorerCache } from '../db/schema';
import { explorerQuerySchema } from '@shared/validation';
import { canonicalizeFenKey } from '@shared/hash';
import type { ExplorerMoveStat, ExplorerResponse, ExplorerTopGame } from '@shared/types';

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
  topGames?: Array<{
    id: string;
    white: { name: string; rating: number };
    black: { name: string; rating: number };
    winner?: 'white' | 'black' | null;
    year?: number;
  }>;
}

explorerRoutes.get('/', async (c) => {
  const parsed = explorerQuerySchema.safeParse({
    db: c.req.query('db') ?? 'masters',
    fen: c.req.query('fen') ?? '',
    ratings: c.req.query('ratings') || undefined,
    speeds: c.req.query('speeds') || undefined,
    topGames: c.req.query('topGames') || undefined,
  });

  if (!parsed.success) {
    return c.json({ error: 'Invalid explorer query parameters' }, 400);
  }

  const { db: dbType, fen, ratings, speeds, topGames } = parsed.data;
  const topGamesCount = Math.min(4, Math.max(0, topGames ?? 0));
  const filterSuffix = [
    dbType === 'lichess' && ratings ? `r=${ratings}` : '',
    dbType === 'lichess' && speeds ? `s=${speeds}` : '',
    topGamesCount > 0 ? `tg=${topGamesCount}` : '',
  ]
    .filter(Boolean)
    .join(':');
  const cacheKey = `${dbType}:${canonicalizeFenKey(fen)}${filterSuffix ? `:${filterSuffix}` : ''}`;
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

  const params = new URLSearchParams({
    fen,
    moves: '12',
    topGames: String(topGamesCount),
    recentGames: '0',
  });
  if (dbType === 'lichess' && ratings) params.set('ratings', ratings);
  if (dbType === 'lichess' && speeds) params.set('speeds', speeds);
  const url = `${baseUrl}?${params.toString()}`;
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

    const mappedTopGames: ExplorerTopGame[] = (raw.topGames ?? []).slice(0, 4).map((g) => ({
      id: g.id,
      white: { name: g.white.name, rating: g.white.rating },
      black: { name: g.black.name, rating: g.black.rating },
      winner: g.winner ?? null,
      year: g.year,
    }));

    const payload: ExplorerResponse = {
      db: dbType,
      fen,
      white: raw.white ?? 0,
      draws: raw.draws ?? 0,
      black: raw.black ?? 0,
      moves,
      topGames: mappedTopGames.length > 0 ? mappedTopGames : undefined,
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
