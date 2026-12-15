import { Chess } from 'chessops/chess';
import { parsePgn, startingPosition } from 'chessops/pgn';
import { parseSan } from 'chessops/san';
import { makeUci } from 'chessops/util';
import { expectedEloScore } from '@shared/stats/empiricalBayes';
import type { ParsedPlatformGame, Platform, TimeClass } from '@shared/types';

export interface RateLimitInfo {
  platform: Platform;
  retryAfterSec: number;
  attempt: number;
}

export interface SyncProgressInfo {
  platform: Platform;
  fetched: number;
  archiveUrl?: string;
  stage?: 'fetching' | 'saving';
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface FetchLichessGamesOptions {
  username: string;
  sinceMs?: number;
  overlapWindowMs?: number;
  knownGameIds?: ReadonlySet<string>;
  maxGames?: number;
  timeClasses?: TimeClass[];
  onProgress?: (info: SyncProgressInfo) => void;
  onRateLimit?: (info: RateLimitInfo) => void;
  fetchImpl?: FetchLike;
  sleepImpl?: (ms: number) => Promise<void>;
  maxRetries?: number;
}

export interface FetchLichessGamesResult {
  games: ParsedPlatformGame[];
  lastSyncMs: number | null;
}

export interface FetchChessComGamesOptions {
  username: string;
  sinceMs?: number;
  cachedArchiveEtas?: Record<string, string | null | undefined>;
  timeClasses?: TimeClass[];
  onProgress?: (info: SyncProgressInfo) => void;
  onRateLimit?: (info: RateLimitInfo) => void;
  fetchImpl?: FetchLike;
  sleepImpl?: (ms: number) => Promise<void>;
  maxRetries?: number;
  nowMs?: number;
}

export interface FetchChessComGamesResult {
  games: ParsedPlatformGame[];
  archiveEtas: Record<string, string>;
  currentMonthEtag: string | null;
  lastSyncMs: number | null;
}

const DEFAULT_RETRY_AFTER_SEC = 60;
const DEFAULT_MAX_RETRIES = 3;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
}

function parseRetryAfterSeconds(header: string | null): number {
  if (!header) return DEFAULT_RETRY_AFTER_SEC;
  const trimmed = header.trim();
  const asInt = Number.parseInt(trimmed, 10);
  if (Number.isFinite(asInt) && String(asInt) === trimmed && asInt >= 0) {
    return asInt;
  }
  const asDate = Date.parse(trimmed);
  if (Number.isFinite(asDate)) {
    return Math.max(0, Math.ceil((asDate - Date.now()) / 1000));
  }
  return DEFAULT_RETRY_AFTER_SEC;
}

async function fetchWithRateLimitRetry(
  url: string,
  init: RequestInit,
  opts: {
    platform: Platform;
    fetchImpl: FetchLike;
    sleepImpl: (ms: number) => Promise<void>;
    maxRetries: number;
    onRateLimit?: (info: RateLimitInfo) => void;
  },
): Promise<Response> {
  const { fetchImpl, sleepImpl } = opts;
  const invokeFetch: FetchLike = fetchImpl === globalThis.fetch ? defaultFetch : fetchImpl;
  let attempt = 0;
  while (true) {
    const res = await invokeFetch(url, init);
    if (res.status !== 429 || attempt >= opts.maxRetries) {
      return res;
    }
    const retryAfterSec = parseRetryAfterSeconds(res.headers.get('Retry-After'));
    opts.onRateLimit?.({
      platform: opts.platform,
      retryAfterSec,
      attempt: attempt + 1,
    });
    const backoffMs = retryAfterSec * 1000 * 2 ** attempt;
    attempt++;
    await sleepImpl(backoffMs);
  }
}

export function extractMovesUciFromPgn(pgn: string): string[] {
  if (!pgn.trim()) return [];
  const games = parsePgn(pgn);
  const firstGame = games[0];
  if (!firstGame) return [];

  const posRes = startingPosition(firstGame.headers);
  if (posRes.isErr) return [];
  const pos = posRes.value;

  const ucis: string[] = [];
  for (const node of firstGame.moves.mainline()) {
    const move = parseSan(pos, node.san);
    if (!move || !pos.isLegal(move)) break;
    ucis.push(makeUci(move));
    pos.play(move);
  }
  return ucis;
}

function extractMovesUciFromSanString(movesStr: string): string[] {
  if (!movesStr.trim()) return [];
  const pos = Chess.default();
  const tokens = movesStr.trim().split(/\s+/);
  const ucis: string[] = [];
  for (const san of tokens) {
    const move = parseSan(pos, san);
    if (!move || !pos.isLegal(move)) break;
    ucis.push(makeUci(move));
    pos.play(move);
  }
  return ucis;
}

interface LichessPlayerObj {
  user?: { name?: string; id?: string };
  rating?: number;
}

interface LichessNdjsonGame {
  id?: string;
  speed?: string;
  createdAt?: number;
  lastMoveAt?: number;
  winner?: 'white' | 'black';
  players?: {
    white?: LichessPlayerObj;
    black?: LichessPlayerObj;
  };
  opening?: {
    eco?: string;
    name?: string;
  };
  pgn?: string;
  moves?: string;
}

function normalizeTimeClass(raw: string | undefined): string {
  if (!raw) return 'blitz';
  if (raw === 'daily') return 'correspondence';
  return raw;
}

function normalizeElo(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  if (raw < 100 || raw > 4000) return null;
  return Math.round(raw);
}

function normalizeEco(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 16) : null;
}

function normalizeEndTimeMs(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.trunc(raw);
}

export async function fetchLichessGames(
  options: FetchLichessGamesOptions,
): Promise<FetchLichessGamesResult> {
  const {
    username,
    sinceMs = 0,
    overlapWindowMs = 0,
    knownGameIds,
    maxGames = 200,
    timeClasses,
    onProgress,
    onRateLimit,
    fetchImpl = defaultFetch,
    sleepImpl = defaultSleep,
    maxRetries = DEFAULT_MAX_RETRIES,
  } = options;

  const effectiveSinceMs =
    sinceMs > 0 && overlapWindowMs > 0 ? Math.max(0, sinceMs - overlapWindowMs) : sinceMs;

  const perfTypeParam =
    timeClasses && timeClasses.length > 0
      ? `&perfType=${encodeURIComponent(timeClasses.join(','))}`
      : '';

  const url =
    `https://lichess.org/api/games/user/${encodeURIComponent(username)}` +
    `?since=${effectiveSinceMs}&max=${maxGames}&pgnInJson=true&opening=true${perfTypeParam}`;

  const res = await fetchWithRateLimitRetry(
    url,
    {
      headers: { Accept: 'application/x-ndjson' },
    },
    {
      platform: 'lichess',
      fetchImpl,
      sleepImpl,
      maxRetries,
      onRateLimit,
    },
  );

  if (!res.ok) {
    throw new Error(`Lichess API error (${res.status})`);
  }

  const targetUser = username.trim().toLowerCase();
  const allowedClasses = timeClasses && timeClasses.length > 0 ? new Set<string>(timeClasses) : null;
  const deduped = new Map<string, ParsedPlatformGame>();
  let newestEndTimeMs: number | null = null;

  const processLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;

    let item: LichessNdjsonGame;
    try {
      item = JSON.parse(trimmed) as LichessNdjsonGame;
    } catch {
      return;
    }

    if (!item.id) return;
    const gameId = `lichess:${item.id}`;
    if (deduped.has(gameId) || knownGameIds?.has(gameId)) return;

    const timeClass = normalizeTimeClass(item.speed);
    if (allowedClasses && !allowedClasses.has(timeClass)) {
      return;
    }

    const whiteName = item.players?.white?.user?.name?.toLowerCase();
    const blackName = item.players?.black?.user?.name?.toLowerCase();
    const playerColor: 'white' | 'black' =
      blackName === targetUser && whiteName !== targetUser ? 'black' : 'white';

    const playerObj = playerColor === 'white' ? item.players?.white : item.players?.black;
    const oppObj = playerColor === 'white' ? item.players?.black : item.players?.white;
    const playerElo = normalizeElo(playerObj?.rating);
    const oppElo = normalizeElo(oppObj?.rating);

    let result = 0.5;
    if (item.winner === 'white' || item.winner === 'black') {
      result = item.winner === playerColor ? 1 : 0;
    }

    const expectedScore =
      playerElo !== null && oppElo !== null ? expectedEloScore(playerElo, oppElo) : null;

    const endTime = normalizeEndTimeMs(item.lastMoveAt ?? item.createdAt ?? 0);
    const pgn = item.pgn?.trim() || (item.moves ? item.moves.trim() : '*');
    const movesUci = item.pgn
      ? extractMovesUciFromPgn(item.pgn)
      : item.moves
        ? extractMovesUciFromSanString(item.moves)
        : [];

    const parsed: ParsedPlatformGame = {
      id: gameId,
      platform: 'lichess',
      sourceVerified: true,
      endTime,
      timeClass,
      playerColor,
      playerElo,
      oppElo,
      result,
      expectedScore,
      eco: normalizeEco(item.opening?.eco),
      openingName: item.opening?.name ?? null,
      pgn,
      movesUci,
      url: `https://lichess.org/${item.id}`,
    };

    deduped.set(gameId, parsed);
    if (newestEndTimeMs === null || endTime > newestEndTimeMs) {
      newestEndTimeMs = endTime;
    }
    onProgress?.({
      platform: 'lichess',
      fetched: deduped.size,
      stage: 'fetching',
    });
  };

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          processLine(line);
        }
      }
      buffer += decoder.decode();
      if (buffer) {
        for (const line of buffer.split(/\r?\n/)) {
          processLine(line);
        }
      }
    } finally {
      reader.releaseLock();
    }
  } else {
    const body = await res.text();
    for (const line of body.split(/\r?\n/)) {
      processLine(line);
    }
  }

  return {
    games: Array.from(deduped.values()),
    lastSyncMs: newestEndTimeMs,
  };
}

interface ChessComPlayerObj {
  username?: string;
  rating?: number;
  result?: string;
}

interface ChessComGameObj {
  url?: string;
  pgn?: string;
  time_class?: string;
  end_time?: number;
  eco?: string;
  white?: ChessComPlayerObj;
  black?: ChessComPlayerObj;
}

const CHESSCOM_DRAW_RESULTS = new Set([
  'agreed',
  'stalemate',
  'repetition',
  'insufficient',
  '50move',
  'timevsinsufficient',
]);

function parseChessComResult(
  playerResult: string | undefined,
  oppResult: string | undefined,
): number {
  if (playerResult === 'win') return 1;
  if (oppResult === 'win') return 0;
  if (playerResult && CHESSCOM_DRAW_RESULTS.has(playerResult)) return 0.5;
  if (oppResult && CHESSCOM_DRAW_RESULTS.has(oppResult)) return 0.5;
  return 0.5;
}

function extractChessComGameId(game: ChessComGameObj): string | null {
  if (!game.url) return null;
  const parts = game.url.split('/').filter(Boolean);
  const last = parts[parts.length - 1];
  return last ? `chesscom:${last}` : `chesscom:${game.url}`;
}

function getUtcYearMonthSuffix(nowMs: number): string {
  const d = new Date(nowMs);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `/${year}/${month}`;
}

export async function fetchChessComGames(
  options: FetchChessComGamesOptions,
): Promise<FetchChessComGamesResult> {
  const {
    username,
    sinceMs = 0,
    cachedArchiveEtas = {},
    timeClasses,
    onProgress,
    onRateLimit,
    fetchImpl = defaultFetch,
    sleepImpl = defaultSleep,
    maxRetries = DEFAULT_MAX_RETRIES,
    nowMs = Date.now(),
  } = options;

  const sinceDate = sinceMs > 0 ? new Date(sinceMs) : null;
  const sinceYear = sinceDate ? sinceDate.getUTCFullYear() : 0;
  const sinceMonth = sinceDate ? sinceDate.getUTCMonth() + 1 : 0;

  const archivesUrl = `https://api.chess.com/pub/player/${encodeURIComponent(username)}/games/archives`;
  const archivesRes = await fetchWithRateLimitRetry(
    archivesUrl,
    { headers: { Accept: 'application/json' } },
    {
      platform: 'chesscom',
      fetchImpl,
      sleepImpl,
      maxRetries,
      onRateLimit,
    },
  );

  if (!archivesRes.ok) {
    throw new Error(`Chess.com archives API error (${archivesRes.status})`);
  }

  const archivesBody = (await archivesRes.json()) as { archives?: string[] };
  const archives = Array.isArray(archivesBody.archives) ? archivesBody.archives : [];
  const currentMonthSuffix = getUtcYearMonthSuffix(nowMs);
  const targetUser = username.trim().toLowerCase();
  const allowedClasses = timeClasses && timeClasses.length > 0 ? new Set<string>(timeClasses) : null;

  const deduped = new Map<string, ParsedPlatformGame>();
  const archiveEtas: Record<string, string> = {};
  let currentMonthEtag: string | null = null;
  let newestEndTimeMs: number | null = null;

  for (const archiveUrl of archives) {
    if (sinceMs > 0) {
      const ymMatch = /\/(\d{4})\/(\d{2})$/.exec(archiveUrl);
      if (ymMatch) {
        const archYear = Number(ymMatch[1]);
        const archMonth = Number(ymMatch[2]);
        if (archYear < sinceYear || (archYear === sinceYear && archMonth < sinceMonth)) {
          continue;
        }
      }
    }

    const isCurrentMonth = archiveUrl.endsWith(currentMonthSuffix);
    const cachedValue = cachedArchiveEtas[archiveUrl];

    if (!isCurrentMonth && cachedValue !== undefined && cachedValue !== null) {
      archiveEtas[archiveUrl] = cachedValue;
      continue;
    }

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (isCurrentMonth && typeof cachedValue === 'string' && cachedValue.length > 0) {
      headers['If-None-Match'] = cachedValue;
    }

    const res = await fetchWithRateLimitRetry(
      archiveUrl,
      { headers },
      {
        platform: 'chesscom',
        fetchImpl,
        sleepImpl,
        maxRetries,
        onRateLimit,
      },
    );

    if (res.status === 304) {
      if (typeof cachedValue === 'string') {
        archiveEtas[archiveUrl] = cachedValue;
        if (isCurrentMonth) currentMonthEtag = cachedValue;
      }
      continue;
    }

    if (!res.ok) {
      throw new Error(`Chess.com archive API error (${res.status}) for ${archiveUrl}`);
    }

    const etag = res.headers.get('ETag') ?? (isCurrentMonth ? '' : 'immutable');
    if (etag) {
      archiveEtas[archiveUrl] = etag;
      if (isCurrentMonth) currentMonthEtag = etag;
    } else if (!isCurrentMonth) {
      archiveEtas[archiveUrl] = 'immutable';
    }

    const payload = (await res.json()) as { games?: ChessComGameObj[] };
    const rawGames = Array.isArray(payload.games) ? payload.games : [];

    for (const item of rawGames) {
      const gameId = extractChessComGameId(item);
      if (!gameId || deduped.has(gameId)) continue;

      const timeClass = normalizeTimeClass(item.time_class);
      if (allowedClasses && !allowedClasses.has(timeClass)) {
        continue;
      }

      const whiteName = item.white?.username?.toLowerCase();
      const blackName = item.black?.username?.toLowerCase();
      const playerColor: 'white' | 'black' =
        blackName === targetUser && whiteName !== targetUser ? 'black' : 'white';

      const playerObj = playerColor === 'white' ? item.white : item.black;
      const oppObj = playerColor === 'white' ? item.black : item.white;
      const playerElo = normalizeElo(playerObj?.rating);
      const oppElo = normalizeElo(oppObj?.rating);
      const result = parseChessComResult(playerObj?.result, oppObj?.result);
      const expectedScore =
        playerElo !== null && oppElo !== null ? expectedEloScore(playerElo, oppElo) : null;
      const endTime = normalizeEndTimeMs(
        typeof item.end_time === 'number' ? item.end_time * 1000 : 0,
      );
      if (sinceMs > 0 && endTime > 0 && endTime <= sinceMs) {
        continue;
      }
      if (newestEndTimeMs === null || endTime > newestEndTimeMs) {
        newestEndTimeMs = endTime;
      }
      const pgn = item.pgn?.trim() || '*';
      const movesUci = item.pgn ? extractMovesUciFromPgn(item.pgn) : [];

      deduped.set(gameId, {
        id: gameId,
        platform: 'chesscom',
        sourceVerified: true,
        endTime,
        timeClass,
        playerColor,
        playerElo,
        oppElo,
        result,
        expectedScore,
        eco: extractEcoFromPgnOrUrl(item.pgn, item.eco),
        pgn,
        movesUci,
        url: item.url ?? null,
      });
    }

    onProgress?.({
      platform: 'chesscom',
      fetched: deduped.size,
      archiveUrl,
    });
  }

  return {
    games: Array.from(deduped.values()),
    archiveEtas,
    currentMonthEtag,
    lastSyncMs: newestEndTimeMs,
  };
}

function extractEcoFromPgnOrUrl(pgn: string | undefined, ecoField: string | undefined): string | null {
  if (pgn) {
    const match = /\[ECO\s+"([^"]+)"\]/.exec(pgn);
    if (match?.[1]) return match[1];
  }
  if (ecoField && ecoField.length <= 16) return ecoField;
  return null;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function runTransformStream(
  stream: TransformStream<BufferSource, Uint8Array>,
  input: Uint8Array,
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  const writePromise = (async () => {
    try {
      await writer.write(input as BufferSource);
      await writer.close();
    } catch (err) {
      await writer.abort(err).catch(() => {});
      throw err;
    } finally {
      writer.releaseLock();
    }
  })();

  const readPromise = (async () => {
    const chunks: Uint8Array[] = [];
    let totalLength = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          totalLength += value.byteLength;
        }
      }
      const combined = new Uint8Array(totalLength);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return combined;
    } finally {
      reader.releaseLock();
    }
  })();

  const [, combined] = await Promise.all([writePromise, readPromise]);
  return combined;
}

export async function compressJsonToGzipBase64(data: unknown): Promise<string> {
  const json = JSON.stringify(data);
  const rawBytes = new TextEncoder().encode(json);

  if (typeof CompressionStream !== 'undefined') {
    const combined = await runTransformStream(new CompressionStream('gzip'), rawBytes);
    return uint8ArrayToBase64(combined);
  }

  return uint8ArrayToBase64(rawBytes);
}

export async function decodeMaybeGzipJson<T = unknown>(bytes: Uint8Array): Promise<T> {
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  const plainBytes =
    isGzip && typeof DecompressionStream !== 'undefined'
      ? await runTransformStream(new DecompressionStream('gzip'), bytes)
      : bytes;
  const text = new TextDecoder().decode(plainBytes);
  return JSON.parse(text) as T;
}
