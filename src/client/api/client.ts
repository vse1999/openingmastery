import {
  CHAPTER_CHUNK_SIZE,
  type AppSettings,
  type BootstrapResponse,
  type CardRecord,
  type ChapterData,
  type CoachReport,
  type CourseBundleResponse,
  type CourseColor,
  type CourseIndex,
  type CourseSummary,
  type DashboardStats,
  type ExplorerResponse,
  type GamePhase,
  type ImportedGameSummary,
  type LinkedAccount,
  type MistakeEventRecord,
  type MistakeTagId,
  type OpeningRecommendation,
  type ParsedPlatformGame,
  type PawnStructureId,
  type Platform,
  type PlayerProfile,
  type PuzzleStats,
  type RepertoireOutcome,
  type RepertoireReport,
  type TagPrecisionStat,
  type Tier0EvalEntry,
  type TimeClass,
} from '@shared/types';
import { courseCache, makeChunkCacheKey } from './courseCache';
import { decodeMaybeGzipJson } from './platformSync';

const DASHBOARD_CACHE_KEY = 'om_dashboard_v1';
const MAX_INDEX_CACHE = 20;
const MAX_CHUNK_CACHE = 60;

export interface GameRepertoireEventPayload {
  id: string;
  gameId: string;
  ply: number;
  courseId: string | null;
  chapterIdx: number | null;
  cardId: string | null;
  fenKey: string;
  playedUci: string;
  expectedUci: string | null;
  outcome: RepertoireOutcome;
  fsrsApplied?: boolean;
  gameEndTime: number;
}

export interface GameEvidencePayload {
  courseId: string;
  card: CardRecord & { rating: number; logId?: string };
  baseLastReview: number | null;
  event: GameRepertoireEventPayload;
}

export interface MistakeEventPayload {
  id: string;
  gameId: string;
  ply: number;
  fenKey: string;
  fen?: string;
  playedUci: string;
  bestUci: string;
  winPctBefore: number;
  winPctAfter: number;
  winPctDrop: number;
  pvGapWinPct: number | null;
  phase: GamePhase;
  pawnStructure: PawnStructureId;
  tagId: MistakeTagId;
  isQuietLoss: boolean;
  isPuzzleEligible: boolean;
  mistakeCardId: string | null;
  userFlaggedWrong?: boolean;
  gameEndTime: number;
  pvUci?: string[];
  alternativeUcis?: string[];
}

export interface AnalysisBatchPayload {
  batchId: string;
  bundleGzipBase64: string;
  games: Array<{
    gameId: string;
    analysisVersion?: number;
    maxAdvantageCp: number | null;
    minAdvantageCp: number | null;
    mistakes: MistakeEventPayload[];
  }>;
}

export interface SyncScannerGamesPayload {
  platform: Platform;
  username: string;
  bundleKey: string;
  bundleGzipBase64: string;
  lastSyncMs?: number | null;
  currentMonthEtag?: string | null;
  games: Array<
    Pick<
      ParsedPlatformGame,
      | 'id'
      | 'platform'
      | 'sourceVerified'
      | 'endTime'
      | 'timeClass'
      | 'playerColor'
      | 'playerElo'
      | 'oppElo'
      | 'result'
      | 'expectedScore'
      | 'eco'
      | 'pgn'
      | 'movesUci'
    >
  >;
}

const unauthorizedListeners = new Set<() => void>();

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function apiFetchResponse(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/')) {
      for (const listener of unauthorizedListeners) {
        try {
          listener();
        } catch {
          // ignore listener errors
        }
      }
    }
    let message = `Request failed (${res.status})`;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody.error) message = errBody.error;
    } catch {
      // ignore non-json
    }
    throw new ApiError(message, res.status);
  }
  return res;
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await apiFetchResponse(url, init);
  return (await res.json()) as T;
}

function setLru<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) {
      map.delete(oldest);
    } else {
      break;
    }
  }
}

const chunkCache = new Map<string, ChapterData[]>();
const indexCache = new Map<string, CourseIndex>();
const nodeEditsCache = new Map<string, Record<string, string>>();
const inFlightIndex = new Map<string, Promise<CourseIndex>>();
const inFlightChunk = new Map<string, Promise<ChapterData[]>>();
const inFlightNodeEdits = new Map<string, Promise<{ nodeEdits: Record<string, string> }>>();
let bootstrapDashboardFresh = false;

let bootstrapPromise: Promise<BootstrapResponse> | null =
  typeof window !== 'undefined'
    ? apiFetch<BootstrapResponse>('/api/auth/bootstrap?tzOffset=' + new Date().getTimezoneOffset()).then(
        (res) => {
          if (res.dashboard) bootstrapDashboardFresh = true;
          return res;
        },
      )
    : null;

export async function runPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let nextIdx = 0;
  let failed = false;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (!failed && nextIdx < items.length) {
      const idx = nextIdx++;
      try {
        await worker(items[idx]!, idx);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  });
  await Promise.all(runners);
}

export const api = {
  onUnauthorized(fn: () => void): () => void {
    unauthorizedListeners.add(fn);
    return () => {
      unauthorizedListeners.delete(fn);
    };
  },

  getBootstrap(forceRefresh = false): Promise<BootstrapResponse> {
    if (forceRefresh || !bootstrapPromise) {
      bootstrapDashboardFresh = false;
      bootstrapPromise = apiFetch<BootstrapResponse>(
        '/api/auth/bootstrap?tzOffset=' + new Date().getTimezoneOffset(),
      ).then((res) => {
        if (res.dashboard) bootstrapDashboardFresh = true;
        return res;
      });
    }
    return bootstrapPromise;
  },

  consumeBootstrapDashboard(): boolean {
    if (!bootstrapDashboardFresh) return false;
    bootstrapDashboardFresh = false;
    return true;
  },

  invalidateBootstrapDashboard(): void {
    bootstrapDashboardFresh = false;
  },

  getCachedDashboard(): DashboardStats | null {
    try {
      const raw = localStorage.getItem(DASHBOARD_CACHE_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as DashboardStats;
    } catch {
      return null;
    }
  },

  setCachedDashboard(stats: DashboardStats): void {
    try {
      localStorage.setItem(DASHBOARD_CACHE_KEY, JSON.stringify(stats));
    } catch {
      // ignore storage quota / privacy mode errors
    }
  },

  clearClientCaches(): void {
    indexCache.clear();
    chunkCache.clear();
    nodeEditsCache.clear();
    inFlightIndex.clear();
    inFlightChunk.clear();
    inFlightNodeEdits.clear();
    bootstrapDashboardFresh = false;
    try {
      localStorage.removeItem(DASHBOARD_CACHE_KEY);
    } catch {
      // ignore
    }
    void courseCache.clearAll();
  },

  getAuthStatus(): Promise<{
    authenticated: boolean;
    mode: 'bypass' | 'password' | 'access';
    error?: string;
  }> {
    return apiFetch('/api/auth/status');
  },

  login(password: string): Promise<{ ok: boolean }> {
    return apiFetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
  },

  logout(): Promise<{ ok: boolean }> {
    return apiFetch('/api/auth/logout', { method: 'POST' });
  },

  getDashboard(): Promise<DashboardStats> {
    const tzOffset = new Date().getTimezoneOffset();
    return apiFetch<DashboardStats>(`/api/dashboard?tzOffset=${tzOffset}`);
  },

  getCourses(options?: { includeSystem?: boolean }): Promise<{ courses: CourseSummary[] }> {
    const qs = options?.includeSystem ? '?includeSystem=1' : '';
    return apiFetch<{ courses: CourseSummary[] }>(`/api/courses${qs}`);
  },

  createCourse(courseIndex: CourseIndex, rawByteLength: number) {
    return apiFetch<{ course: CourseSummary }>('/api/courses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ courseIndex, rawByteLength }),
    });
  },

  uploadCourseSource(courseId: string, bytes: Uint8Array) {
    return apiFetch<{ ok: boolean }>(`/api/courses/${courseId}/source`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body: bytes as unknown as BodyInit,
    });
  },

  uploadChapter(courseId: string, idx: number, chapter: ChapterData) {
    return apiFetch<{ ok: boolean }>(`/api/courses/${courseId}/chapters/${idx}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chapter),
    });
  },

  uploadChapterChunk(courseId: string, chunkIdx: number, chapters: ChapterData[]) {
    return apiFetch<{ ok: boolean }>(`/api/courses/${courseId}/chunks/${chunkIdx}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chapters),
    });
  },

  invalidateCourseCache(courseId: string) {
    indexCache.delete(courseId);
    inFlightIndex.delete(courseId);
    nodeEditsCache.delete(courseId);
    inFlightNodeEdits.delete(courseId);
    for (const key of chunkCache.keys()) {
      if (key.startsWith(`${courseId}:`)) {
        chunkCache.delete(key);
      }
    }
    for (const key of inFlightChunk.keys()) {
      if (key.startsWith(`${courseId}:`)) {
        inFlightChunk.delete(key);
      }
    }
    void courseCache.deleteCourse(courseId);
  },

  async getChapterChunk(
    courseId: string,
    chunkIdx: number,
    contentVersion?: number,
  ): Promise<ChapterData[]> {
    const version = contentVersion ?? indexCache.get(courseId)?.contentVersion ?? 1;
    const cacheKey = makeChunkCacheKey(courseId, version, chunkIdx);
    const cached = chunkCache.get(cacheKey);
    if (cached) {
      setLru(chunkCache, cacheKey, cached, MAX_CHUNK_CACHE);
      return cached;
    }
    const existing = inFlightChunk.get(cacheKey);
    if (existing) return existing;

    const versionQuery = contentVersion !== undefined ? `?v=${contentVersion}` : '';
    const promise = (async () => {
      const idbCached = await courseCache.getChunk(courseId, version, chunkIdx);
      if (idbCached) {
        setLru(chunkCache, cacheKey, idbCached, MAX_CHUNK_CACHE);
        return idbCached;
      }
      const data = await apiFetch<ChapterData[]>(
        `/api/courses/${courseId}/chunks/${chunkIdx}${versionQuery}`,
      );
      setLru(chunkCache, cacheKey, data, MAX_CHUNK_CACHE);
      void courseCache.putChunk(courseId, version, chunkIdx, data);
      return data;
    })().finally(() => {
      inFlightChunk.delete(cacheKey);
    });
    inFlightChunk.set(cacheKey, promise);
    return promise;
  },

  getNodeEdits(courseId: string, chapterIdx?: number): Promise<{ nodeEdits: Record<string, string> }> {
    if (chapterIdx !== undefined) {
      return apiFetch<{ nodeEdits: Record<string, string> }>(
        `/api/courses/${courseId}/node-edits?chapterIdx=${chapterIdx}`,
      );
    }

    const cached = nodeEditsCache.get(courseId);
    if (cached) {
      setLru(nodeEditsCache, courseId, cached, MAX_INDEX_CACHE);
      return Promise.resolve({ nodeEdits: cached });
    }
    const existing = inFlightNodeEdits.get(courseId);
    if (existing) return existing;

    const promise = apiFetch<{ nodeEdits: Record<string, string> }>(
      `/api/courses/${courseId}/node-edits`,
    )
      .then((res) => {
        setLru(nodeEditsCache, courseId, res.nodeEdits, MAX_INDEX_CACHE);
        return res;
      })
      .finally(() => {
        inFlightNodeEdits.delete(courseId);
      });
    inFlightNodeEdits.set(courseId, promise);
    return promise;
  },

  async getCourseBundle(
    courseId: string,
    chapterIdx: number,
  ): Promise<{ index: CourseIndex; chapter: ChapterData; nodeEdits: Record<string, string> }> {
    const cachedIdx = indexCache.get(courseId);
    if (cachedIdx) {
      const version = cachedIdx.contentVersion ?? 1;
      const chunkIdx = Math.floor(chapterIdx / (cachedIdx.chunkSize ?? CHAPTER_CHUNK_SIZE));
      const chunkKey = makeChunkCacheKey(courseId, version, chunkIdx);
      const cachedChunk = chunkCache.get(chunkKey);
      const cachedEdits = nodeEditsCache.get(courseId);
      if (cachedChunk && cachedEdits) {
        const chapter = cachedChunk.find((ch) => ch.idx === chapterIdx);
        if (chapter) {
          setLru(indexCache, courseId, cachedIdx, MAX_INDEX_CACHE);
          setLru(chunkCache, chunkKey, cachedChunk, MAX_CHUNK_CACHE);
          setLru(nodeEditsCache, courseId, cachedEdits, MAX_INDEX_CACHE);
          return { index: cachedIdx, chapter, nodeEdits: cachedEdits };
        }
      }
    }

    const res = await apiFetch<CourseBundleResponse>(
      `/api/courses/${courseId}/index?chapterIdx=${chapterIdx}`,
    );
    const version = res.index.contentVersion ?? 1;
    setLru(indexCache, courseId, res.index, MAX_INDEX_CACHE);
    setLru(nodeEditsCache, courseId, res.nodeEdits, MAX_INDEX_CACHE);

    if (res.chunk) {
      const chunkKey = makeChunkCacheKey(courseId, version, res.chunkIdx);
      setLru(chunkCache, chunkKey, res.chunk, MAX_CHUNK_CACHE);
      void courseCache.putChunk(courseId, version, res.chunkIdx, res.chunk);
      const chapter = res.chunk.find((ch) => ch.idx === chapterIdx);
      if (chapter) {
        return { index: res.index, chapter, nodeEdits: res.nodeEdits };
      }
    }

    const fallback = await this.getChapter(courseId, chapterIdx);
    return { index: res.index, chapter: fallback.chapter, nodeEdits: fallback.nodeEdits };
  },

  async loadSingleChapter(
    courseIndex: CourseIndex,
    idx: number,
  ): Promise<{ chapter: ChapterData; nodeEdits: Record<string, string> }> {
    if (courseIndex.chunkSize) {
      const chunkIdx = Math.floor(idx / courseIndex.chunkSize);
      const contentVersion = courseIndex.contentVersion ?? 1;
      const cachedEdits = nodeEditsCache.get(courseIndex.id);
      const [chunk, nodeEdits] = await Promise.all([
        this.getChapterChunk(courseIndex.id, chunkIdx, contentVersion),
        cachedEdits
          ? Promise.resolve(cachedEdits)
          : this.getNodeEdits(courseIndex.id).then((r) => {
              nodeEditsCache.set(courseIndex.id, r.nodeEdits);
              return r.nodeEdits;
            }),
      ]);
      const chapter = chunk.find((ch) => ch.idx === idx);
      if (chapter) {
        return { chapter, nodeEdits };
      }
    }
    return this.getChapter(courseIndex.id, idx);
  },

  async loadAllCourseChapters(courseIndex: CourseIndex): Promise<ChapterData[]> {
    if (courseIndex.chunkSize && courseIndex.chapters.length > 0) {
      const totalChunks = Math.ceil(courseIndex.chapters.length / courseIndex.chunkSize);
      const contentVersion = courseIndex.contentVersion ?? 1;
      const chunkIndices = Array.from({ length: totalChunks }, (_, i) => i);
      const results: ChapterData[][] = new Array(totalChunks);
      await runPool(chunkIndices, 6, async (cIdx) => {
        results[cIdx] = await this.getChapterChunk(courseIndex.id, cIdx, contentVersion);
      });
      return results.flat().sort((a, b) => a.idx - b.idx);
    }

    const chapters: ChapterData[] = new Array(courseIndex.chapters.length);
    await runPool(courseIndex.chapters, 6, async (meta, i) => {
      const res = await this.getChapter(courseIndex.id, meta.idx);
      chapters[i] = res.chapter;
    });
    return chapters;
  },

  reimportCourse(
    courseId: string,
    courseIndex: CourseIndex,
    validLineIds?: string[],
    chunkCount?: number,
  ) {
    this.invalidateCourseCache(courseId);
    return apiFetch<{ ok: boolean }>(`/api/courses/${courseId}/reimport`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ courseIndex, validLineIds, chunkCount }),
    });
  },

  updateCourse(
    courseId: string,
    patch: {
      name?: string;
      color?: CourseColor;
      puzzleFirstMoveAuto?: boolean;
      treatAsExercises?: boolean;
      tags?: string[];
      lichessStudyId?: string | null;
    },
  ) {
    indexCache.delete(courseId);
    return apiFetch<{ ok: boolean }>(`/api/courses/${courseId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  },

  async saveChapterTree(courseId: string, chapterIdx: number, chapter: ChapterData) {
    const res = await apiFetch<{
      ok: boolean;
      contentVersion: number;
      lineCount: number;
      chapterLineCount: number;
    }>(`/api/courses/${courseId}/chapters/${chapterIdx}/tree`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chapter }),
    });
    this.invalidateCourseCache(courseId);
    return res;
  },

  fetchLichessStudy(urlOrId: string): Promise<{ studyId: string; pgn: string; suggestedName: string }> {
    return apiFetch<{ studyId: string; pgn: string; suggestedName: string }>(
      `/api/courses/import-lichess-study?url=${encodeURIComponent(urlOrId)}`,
    );
  },

  deleteCourse(courseId: string) {
    this.invalidateCourseCache(courseId);
    return apiFetch<{ ok: boolean }>(`/api/courses/${courseId}`, {
      method: 'DELETE',
    });
  },

  async getCourseIndex(courseId: string): Promise<CourseIndex> {
    const cached = indexCache.get(courseId);
    if (cached) {
      setLru(indexCache, courseId, cached, MAX_INDEX_CACHE);
      return cached;
    }
    const existing = inFlightIndex.get(courseId);
    if (existing) return existing;

    const promise = apiFetch<CourseIndex>(`/api/courses/${courseId}/index`)
      .then((data) => {
        setLru(indexCache, courseId, data, MAX_INDEX_CACHE);
        return data;
      })
      .finally(() => {
        inFlightIndex.delete(courseId);
      });
    inFlightIndex.set(courseId, promise);
    return promise;
  },

  getChapter(
    courseId: string,
    idx: number,
  ): Promise<{ chapter: ChapterData; nodeEdits: Record<string, string> }> {
    return apiFetch<{ chapter: ChapterData; nodeEdits: Record<string, string> }>(
      `/api/courses/${courseId}/chapters/${idx}`,
    );
  },

  updateChapter(
    courseId: string,
    idx: number,
    patch: {
      title?: string;
      colorOverride?: CourseColor | null;
      exerciseOverride?: boolean | null;
      firstMoveAutoOverride?: boolean | null;
    },
  ) {
    indexCache.delete(courseId);
    return apiFetch<{ ok: boolean }>(`/api/courses/${courseId}/chapters/${idx}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  },

  async saveNodeEdit(courseId: string, nodeId: string, chapterIdx: number, comment: string) {
    const res = await apiFetch<{ ok: boolean }>(`/api/courses/${courseId}/node-edits/${nodeId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chapterIdx, comment }),
    });
    const cached = nodeEditsCache.get(courseId);
    if (cached) {
      const next = { ...cached, [nodeId]: comment };
      setLru(nodeEditsCache, courseId, next, MAX_INDEX_CACHE);
    }
    return res;
  },

  getLearnState(
    courseId: string,
  ): Promise<{ learnedLineIds: string[]; suspendedLineIds?: string[]; cards: CardRecord[] }> {
    return apiFetch<{ learnedLineIds: string[]; suspendedLineIds?: string[]; cards: CardRecord[] }>(
      `/api/training/learn?courseId=${encodeURIComponent(courseId)}`,
    );
  },

  suspendLine(payload: {
    courseId: string;
    chapterIdx: number;
    lineId: string;
    suspended: boolean;
  }) {
    return apiFetch<{ ok: boolean }>('/api/training/suspend-line', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  markLineKnown(payload: {
    courseId: string;
    chapterIdx: number;
    lineId: string;
    cards: Array<CardRecord & { rating: number; logId?: string }>;
  }) {
    return apiFetch<{ ok: boolean; savedCards: number }>('/api/training/mark-known', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  getReviewCards(courseId?: string): Promise<{ cards: CardRecord[] }> {
    const qs = courseId ? `?courseId=${encodeURIComponent(courseId)}` : '';
    return apiFetch<{ cards: CardRecord[] }>(`/api/training/review${qs}`);
  },

  completeLine(payload: {
    courseId: string;
    chapterIdx: number;
    lineId: string;
    cards: Array<CardRecord & { rating: number; logId?: string }>;
    reviewedAt?: number;
  }) {
    return apiFetch<{ ok: boolean; savedCards: number }>('/api/training/complete-line', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  completeReview(payload: {
    courseId: string;
    cards: Array<CardRecord & { rating: number; logId?: string }>;
    reviewedAt?: number;
  }) {
    return apiFetch<{ ok: boolean; savedCards: number }>('/api/training/complete-review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  getPuzzleStats(courseId?: string): Promise<PuzzleStats> {
    const qs = courseId ? `?courseId=${encodeURIComponent(courseId)}` : '';
    return apiFetch<PuzzleStats>(`/api/puzzles/stats${qs}`);
  },

  recordPuzzleResult(
    payload: {
      courseId: string;
      cardId?: string | null;
      rating: number;
      statsCourseId?: string;
      logId?: string;
      reviewedAt?: number;
    },
    options?: { skipStats?: boolean },
  ) {
    const qs = options?.skipStats ? '?skipStats=1' : '';
    return apiFetch<{ ok: boolean; stats?: PuzzleStats }>(`/api/puzzles/result${qs}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  getSettings(): Promise<{ settings: AppSettings }> {
    return apiFetch<{ settings: AppSettings }>('/api/settings');
  },

  saveSettings(settings: AppSettings): Promise<{ settings: AppSettings }> {
    return apiFetch<{ settings: AppSettings }>('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
  },

  patchSettings(partial: Partial<AppSettings>): Promise<{ settings: AppSettings }> {
    return apiFetch<{ settings: AppSettings }>('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(partial),
    });
  },

  getExplorer(
    db: 'masters' | 'lichess',
    fen: string,
    signal?: AbortSignal,
    options?: { ratings?: string; speeds?: string; topGames?: number },
  ): Promise<ExplorerResponse> {
    const params = new URLSearchParams({ db, fen });
    if (options?.ratings) params.set('ratings', options.ratings);
    if (options?.speeds) params.set('speeds', options.speeds);
    if (options?.topGames !== undefined) params.set('topGames', String(options.topGames));
    return apiFetch<ExplorerResponse>(
      `/api/explorer?${params.toString()}`,
      signal ? { signal } : undefined,
    );
  },

  exportFullBackup(): Promise<Record<string, unknown>> {
    return apiFetch<Record<string, unknown>>('/api/settings/export-backup');
  },

  applyGameEvidence(payload: GameEvidencePayload): Promise<{ ok: boolean }> {
    return apiFetch<{ ok: boolean }>('/api/training/game-evidence', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  getScannerAccounts(): Promise<{ accounts: LinkedAccount[] }> {
    return apiFetch<{ accounts: LinkedAccount[] }>('/api/scanner/accounts');
  },

  saveScannerAccount(payload: {
    platform: Platform;
    username: string;
    timeClasses?: TimeClass[];
    fsrsCreditGoodEnabled?: boolean;
  }): Promise<{ account: LinkedAccount }> {
    return apiFetch<{ account: LinkedAccount }>('/api/scanner/accounts', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  syncScannerGames(
    payload: SyncScannerGamesPayload,
  ): Promise<{ ok: boolean; syncedCount: number; bundleKey: string }> {
    return apiFetch<{ ok: boolean; syncedCount: number; bundleKey: string }>(
      '/api/scanner/sync',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    );
  },

  getScannerGames(params?: {
    limit?: number;
    offset?: number;
    color?: 'white' | 'black';
    status?: 'pending' | 'rep_done' | 'analyzed';
    timeClass?: string;
  }): Promise<{ games: ImportedGameSummary[]; total?: number }> {
    const search = new URLSearchParams();
    if (params?.limit !== undefined) search.set('limit', String(params.limit));
    if (params?.offset !== undefined) search.set('offset', String(params.offset));
    if (params?.color) search.set('color', params.color);
    if (params?.status) search.set('status', params.status);
    if (params?.timeClass) search.set('time_class', params.timeClass);
    const qs = search.toString();
    return apiFetch<{ games: ImportedGameSummary[]; total?: number }>(
      `/api/scanner/games${qs ? `?${qs}` : ''}`,
    );
  },

  async getScannerBundle<T = unknown>(key: string): Promise<T> {
    const normalizedKey = key.replace(/^\/+/, '');
    const res = await apiFetchResponse(`/api/scanner/bundles/${normalizedKey}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    return decodeMaybeGzipJson<T>(bytes);
  },

  recordRepertoireEvents(
    events: GameRepertoireEventPayload[],
  ): Promise<{ ok: boolean; inserted?: number }> {
    return apiFetch<{ ok: boolean; inserted?: number }>('/api/scanner/repertoire-events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events }),
    });
  },

  getRepertoireReport(): Promise<RepertoireReport> {
    return apiFetch<RepertoireReport>('/api/scanner/repertoire-report');
  },

  getBookEvals(fens: string[]): Promise<{ evals: Record<string, Tier0EvalEntry> }> {
    const uniqueFens = Array.from(new Set(fens)).slice(0, 50);
    if (uniqueFens.length === 0) {
      return Promise.resolve({ evals: {} });
    }
    const qs = new URLSearchParams({ fens: uniqueFens.join(',') }).toString();
    return apiFetch<{ evals: Record<string, Tier0EvalEntry> }>(`/api/scanner/book-evals?${qs}`);
  },

  uploadAnalysisBatch(
    payload: AnalysisBatchPayload,
  ): Promise<{ ok: boolean; analyzedGames?: number; mistakesInserted?: number }> {
    return apiFetch<{ ok: boolean; analyzedGames?: number; mistakesInserted?: number }>(
      '/api/scanner/analysis/batch',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    );
  },

  getScannerProfile(): Promise<PlayerProfile> {
    return apiFetch<PlayerProfile>('/api/scanner/profile');
  },

  getScannerMistakes(limit = 100): Promise<{ mistakes: MistakeEventRecord[] }> {
    return apiFetch<{ mistakes: MistakeEventRecord[] }>(
      `/api/scanner/mistakes?limit=${encodeURIComponent(String(limit))}`,
    );
  },

  getScannerInsights(): Promise<{
    profile: PlayerProfile;
    recommendations: OpeningRecommendation[];
    theoryCapacity: number;
    graphVersion: string;
    studyStatus: 'preregistered-baseline' | 'validated' | 'rejected';
    validated: boolean;
    coachReport: CoachReport | null;
  }> {
    return apiFetch('/api/scanner/insights');
  },

  syncMistakesCourse(
    mistakes?: MistakeEventRecord[],
  ): Promise<{ ok: boolean; chapterCount?: number; contentVersion?: number }> {
    return apiFetch<{ ok: boolean; chapterCount?: number; contentVersion?: number }>(
      '/api/scanner/mistakes/sync-course',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mistakes ? { mistakes } : {}),
      },
    );
  },

  flagMistakeTag(tagEventId: string, flagged = true): Promise<TagPrecisionStat> {
    return apiFetch<TagPrecisionStat>(
      `/api/scanner/tags/${encodeURIComponent(tagEventId)}/flag`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flagged }),
      },
    );
  },

  getOpeningRecommendations(): Promise<{ recommendations: OpeningRecommendation[] }> {
    return apiFetch<{ recommendations: OpeningRecommendation[] }>('/api/scanner/recommendations');
  },

  generateCoachReport(options?: { forceRefresh?: boolean }): Promise<CoachReport> {
    return apiFetch<CoachReport>('/api/scanner/coach-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options ?? {}),
    });
  },
};
