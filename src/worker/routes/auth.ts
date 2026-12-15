import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { Env } from '../env';
import type { BootstrapResponse } from '@shared/types';
import {
  createSessionToken,
  extractAccessToken,
  extractCookie,
  getSessionGeneration,
  isCrossSiteRequest,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  verifyAccessJwt,
  verifyPassword,
  verifySessionToken,
} from '../middleware/auth';
import { parseSettingsRows } from './settings';
import {
  buildDashboardFromResults,
  buildDashboardQueries,
  parseTzOffset,
} from './dashboard';

export const authRoutes = new Hono<{ Bindings: Env }>();

const loginSchema = z.object({
  password: z.string().min(1),
});

const failedLogins = new Map<string, { count: number; lastAttempt: number }>();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 8;

async function getLoginRateLimit(
  db: D1Database | undefined,
  clientKey: string,
  now: number,
): Promise<{ count: number; windowStart: number }> {
  if (db && typeof db.prepare === 'function') {
    try {
      const row = await db
        .prepare(`SELECT count, window_start AS windowStart FROM auth_rate_limits WHERE client_key = ?`)
        .bind(clientKey)
        .first<{ count: number; windowStart: number }>();
      if (row && now - row.windowStart <= LOGIN_WINDOW_MS) {
        return { count: row.count, windowStart: row.windowStart };
      }
      return { count: 0, windowStart: now };
    } catch {
      // Fall back to in-memory map if D1 table isn't available in unit test mocks
    }
  }
  const prev = failedLogins.get(clientKey);
  if (prev && now - prev.lastAttempt <= LOGIN_WINDOW_MS) {
    return { count: prev.count, windowStart: prev.lastAttempt };
  }
  return { count: 0, windowStart: now };
}

async function recordFailedLogin(
  db: D1Database | undefined,
  clientKey: string,
  now: number,
): Promise<number> {
  const prevMem = failedLogins.get(clientKey);
  const memCount = (prevMem && now - prevMem.lastAttempt <= LOGIN_WINDOW_MS ? prevMem.count : 0) + 1;
  failedLogins.set(clientKey, { count: memCount, lastAttempt: now });

  if (db && typeof db.prepare === 'function') {
    try {
      const existing = await db
        .prepare(`SELECT count, window_start AS windowStart FROM auth_rate_limits WHERE client_key = ?`)
        .bind(clientKey)
        .first<{ count: number; windowStart: number }>();
      const nextCount =
        existing && now - existing.windowStart <= LOGIN_WINDOW_MS ? existing.count + 1 : 1;
      const nextWindowStart =
        existing && now - existing.windowStart <= LOGIN_WINDOW_MS ? existing.windowStart : now;
      await db
        .prepare(
          `INSERT INTO auth_rate_limits (client_key, count, window_start, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(client_key) DO UPDATE SET
             count = excluded.count,
             window_start = excluded.window_start,
             updated_at = excluded.updated_at`,
        )
        .bind(clientKey, nextCount, nextWindowStart, now)
        .run();
      return nextCount;
    } catch {
      // Fall back to in-memory count
    }
  }
  return memCount;
}

async function clearFailedLogins(db: D1Database | undefined, clientKey: string): Promise<void> {
  failedLogins.delete(clientKey);
  if (db && typeof db.prepare === 'function') {
    try {
      await db.prepare(`DELETE FROM auth_rate_limits WHERE client_key = ?`).bind(clientKey).run();
    } catch {
      // ignore in mock env
    }
  }
}

function getClientKey(headers: Headers): string {
  return (
    headers.get('CF-Connecting-IP') ??
    headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ??
    'global'
  );
}

export interface AuthStatusResult {
  authenticated: boolean;
  mode: 'bypass' | 'password' | 'access';
  error?: string;
}

export async function checkAuthStatus(c: Context<{ Bindings: Env }>): Promise<AuthStatusResult> {
  if (c.env.DEV_AUTH_BYPASS === 'true') {
    return { authenticated: true, mode: 'bypass' };
  }

  const appPassword = c.env.APP_PASSWORD?.trim();
  if (appPassword) {
    const token = extractCookie(c.req.raw.headers, SESSION_COOKIE_NAME);
    const gen = token ? await getSessionGeneration(c.env.DB) : 0;
    const authenticated = token ? await verifySessionToken(token, appPassword, gen) : false;
    return { authenticated, mode: 'password' };
  }

  const teamDomain = c.env.ACCESS_TEAM_DOMAIN?.trim();
  const aud = c.env.ACCESS_AUD?.trim();
  if (!teamDomain || !aud) {
    return {
      authenticated: false,
      mode: 'access',
      error: 'Server auth misconfigured: ACCESS_TEAM_DOMAIN and ACCESS_AUD are required',
    };
  }

  const token = extractAccessToken(c.req.raw.headers);
  if (!token) {
    return {
      authenticated: false,
      mode: 'access',
      error: 'Missing Cloudflare Access token',
    };
  }

  try {
    await verifyAccessJwt(token, teamDomain, aud);
    return { authenticated: true, mode: 'access' };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid Cloudflare Access token';
    return {
      authenticated: false,
      mode: 'access',
      error: message,
    };
  }
}

authRoutes.get('/status', async (c) => {
  return c.json(await checkAuthStatus(c));
});

authRoutes.get('/bootstrap', async (c) => {
  const auth = await checkAuthStatus(c);
  if (!auth.authenticated) {
    return c.json(auth satisfies BootstrapResponse);
  }

  const tzOffsetMinutes = parseTzOffset(c.req.query('tzOffset'));
  const now = Date.now();
  const stmts = [
    c.env.DB.prepare('SELECT key, value FROM settings'),
    ...buildDashboardQueries(c.env.DB, tzOffsetMinutes, now),
  ];

  const results = await c.env.DB.batch(stmts);
  const settingsRows = (results[0]?.results ?? []) as Array<{ key: string; value: string }>;
  const settings = parseSettingsRows(settingsRows);
  const dashboard = buildDashboardFromResults(results.slice(1), tzOffsetMinutes, now);

  const response: BootstrapResponse = {
    authenticated: true,
    mode: auth.mode,
    settings,
    dashboard,
  };
  return c.json(response);
});

authRoutes.post('/login', async (c) => {
  const appPassword = c.env.APP_PASSWORD?.trim();
  if (!appPassword) {
    return c.json({ error: 'Password login is not configured' }, 400);
  }

  if (isCrossSiteRequest(c.req.raw.headers, c.req.url)) {
    return c.json({ error: 'Cross-site request blocked' }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Password is required' }, 400);
  }

  const clientKey = getClientKey(c.req.raw.headers);
  const now = Date.now();
  for (const [k, v] of failedLogins.entries()) {
    if (now - v.lastAttempt > LOGIN_WINDOW_MS) {
      failedLogins.delete(k);
    }
  }

  const rate = await getLoginRateLimit(c.env.DB, clientKey, now);
  if (rate.count >= MAX_LOGIN_ATTEMPTS) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((rate.windowStart + LOGIN_WINDOW_MS - now) / 1000),
    );
    return c.json(
      { error: 'Too many failed login attempts. Try again later.' },
      429,
      { 'Retry-After': String(retryAfterSec) },
    );
  }

  const ok = await verifyPassword(parsed.data.password, appPassword);
  if (!ok) {
    const count = await recordFailedLogin(c.env.DB, clientKey, now);
    const delayMs = Math.min(500, count * 100);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return c.json({ error: 'Incorrect password' }, 401);
  }

  await clearFailedLogins(c.env.DB, clientKey);

  const gen = await getSessionGeneration(c.env.DB);
  const token = await createSessionToken(appPassword, SESSION_TTL_SECONDS, gen);
  const isHttps = c.req.url.startsWith('https://');
  const cookieParts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (isHttps) cookieParts.push('Secure');

  c.header('Set-Cookie', cookieParts.join('; '));
  return c.json({ ok: true });
});

authRoutes.post('/logout', async (c) => {
  if (isCrossSiteRequest(c.req.raw.headers, c.req.url)) {
    return c.json({ error: 'Cross-site request blocked' }, 403);
  }

  if (c.env.DB && typeof c.env.DB.prepare === 'function') {
    try {
      const currentGen = await getSessionGeneration(c.env.DB);
      await c.env.DB.prepare(
        `INSERT INTO settings (key, value, updated_at)
         VALUES ('__session_gen', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
        .bind(String(currentGen + 1), Date.now())
        .run();
    } catch {
      // ignore in mock DB environments
    }
  }

  const isHttps = c.req.url.startsWith('https://');
  const cookieParts = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isHttps) cookieParts.push('Secure');

  c.header('Set-Cookie', cookieParts.join('; '));
  return c.json({ ok: true });
});
