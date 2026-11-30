import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/client/api/client';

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
});
