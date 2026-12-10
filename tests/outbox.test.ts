import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CardRecord, PuzzleStats } from '../src/shared/types';
import { ApiError } from '../src/client/api/client';
import {
  createTrainingOutbox,
  isPermanentClientError,
  MemoryOutboxStore,
  type OutboxTransport,
} from '../src/client/api/outbox';

function makeCard(id: string, overrides: Partial<CardRecord> = {}): CardRecord & { rating: number } {
  return {
    id,
    courseId: 'course-1',
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -',
    uci: 'e2e4',
    san: 'e4',
    due: 2000,
    stability: 1.5,
    difficulty: 5.0,
    elapsedDays: 0,
    scheduledDays: 1,
    reps: 1,
    lapses: 0,
    state: 1,
    lastReview: 1000,
    rating: 3,
    ...overrides,
  };
}

describe('Training outbox (FIFO, retries, idempotency, poison drop)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('flushes mutations strictly FIFO one at a time', async () => {
    const order: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const transport: OutboxTransport = {
      async completeLine(payload) {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        order.push(`start:line:${payload.lineId}`);
        if (payload.lineId === 'line-1') {
          await firstGate;
        }
        order.push(`end:line:${payload.lineId}`);
        inFlight--;
        return { ok: true, savedCards: payload.cards.length };
      },
      async completeReview(payload) {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        order.push(`start:review:${payload.cards[0]?.id}`);
        order.push(`end:review:${payload.cards[0]?.id}`);
        inFlight--;
        return { ok: true, savedCards: payload.cards.length };
      },
      async recordPuzzleResult(payload) {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        order.push(`start:puzzle:${payload.cardId}`);
        order.push(`end:puzzle:${payload.cardId}`);
        inFlight--;
        return {
          ok: true,
          stats: { totalSolved: 1, accuracy: 100, currentStreak: 1, lapsesByCardKey: {} },
        };
      },
    };

    const outbox = createTrainingOutbox({
      store: new MemoryOutboxStore(),
      transport,
      listenOnline: false,
      autoStart: false,
    });

    // Enqueue 3 items back-to-back without awaiting flush
    const p1 = outbox.enqueueCompleteLine({
      courseId: 'course-1',
      chapterIdx: 0,
      lineId: 'line-1',
      cards: [makeCard('c1')],
    });
    const p2 = outbox.enqueueCompleteReview({
      courseId: 'course-1',
      cards: [makeCard('c2')],
    });
    const p3 = outbox.enqueuePuzzleResult({
      courseId: 'course-1',
      cardId: 'c3',
      rating: 3,
    });

    await Promise.all([p1, p2, p3]);
    releaseFirst();
    await outbox.flush();

    expect(maxInFlight).toBe(1);
    expect(order).toEqual([
      'start:line:line-1',
      'end:line:line-1',
      'start:review:c2',
      'end:review:c2',
      'start:puzzle:c3',
      'end:puzzle:c3',
    ]);
    expect(outbox.getSnapshot()).toEqual({
      pendingCount: 0,
      syncing: false,
      lastError: null,
    });
    outbox.dispose();
  });

  it('preserves client-generated logId across transient retries and backs off exponentially', async () => {
    vi.useFakeTimers();
    const seenLogIds: string[] = [];
    let attempts = 0;

    const transport: OutboxTransport = {
      async completeLine(payload) {
        attempts++;
        seenLogIds.push(payload.cards[0]!.logId);
        if (attempts < 3) {
          throw new ApiError('Service Unavailable', 503);
        }
        return { ok: true, savedCards: payload.cards.length };
      },
      async completeReview() {
        return { ok: true, savedCards: 0 };
      },
      async recordPuzzleResult() {
        return {
          ok: true,
          stats: { totalSolved: 0, accuracy: null, currentStreak: 0, lapsesByCardKey: {} },
        };
      },
    };

    let idCounter = 0;
    const outbox = createTrainingOutbox({
      store: new MemoryOutboxStore(),
      transport,
      baseRetryDelayMs: 2000,
      maxRetryDelayMs: 60_000,
      generateId: () => `gen-id-${++idCounter}`,
      listenOnline: false,
      autoStart: false,
    });

    await outbox.enqueueCompleteLine({
      courseId: 'course-1',
      chapterIdx: 0,
      lineId: 'line-1',
      cards: [makeCard('c1')],
    });

    // Wait for first attempt to fail
    await outbox.flush();
    expect(attempts).toBe(1);
    expect(outbox.getSnapshot()).toEqual({
      pendingCount: 1,
      syncing: false,
      lastError: 'Service Unavailable',
    });

    // Advance 2000ms -> 2nd attempt fails, schedules 4000ms backoff
    await vi.advanceTimersByTimeAsync(2000);
    expect(attempts).toBe(2);
    expect(outbox.getSnapshot().pendingCount).toBe(1);

    // Advance 3999ms -> still hasn't retried yet
    await vi.advanceTimersByTimeAsync(3999);
    expect(attempts).toBe(2);

    // Advance 1ms (4000ms total) -> 3rd attempt succeeds
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(3);
    expect(seenLogIds).toEqual(['gen-id-1', 'gen-id-1', 'gen-id-1']);
    expect(outbox.getSnapshot()).toEqual({
      pendingCount: 0,
      syncing: false,
      lastError: null,
    });

    outbox.dispose();
  });

  it('drops permanent 4xx poison entries so subsequent mutations still flush', async () => {
    const flushedCards: string[] = [];

    const transport: OutboxTransport = {
      async completeLine() {
        return { ok: true, savedCards: 0 };
      },
      async completeReview(payload) {
        const cardId = payload.cards[0]!.id;
        if (cardId === 'poison-card') {
          throw new ApiError('Course not found', 404);
        }
        flushedCards.push(cardId);
        return { ok: true, savedCards: 1 };
      },
      async recordPuzzleResult() {
        return {
          ok: true,
          stats: { totalSolved: 0, accuracy: null, currentStreak: 0, lapsesByCardKey: {} },
        };
      },
    };

    const store = new MemoryOutboxStore();
    const outbox = createTrainingOutbox({
      store,
      transport,
      listenOnline: false,
      autoStart: false,
    });

    const snapshots: Array<{ pendingCount: number; syncing: boolean; lastError: string | null }> =
      [];
    outbox.subscribe(() => {
      snapshots.push(outbox.getSnapshot());
    });

    await store.enqueue({
      type: 'complete-review',
      payload: { courseId: 'deleted-course', cards: [{ ...makeCard('poison-card'), logId: 'l1' }] },
      createdAt: Date.now(),
    });
    await store.enqueue({
      type: 'complete-review',
      payload: { courseId: 'course-1', cards: [{ ...makeCard('good-card'), logId: 'l2' }] },
      createdAt: Date.now(),
    });

    await outbox.flush();

    expect(flushedCards).toEqual(['good-card']);
    expect(await store.count()).toBe(0);
    // Recorded the 404 error before good-card succeeded and cleared lastError
    expect(snapshots.some((s) => s.lastError === 'Course not found')).toBe(true);
    expect(outbox.getSnapshot()).toEqual({
      pendingCount: 0,
      syncing: false,
      lastError: null,
    });

    outbox.dispose();
  });

  it('invokes response callback on puzzle result success and classifies transient vs permanent errors', async () => {
    expect(isPermanentClientError(new ApiError('Bad Request', 400))).toBe(true);
    expect(isPermanentClientError(new ApiError('Not Found', 404))).toBe(true);
    expect(isPermanentClientError(new ApiError('Unauthorized', 401))).toBe(false);
    expect(isPermanentClientError(new ApiError('Request Timeout', 408))).toBe(false);
    expect(isPermanentClientError(new ApiError('Too Many Requests', 429))).toBe(false);
    expect(isPermanentClientError(new ApiError('Internal Error', 500))).toBe(false);
    expect(isPermanentClientError(new TypeError('Failed to fetch'))).toBe(false);

    const serverStats: PuzzleStats = {
      totalSolved: 5,
      accuracy: 80,
      currentStreak: 3,
      lapsesByCardKey: { 'card-x': 2 },
    };

    const transport: OutboxTransport = {
      async completeLine() {
        return { ok: true, savedCards: 0 };
      },
      async completeReview() {
        return { ok: true, savedCards: 0 };
      },
      async recordPuzzleResult(payload) {
        expect(payload.logId).toBe('puzzle-uuid-1');
        return { ok: true, stats: serverStats };
      },
    };

    const outbox = createTrainingOutbox({
      store: new MemoryOutboxStore(),
      transport,
      generateId: () => 'puzzle-uuid-1',
      listenOnline: false,
      autoStart: false,
    });

    const onSuccess = vi.fn();
    await outbox.enqueuePuzzleResult(
      { courseId: 'course-1', cardId: 'card-x', rating: 3 },
      onSuccess,
    );
    await outbox.flush();

    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledWith({ ok: true, stats: serverStats });
    outbox.dispose();
  });

  it('silently skips 409 stale game-evidence without setting lastError', async () => {
    const snapshots: Array<{ pendingCount: number; syncing: boolean; lastError: string | null }> = [];
    const onSuccessStale = vi.fn();
    const onSuccessFresh = vi.fn();

    const transport: OutboxTransport = {
      async completeLine() {
        return { ok: true, savedCards: 0 };
      },
      async completeReview() {
        return { ok: true, savedCards: 0 };
      },
      async recordPuzzleResult() {
        return {
          ok: true,
          stats: { totalSolved: 0, accuracy: null, currentStreak: 0, lapsesByCardKey: {} },
        };
      },
      async applyGameEvidence(payload) {
        if (payload.event.id === 'evt-stale') {
          throw new ApiError('Stale card state', 409);
        }
        return { ok: true, applied: true };
      },
    };

    const outbox = createTrainingOutbox({
      store: new MemoryOutboxStore(),
      transport,
      listenOnline: false,
      autoStart: false,
    });

    outbox.subscribe(() => {
      snapshots.push(outbox.getSnapshot());
    });

    const baseEvent = {
      gameId: 'g-1',
      ply: 3,
      courseId: 'course-1',
      chapterIdx: 0,
      cardId: 'c1',
      fenKey: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -',
      playedUci: 'g1f3',
      expectedUci: 'd2d4',
      outcome: 'wrong' as const,
      fsrsApplied: true,
      gameEndTime: 5000,
    };

    await outbox.enqueueGameEvidence(
      {
        courseId: 'course-1',
        card: makeCard('c1'),
        baseLastReview: 1000,
        event: { ...baseEvent, id: 'evt-stale' },
      },
      onSuccessStale,
    );

    await outbox.enqueueGameEvidence(
      {
        courseId: 'course-1',
        card: makeCard('c2'),
        baseLastReview: 1000,
        event: { ...baseEvent, id: 'evt-fresh', cardId: 'c2' },
      },
      onSuccessFresh,
    );

    await outbox.flush();

    expect(onSuccessStale).not.toHaveBeenCalled();
    expect(onSuccessFresh).toHaveBeenCalledTimes(1);
    expect(snapshots.every((s) => s.lastError === null)).toBe(true);
    expect(outbox.getSnapshot()).toEqual({
      pendingCount: 0,
      syncing: false,
      lastError: null,
    });

    outbox.dispose();
  });
});
