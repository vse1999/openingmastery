import type {
  AppSettings,
  CardRecord,
  ChapterData,
  CourseColor,
  CourseIndex,
  CourseSummary,
  DashboardStats,
  ExplorerResponse,
  PuzzleStats,
} from '@shared/types';

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody.error) message = errBody.error;
    } catch {
      // ignore non-json
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

const chunkCache = new Map<string, ChapterData[]>();
const indexCache = new Map<string, CourseIndex>();

export async function runPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let nextIdx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      await worker(items[idx]!, idx);
    }
  });
  await Promise.all(runners);
}

export const api = {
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

  getCourses(): Promise<{ courses: CourseSummary[] }> {
    return apiFetch<{ courses: CourseSummary[] }>('/api/courses');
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
    for (const key of chunkCache.keys()) {
      if (key.startsWith(`${courseId}:`)) {
        chunkCache.delete(key);
      }
    }
  },

  async getChapterChunk(courseId: string, chunkIdx: number): Promise<ChapterData[]> {
    const cacheKey = `${courseId}:${chunkIdx}`;
    const cached = chunkCache.get(cacheKey);
    if (cached) return cached;
    const data = await apiFetch<ChapterData[]>(`/api/courses/${courseId}/chunks/${chunkIdx}`);
    chunkCache.set(cacheKey, data);
    return data;
  },

  getNodeEdits(courseId: string, chapterIdx?: number): Promise<{ nodeEdits: Record<string, string> }> {
    const qs = chapterIdx !== undefined ? `?chapterIdx=${chapterIdx}` : '';
    return apiFetch<{ nodeEdits: Record<string, string> }>(`/api/courses/${courseId}/node-edits${qs}`);
  },

  async loadSingleChapter(
    courseIndex: CourseIndex,
    idx: number,
  ): Promise<{ chapter: ChapterData; nodeEdits: Record<string, string> }> {
    if (courseIndex.chunkSize) {
      const chunkIdx = Math.floor(idx / courseIndex.chunkSize);
      const [chunk, editsRes] = await Promise.all([
        this.getChapterChunk(courseIndex.id, chunkIdx),
        this.getNodeEdits(courseIndex.id, idx),
      ]);
      const chapter = chunk.find((ch) => ch.idx === idx);
      if (chapter) {
        return { chapter, nodeEdits: editsRes.nodeEdits };
      }
    }
    return this.getChapter(courseIndex.id, idx);
  },

  async loadAllCourseChapters(courseIndex: CourseIndex): Promise<ChapterData[]> {
    if (courseIndex.chunkSize && courseIndex.chapters.length > 0) {
      const totalChunks = Math.ceil(courseIndex.chapters.length / courseIndex.chunkSize);
      const chunkIndices = Array.from({ length: totalChunks }, (_, i) => i);
      const results: ChapterData[][] = new Array(totalChunks);
      await runPool(chunkIndices, 6, async (cIdx) => {
        results[cIdx] = await this.getChapterChunk(courseIndex.id, cIdx);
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

  reimportCourse(courseId: string, courseIndex: CourseIndex, validLineIds?: string[]) {
    this.invalidateCourseCache(courseId);
    return apiFetch<{ ok: boolean }>(`/api/courses/${courseId}/reimport`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ courseIndex, validLineIds }),
    });
  },

  updateCourse(courseId: string, patch: { name?: string; color?: CourseColor }) {
    indexCache.delete(courseId);
    return apiFetch<{ ok: boolean }>(`/api/courses/${courseId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  },

  deleteCourse(courseId: string) {
    this.invalidateCourseCache(courseId);
    return apiFetch<{ ok: boolean }>(`/api/courses/${courseId}`, {
      method: 'DELETE',
    });
  },

  async getCourseIndex(courseId: string): Promise<CourseIndex> {
    const cached = indexCache.get(courseId);
    if (cached) return cached;
    const data = await apiFetch<CourseIndex>(`/api/courses/${courseId}/index`);
    indexCache.set(courseId, data);
    return data;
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
    patch: { title?: string; colorOverride?: CourseColor | null },
  ) {
    indexCache.delete(courseId);
    return apiFetch<{ ok: boolean }>(`/api/courses/${courseId}/chapters/${idx}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  },

  saveNodeEdit(courseId: string, nodeId: string, chapterIdx: number, comment: string) {
    return apiFetch<{ ok: boolean }>(`/api/courses/${courseId}/node-edits/${nodeId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chapterIdx, comment }),
    });
  },

  getLearnState(courseId: string): Promise<{ learnedLineIds: string[]; cards: CardRecord[] }> {
    return apiFetch<{ learnedLineIds: string[]; cards: CardRecord[] }>(
      `/api/training/learn?courseId=${encodeURIComponent(courseId)}`,
    );
  },

  getReviewCards(courseId?: string): Promise<{ cards: CardRecord[] }> {
    const qs = courseId ? `?courseId=${encodeURIComponent(courseId)}` : '';
    return apiFetch<{ cards: CardRecord[] }>(`/api/training/review${qs}`);
  },

  completeLine(payload: {
    courseId: string;
    chapterIdx: number;
    lineId: string;
    cards: Array<CardRecord & { rating: number }>;
  }) {
    return apiFetch<{ ok: boolean; savedCards: number }>('/api/training/complete-line', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  completeReview(payload: {
    courseId: string;
    cards: Array<CardRecord & { rating: number }>;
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

  recordPuzzleResult(payload: {
    courseId: string;
    cardId?: string | null;
    rating: number;
    statsCourseId?: string;
  }) {
    return apiFetch<{ ok: boolean; stats: PuzzleStats }>('/api/puzzles/result', {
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

  getExplorer(db: 'masters' | 'lichess', fen: string): Promise<ExplorerResponse> {
    return apiFetch<ExplorerResponse>(
      `/api/explorer?db=${encodeURIComponent(db)}&fen=${encodeURIComponent(fen)}`,
    );
  },
};
