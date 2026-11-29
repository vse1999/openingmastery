import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { Env } from '../env';
import type { BootstrapResponse } from '@shared/types';
import {
  createSessionToken,
  extractAccessToken,
  extractCookie,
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
    const authenticated = token ? await verifySessionToken(token, appPassword) : false;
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

  const ok = await verifyPassword(parsed.data.password, appPassword);
  if (!ok) {
    const prev = failedLogins.get(clientKey);
    const count = (prev && now - prev.lastAttempt <= LOGIN_WINDOW_MS ? prev.count : 0) + 1;
    failedLogins.set(clientKey, { count, lastAttempt: now });
    const delayMs = Math.min(3000, count * 250);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return c.json({ error: 'Incorrect password' }, 401);
  }

  failedLogins.delete(clientKey);

  const token = await createSessionToken(appPassword, SESSION_TTL_SECONDS);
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

authRoutes.post('/logout', (c) => {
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
