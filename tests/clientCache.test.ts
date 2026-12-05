import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/client/api/client';
import { courseCache, makeChunkCacheKey } from '../src/client/api/courseCache';
import type { ChapterData, CourseIndex } from '../src/shared/types';

function createFakeIndexedDb() {
  const storeData = new Map<string, unknown>();

  const makeReq = <T>(getResult: () => T) => {
    const req: {
      result?: T;
      error?: unknown;
      onsuccess?: (() => void) | null;
      onerror?: (() => void) | null;
      onupgradeneeded?: (() => void) | null;
      onblocked?: (() => void) | null;
    } = {};
    queueMicrotask(() => {
      req.result = getResult();
      req.onsuccess?.();
    });
    return req;
  };

  const objectStore = {
    get(key: string) {
      return makeReq(() => storeData.get(key));
    },
    put(value: unknown, key: string) {
      return makeReq(() => {
        storeData.set(key, value);
        return key;
      });
    },
    delete(keyOrRange: unknown) {
      return makeReq(() => {
        if (typeof keyOrRange === 'string') {
          storeData.delete(keyOrRange);
        } else if (
          keyOrRange &&
          typeof keyOrRange === 'object' &&
          'lower' in keyOrRange &&
          'upper' in keyOrRange
        ) {
          const { lower, upper } = keyOrRange as { lower: string; upper: string };
          for (const k of Array.from(storeData.keys())) {
            if (k >= lower && k <= upper) storeData.delete(k);
          }
        }
        return undefined;
      });
    },
    clear() {
      return makeReq(() => {
        storeData.clear();
        return undefined;
      });
    },
    openCursor() {
      const keys = Array.from(storeData.keys());
      let idx = 0;
      const req: {
        result?: unknown;
        onsuccess?: (() => void) | null;
        onerror?: (() => void) | null;
      } = {};
      const emit = () => {
        queueMicrotask(() => {
          if (idx >= keys.length) {
            req.result = null;
            req.onsuccess?.();
            return;
          }
          const key = keys[idx++]!;
          req.result = {
            key,
            value: storeData.get(key),
            delete: () => {
              storeData.delete(key);
            },
            continue: emit,
          };
          req.onsuccess?.();
        });
      };
      emit();
      return req;
    },
  };

  const fakeDb = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => objectStore,
    transaction: () => ({
      objectStore: () => objectStore,
    }),
  };

  const fakeIndexedDB = {
    open() {
      const req: {
        result?: unknown;
        onsuccess?: (() => void) | null;
        onerror?: (() => void) | null;
        onupgradeneeded?: (() => void) | null;
        onblocked?: (() => void) | null;
      } = {};
      queueMicrotask(() => {
        req.result = fakeDb;
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };

  return { fakeIndexedDB, storeData };
}

describe('Client API caching & bootstrap', () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, v);
        },
        removeItem: (k: string) => {
          storage.delete(k);
        },
      },
    });
    api.clearClientCaches();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('caches bundle nodeEdits across chapter switches and preserves empty comment edits', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/courses/c1/index?chapterIdx=0')) {
        return new Response(
          JSON.stringify({
            index: {
              id: 'c1',
              name: 'Course 1',
              color: 'white',
              createdAt: 1,
              updatedAt: 1,
              chunkSize: 25,
              chapters: [{ idx: 0 }, { idx: 1 }],
            },
            chunk: [
              { idx: 0, id: 'ch0', title: 'Ch 0' },
              { idx: 1, id: 'ch1', title: 'Ch 1' },
            ],
            chunkIdx: 0,
            nodeEdits: { 'n-0': 'Note 0', 'n-1': 'Note 1' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/courses/c1/node-edits/n-0') && init?.method === 'PUT') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const b0 = await api.getCourseBundle('c1', 0);
    expect(b0.nodeEdits).toEqual({ 'n-0': 'Note 0', 'n-1': 'Note 1' });

    // Switching to chapter 1 in same chunk hits cache with 0 extra fetches
    const b1 = await api.getCourseBundle('c1', 1);
    expect(b1.chapter.id).toBe('ch1');
    expect(b1.nodeEdits).toEqual({ 'n-0': 'Note 0', 'n-1': 'Note 1' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Repeated getNodeEdits('c1') also hits cache (0 extra fetches)
    const editsRes = await api.getNodeEdits('c1');
    expect(editsRes.nodeEdits['n-1']).toBe('Note 1');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Saving an empty comment preserves '' in cache instead of deleting the key
    await api.saveNodeEdit('c1', 'n-0', 0, '');
    const afterBlank = await api.getNodeEdits('c1');
    expect(afterBlank.nodeEdits['n-0']).toBe('');
    expect('n-0' in afterBlank.nodeEdits).toBe(true);
  });

  it('consumes bootstrap dashboard flag exactly once per fresh bootstrap', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            authenticated: true,
            mode: 'bypass',
            dashboard: {
              dueToday: 3,
              reviewsToday: 1,
              currentStreak: 2,
              overallAccuracy: 90,
              heatmap: [],
              courses: [],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    const boot = await api.getBootstrap(true);
    expect(boot.dashboard?.dueToday).toBe(3);
    expect(api.consumeBootstrapDashboard()).toBe(true);
    expect(api.consumeBootstrapDashboard()).toBe(false);
  });

  it('fetches versioned chunk URLs (?v=...) and persists/invalidates chunks in IndexedDB', async () => {
    const { fakeIndexedDB, storeData } = createFakeIndexedDb();
    vi.stubGlobal('indexedDB', fakeIndexedDB);

    const sampleChapters: ChapterData[] = [
      {
        idx: 0,
        id: 'ch0',
        title: 'Chapter 1',
        headers: {},
        detectedColor: 'white',
        lineCount: 1,
        isExercise: false,
        startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        root: {
          id: 'root',
          san: '',
          uci: '',
          fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
          ply: 0,
          turn: 'w',
          nags: [],
          preComments: [],
          comments: [],
          arrows: [],
          highlights: [],
          tquTags: [],
          isNullMove: false,
          children: [],
        },
      },
    ];

    const fetchedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        fetchedUrls.push(url);
        if (url.startsWith('/api/courses/c-ver/chunks/0')) {
          return new Response(JSON.stringify(sampleChapters), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    const courseIndex: CourseIndex = {
      id: 'c-ver',
      name: 'Versioned Course',
      color: 'white',
      createdAt: 1,
      updatedAt: 1,
      chunkSize: 25,
      contentVersion: 3,
      chapters: [
        {
          idx: 0,
          id: 'ch0',
          title: 'Chapter 1',
          headers: {},
          detectedColor: 'white',
          colorOverride: null,
          lineCount: 1,
          isExercise: false,
          startFen: sampleChapters[0]!.startFen,
          moveCount: 0,
        },
      ],
    };

    const chapters = await api.loadAllCourseChapters(courseIndex);
    expect(chapters).toHaveLength(1);
    expect(fetchedUrls).toEqual(['/api/courses/c-ver/chunks/0?v=3']);

    // Allow microtasks for fire-and-forget IDB putChunk to settle
    await new Promise((r) => setTimeout(r, 0));
    expect(storeData.has(makeChunkCacheKey('c-ver', 3, 0))).toBe(true);

    // Pre-populate another version in IDB directly and verify getChapterChunk reads IDB without fetching
    await courseCache.putChunk('c-ver', 4, 0, sampleChapters);
    const fromIdb = await api.getChapterChunk('c-ver', 0, 4);
    expect(fromIdb).toHaveLength(1);
    expect(fetchedUrls).toHaveLength(1);

    // Also store another course's chunk so we can verify course-scoped invalidation
    await courseCache.putChunk('other-course', 1, 0, sampleChapters);

    api.invalidateCourseCache('c-ver');
    await new Promise((r) => setTimeout(r, 0));
    expect(storeData.has(makeChunkCacheKey('c-ver', 3, 0))).toBe(false);
    expect(storeData.has(makeChunkCacheKey('c-ver', 4, 0))).toBe(false);
    expect(storeData.has(makeChunkCacheKey('other-course', 1, 0))).toBe(true);

    // clearClientCaches clears everything in IndexedDB too
    api.clearClientCaches();
    await new Promise((r) => setTimeout(r, 0));
    expect(storeData.size).toBe(0);
  });
});
