import type { MiddlewareHandler } from 'hono';
import type { Env } from '../env';

export const SESSION_COOKIE_NAME = 'om_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

interface JwkKey {
  kid: string;
  kty: string;
  alg?: string;
  use?: string;
  n: string;
  e: string;
}

interface JwksResponse {
  keys: JwkKey[];
}

interface JwtHeader {
  alg: string;
  kid?: string;
  typ?: string;
}

interface AccessJwtPayload {
  aud?: string | string[];
  iss?: string;
  exp?: number;
  nbf?: number;
  email?: string;
  sub?: string;
}

const JWKS_TTL_MS = 10 * 60 * 1000;
let jwksCache: { domain: string; keys: JwkKey[]; fetchedAt: number } | null = null;
const hmacKeyCache = new Map<string, CryptoKey>();
const rsaKeyCache = new Map<string, CryptoKey>();

function base64UrlToUint8Array(input: string): Uint8Array {
  const padded = input
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(input.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function uint8ArrayToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64UrlJson<T>(segment: string): T {
  const bytes = base64UrlToUint8Array(segment);
  const text = new TextDecoder().decode(bytes);
  return JSON.parse(text) as T;
}

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

async function sha256(text: string): Promise<Uint8Array> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return new Uint8Array(buf);
}

export async function verifyPassword(submitted: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256(submitted), sha256(expected)]);
  return timingSafeEqual(a, b);
}

async function hmacSign(secret: string, message: string): Promise<Uint8Array> {
  let key = hmacKeyCache.get(secret);
  if (!key) {
    key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    hmacKeyCache.set(secret, key);
  }
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return new Uint8Array(sig);
}

export async function getSessionGeneration(db: D1Database | undefined): Promise<number> {
  if (!db || typeof db.prepare !== 'function') return 0;
  try {
    const row = await db
      .prepare(`SELECT value FROM settings WHERE key = '__session_gen'`)
      .first<{ value: string }>();
    if (!row?.value) return 0;
    const n = Number(row.value);
    return Number.isInteger(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

export async function createSessionToken(
  secret: string,
  ttlSeconds: number = SESSION_TTL_SECONDS,
  generation: number = 0,
): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = await hmacSign(secret, `om-session:v${generation}:${exp}`);
  return `v${generation}.${exp}.${uint8ArrayToBase64Url(sig)}`;
}

export async function verifySessionToken(
  token: string,
  secret: string,
  expectedGeneration: number = 0,
): Promise<boolean> {
  const parts = token.split('.');
  let gen = 0;
  let expStr: string;
  let sigB64: string;
  let messagePrefix: string;

  if (parts.length === 3 && parts[0]?.startsWith('v')) {
    const parsedGen = Number(parts[0].slice(1));
    if (!Number.isInteger(parsedGen) || parsedGen < 0) return false;
    gen = parsedGen;
    expStr = parts[1]!;
    sigB64 = parts[2]!;
    messagePrefix = `om-session:v${gen}:${expStr}`;
  } else if (parts.length === 2) {
    expStr = parts[0]!;
    sigB64 = parts[1]!;
    messagePrefix = `om-session:${expStr}`;
  } else {
    return false;
  }

  if (gen !== expectedGeneration) return false;
  if (!/^\d+$/.test(expStr) || !sigB64) return false;

  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) {
    return false;
  }

  try {
    const expectedSig = await hmacSign(secret, messagePrefix);
    const actualSig = base64UrlToUint8Array(sigB64);
    return timingSafeEqual(expectedSig, actualSig);
  } catch {
    return false;
  }
}

export function isCrossSiteRequest(headers: Headers, requestUrl: string): boolean {
  const secFetchSite = headers.get('Sec-Fetch-Site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return true;
  }
  const origin = headers.get('Origin')?.trim();
  if (origin) {
    try {
      const reqOrigin = new URL(requestUrl).origin;
      if (origin !== reqOrigin) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

export function extractCookie(headers: Headers, name: string): string | null {
  const cookieHeader = headers.get('Cookie');
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name && rest.length > 0) {
      return rest.join('=').trim();
    }
  }
  return null;
}

async function fetchJwks(teamDomain: string, forceRefresh = false): Promise<JwkKey[]> {
  const normalizedDomain = teamDomain.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const now = Date.now();
  if (
    !forceRefresh &&
    jwksCache &&
    jwksCache.domain === normalizedDomain &&
    now - jwksCache.fetchedAt < JWKS_TTL_MS
  ) {
    return jwksCache.keys;
  }

  const res = await fetch(`https://${normalizedDomain}/cdn-cgi/access/certs`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch Cloudflare Access JWKS (${res.status})`);
  }
  const data = (await res.json()) as JwksResponse;
  jwksCache = { domain: normalizedDomain, keys: data.keys ?? [], fetchedAt: now };
  if (forceRefresh || rsaKeyCache.size > 32) {
    rsaKeyCache.clear();
  }
  return jwksCache.keys;
}

export async function verifyAccessJwt(
  token: string,
  teamDomain: string,
  expectedAud: string,
): Promise<AccessJwtPayload> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT');
  }
  const headerB64 = parts[0]!;
  const payloadB64 = parts[1]!;
  const signatureB64 = parts[2]!;

  const header = decodeBase64UrlJson<JwtHeader>(headerB64);
  if (header.alg !== 'RS256') {
    throw new Error(`Unsupported JWT alg: ${header.alg}`);
  }

  let keys = await fetchJwks(teamDomain);
  let jwk = header.kid ? keys.find((k) => k.kid === header.kid) : keys[0];
  if (!jwk && header.kid) {
    keys = await fetchJwks(teamDomain, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) {
    throw new Error('Matching JWK not found');
  }

  const rsaCacheKey = `${jwk.kid}:${jwk.n}:${jwk.e}`;
  let cryptoKey = rsaKeyCache.get(rsaCacheKey);
  if (!cryptoKey) {
    cryptoKey = await crypto.subtle.importKey(
      'jwk',
      {
        kty: jwk.kty,
        n: jwk.n,
        e: jwk.e,
        alg: 'RS256',
        ext: true,
      },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    if (rsaKeyCache.size >= 32) {
      const oldest = rsaKeyCache.keys().next().value;
      if (oldest !== undefined) rsaKeyCache.delete(oldest);
    }
    rsaKeyCache.set(rsaCacheKey, cryptoKey);
  }

  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const signature = base64UrlToUint8Array(signatureB64);

  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    signature as unknown as BufferSource,
    signingInput,
  );
  if (!valid) {
    throw new Error('Invalid JWT signature');
  }

  const payload = decodeBase64UrlJson<AccessJwtPayload>(payloadB64);
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp < nowSec) {
    throw new Error('JWT missing or expired exp');
  }
  if (typeof payload.nbf === 'number' && payload.nbf > nowSec) {
    throw new Error('JWT not yet valid');
  }

  const normalizedDomain = teamDomain.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const expectedIss = `https://${normalizedDomain}`;
  if (payload.iss && payload.iss.replace(/\/+$/, '') !== expectedIss) {
    throw new Error('Invalid JWT issuer');
  }

  const audList = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
  if (!audList.includes(expectedAud)) {
    throw new Error('Invalid JWT audience');
  }

  return payload;
}

export function extractAccessToken(headers: Headers): string | null {
  const direct = headers.get('Cf-Access-Jwt-Assertion');
  if (direct) return direct.trim();
  return extractCookie(headers, 'CF_Authorization');
}

export const accessAuthMiddleware: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  // Auth endpoints themselves are always reachable
  if (c.req.path.startsWith('/api/auth/')) {
    await next();
    return;
  }

  if (c.env.DEV_AUTH_BYPASS === 'true') {
    await next();
    return;
  }

  const appPassword = c.env.APP_PASSWORD?.trim();
  if (appPassword) {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.req.method)) {
      if (isCrossSiteRequest(c.req.raw.headers, c.req.url)) {
        return c.json({ error: 'Cross-site request blocked' }, 403);
      }
    }
    const token = extractCookie(c.req.raw.headers, SESSION_COOKIE_NAME);
    const gen = await getSessionGeneration(c.env.DB);
    if (!token || !(await verifySessionToken(token, appPassword, gen))) {
      return c.json({ error: 'Unauthorized', authMode: 'password' }, 401);
    }
    await next();
    return;
  }

  const teamDomain = c.env.ACCESS_TEAM_DOMAIN?.trim();
  const aud = c.env.ACCESS_AUD?.trim();

  if (!teamDomain || !aud) {
    return c.json(
      { error: 'Server auth misconfigured: ACCESS_TEAM_DOMAIN and ACCESS_AUD are required' },
      500,
    );
  }

  const token = extractAccessToken(c.req.raw.headers);
  if (!token) {
    return c.json({ error: 'Unauthorized: missing Cloudflare Access token' }, 401);
  }

  try {
    await verifyAccessJwt(token, teamDomain, aud);
    await next();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unauthorized';
    return c.json({ error: `Unauthorized: ${message}` }, 401);
  }
};
