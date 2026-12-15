import { useSyncExternalStore } from 'react';
import type { CardRecord, GameRepertoireEventRecord, PuzzleStats } from '@shared/types';
import { api, ApiError } from './client';

export type OutboxCardPayload = CardRecord & { rating: number; logId: string };

export type GameRepertoireEventInput = Pick<
  GameRepertoireEventRecord,
  | 'id'
  | 'gameId'
  | 'ply'
  | 'courseId'
  | 'chapterIdx'
  | 'cardId'
  | 'fenKey'
  | 'playedUci'
  | 'expectedUci'
  | 'outcome'
  | 'fsrsApplied'
  | 'gameEndTime'
>;

export interface GameEvidenceInput {
  courseId: string;
  card: CardRecord & { rating: number; logId?: string };
  baseLastReview: number | null;
  event: GameRepertoireEventInput;
}

export interface CompleteLineInput {
  courseId: string;
  chapterIdx: number;
  lineId: string;
  cards: Array<CardRecord & { rating: number; logId?: string }>;
}

export interface CompleteReviewInput {
  courseId: string;
  cards: Array<CardRecord & { rating: number; logId?: string }>;
}

export interface PuzzleResultInput {
  courseId: string;
  cardId?: string | null;
  rating: number;
  statsCourseId?: string;
  logId?: string;
}

export type OutboxMutationPayload =
  | {
      type: 'complete-line';
      payload: {
        courseId: string;
        chapterIdx: number;
        lineId: string;
        cards: OutboxCardPayload[];
      };
    }
  | {
      type: 'complete-review';
      payload: {
        courseId: string;
        cards: OutboxCardPayload[];
      };
    }
  | {
      type: 'puzzle-result';
      payload: {
        courseId: string;
        cardId?: string | null;
        rating: number;
        statsCourseId?: string;
        logId: string;
      };
    }
  | {
      type: 'game-evidence';
      payload: {
        courseId: string;
        card: OutboxCardPayload;
        baseLastReview: number | null;
        event: GameRepertoireEventInput;
      };
    };

export type OutboxEntry = OutboxMutationPayload & {
  seq: number;
  createdAt: number;
};

export interface OutboxStatus {
  pendingCount: number;
  syncing: boolean;
  lastError: string | null;
}

export interface OutboxStore {
  enqueue(item: OutboxMutationPayload & { createdAt: number }): Promise<OutboxEntry>;
  peek(): Promise<OutboxEntry | null>;
  delete(seq: number): Promise<void>;
  count(): Promise<number>;
}

export interface OutboxTransport {
  completeLine(payload: {
    courseId: string;
    chapterIdx: number;
    lineId: string;
    cards: OutboxCardPayload[];
    reviewedAt?: number;
  }): Promise<{ ok: boolean; savedCards: number }>;
  completeReview(payload: {
    courseId: string;
    cards: OutboxCardPayload[];
    reviewedAt?: number;
  }): Promise<{ ok: boolean; savedCards: number }>;
  recordPuzzleResult(payload: {
    courseId: string;
    cardId?: string | null;
    rating: number;
    statsCourseId?: string;
    logId: string;
    reviewedAt?: number;
  }): Promise<{ ok: boolean; stats?: PuzzleStats }>;
  applyGameEvidence?(payload: {
    courseId: string;
    card: OutboxCardPayload;
    baseLastReview: number | null;
    event: GameRepertoireEventInput;
  }): Promise<{ ok: boolean; applied?: boolean; stale?: boolean }>;
}

export interface CreateTrainingOutboxOptions {
  store?: OutboxStore;
  transport?: OutboxTransport;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  generateId?: () => string;
  listenOnline?: boolean;
  autoStart?: boolean;
}

export interface TrainingOutbox {
  enqueueCompleteLine(
    input: CompleteLineInput,
    onSuccess?: (res: { ok: boolean; savedCards: number }) => void,
  ): Promise<OutboxEntry>;
  enqueueCompleteReview(
    input: CompleteReviewInput,
    onSuccess?: (res: { ok: boolean; savedCards: number }) => void,
  ): Promise<OutboxEntry>;
  enqueuePuzzleResult(
    input: PuzzleResultInput,
    onSuccess?: (res: { ok: boolean; stats?: PuzzleStats }) => void,
  ): Promise<OutboxEntry>;
  enqueueGameEvidence(
    input: GameEvidenceInput,
    onSuccess?: (res: { ok: boolean; applied?: boolean; stale?: boolean }) => void,
  ): Promise<OutboxEntry>;
  flush(): Promise<void>;
  flushNow(): void;
  getSnapshot(): OutboxStatus;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

const DB_NAME = 'opening-mastery-outbox';
const DB_VERSION = 1;
const STORE_NAME = 'mutations';

export class MemoryOutboxStore implements OutboxStore {
  private nextSeq = 1;
  private entries: OutboxEntry[] = [];

  async enqueue(item: OutboxMutationPayload & { createdAt: number }): Promise<OutboxEntry> {
    const entry: OutboxEntry = { ...item, seq: this.nextSeq++ };
    this.entries.push(entry);
    return entry;
  }

  async peek(): Promise<OutboxEntry | null> {
    return this.entries[0] ?? null;
  }

  async delete(seq: number): Promise<void> {
    this.entries = this.entries.filter((e) => e.seq !== seq);
  }

  async count(): Promise<number> {
    return this.entries.length;
  }
}

class IndexedDbOutboxStore implements OutboxStore {
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private fallback = new MemoryOutboxStore();

  private openDb(): Promise<IDBDatabase | null> {
    if (this.dbPromise) return this.dbPromise;
    if (typeof indexedDB === 'undefined') {
      this.dbPromise = Promise.resolve(null);
      return this.dbPromise;
    }

    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'seq', autoIncrement: true });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.dbPromise;
  }

  async enqueue(item: OutboxMutationPayload & { createdAt: number }): Promise<OutboxEntry> {
    const db = await this.openDb();
    if (!db) return this.fallback.enqueue(item);

    try {
      return await new Promise<OutboxEntry>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.add(item);
        req.onsuccess = () => {
          const seq = Number(req.result);
          resolve({ ...item, seq });
        };
        req.onerror = () => reject(req.error ?? new Error('IndexedDB enqueue failed'));
      });
    } catch {
      this.dbPromise = Promise.resolve(null);
      return this.fallback.enqueue(item);
    }
  }

  async peek(): Promise<OutboxEntry | null> {
    const db = await this.openDb();
    if (!db) return this.fallback.peek();

    try {
      return await new Promise<OutboxEntry | null>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          resolve(cursor ? (cursor.value as OutboxEntry) : null);
        };
        req.onerror = () => reject(req.error ?? new Error('IndexedDB peek failed'));
      });
    } catch {
      return this.fallback.peek();
    }
  }

  async delete(seq: number): Promise<void> {
    const db = await this.openDb();
    if (!db) return this.fallback.delete(seq);

    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.delete(seq);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error ?? new Error('IndexedDB delete failed'));
      });
    } catch {
      await this.fallback.delete(seq);
    }
  }

  async count(): Promise<number> {
    const db = await this.openDb();
    if (!db) return this.fallback.count();

    try {
      return await new Promise<number>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB count failed'));
      });
    } catch {
      return this.fallback.count();
    }
  }
}

function getErrorStatus(err: unknown): number | null {
  if (err instanceof ApiError) return err.status;
  if (
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    typeof (err as { status: unknown }).status === 'number'
  ) {
    return (err as { status: number }).status;
  }
  return null;
}

export function isPermanentClientError(err: unknown): boolean {
  const status = getErrorStatus(err);
  if (status === null) return false;
  if (status === 401 || status === 408 || status === 429) return false;
  return status >= 400 && status < 500;
}

function defaultGenerateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const defaultTransport: OutboxTransport = {
  completeLine: (payload) => api.completeLine(payload),
  completeReview: (payload) => api.completeReview(payload),
  recordPuzzleResult: (payload) => api.recordPuzzleResult(payload, { skipStats: true }),
  async applyGameEvidence(payload) {
    const res = await fetch('/api/training/game-evidence', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      let message = `Request failed (${res.status})`;
      try {
        const errBody = (await res.json()) as { error?: string };
        if (errBody.error) message = errBody.error;
      } catch {
        // ignore non-json
      }
      throw new ApiError(message, res.status);
    }
    return (await res.json()) as { ok: boolean; applied?: boolean; stale?: boolean };
  },
};

export function createTrainingOutbox(options: CreateTrainingOutboxOptions = {}): TrainingOutbox {
  const store: OutboxStore =
    options.store ??
    (typeof indexedDB !== 'undefined' ? new IndexedDbOutboxStore() : new MemoryOutboxStore());
  const transport = options.transport ?? defaultTransport;
  const baseRetryDelayMs = options.baseRetryDelayMs ?? 2000;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? 60_000;
  const generateId = options.generateId ?? defaultGenerateId;
  const listenOnline = options.listenOnline ?? true;
  const autoStart = options.autoStart ?? true;

  let snapshot: OutboxStatus = {
    pendingCount: 0,
    syncing: false,
    lastError: null,
  };

  const listeners = new Set<() => void>();
  const callbacks = new Map<number, (res: unknown) => void>();

  let enqueueChain: Promise<void> = Promise.resolve();
  let flushPromise: Promise<void> | null = null;
  let rescanRequested = false;
  let retryAttempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const updateSnapshot = (patch: Partial<OutboxStatus>) => {
    const nextPending = patch.pendingCount ?? snapshot.pendingCount;
    const nextSyncing = patch.syncing ?? snapshot.syncing;
    const nextError = patch.lastError !== undefined ? patch.lastError : snapshot.lastError;
    if (
      nextPending === snapshot.pendingCount &&
      nextSyncing === snapshot.syncing &&
      nextError === snapshot.lastError
    ) {
      return;
    }
    snapshot = {
      pendingCount: nextPending,
      syncing: nextSyncing,
      lastError: nextError,
    };
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // ignore subscriber errors
      }
    }
  };

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleRetry = () => {
    if (disposed) return;
    clearRetryTimer();
    retryAttempt += 1;
    const delay = Math.min(maxRetryDelayMs, baseRetryDelayMs * 2 ** (retryAttempt - 1));
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void flush();
    }, delay);
  };

  const executeEntry = async (entry: OutboxEntry): Promise<unknown> => {
    switch (entry.type) {
      case 'complete-line':
        return transport.completeLine({ ...entry.payload, reviewedAt: entry.createdAt });
      case 'complete-review':
        return transport.completeReview({ ...entry.payload, reviewedAt: entry.createdAt });
      case 'puzzle-result':
        return transport.recordPuzzleResult({ ...entry.payload, reviewedAt: entry.createdAt });
      case 'game-evidence':
        if (!transport.applyGameEvidence) {
          throw new Error('applyGameEvidence transport is not configured');
        }
        return transport.applyGameEvidence(entry.payload);
    }
  };

  const runFlushLoop = async (): Promise<void> => {
    clearRetryTimer();

    while (!disposed) {
      const entry = await store.peek();
      if (!entry) {
        retryAttempt = 0;
        const remaining = await store.count();
        updateSnapshot({ pendingCount: remaining, syncing: false });
        if (rescanRequested) {
          rescanRequested = false;
          continue;
        }
        return;
      }

      const pendingBefore = await store.count();
      updateSnapshot({ pendingCount: pendingBefore, syncing: true });

      try {
        const result = await executeEntry(entry);
        await store.delete(entry.seq);
        retryAttempt = 0;

        const cb = callbacks.get(entry.seq);
        callbacks.delete(entry.seq);
        if (cb) {
          try {
            cb(result);
          } catch {
            // ignore response callback errors
          }
        }

        const remaining = await store.count();
        updateSnapshot({ pendingCount: remaining, lastError: null });
      } catch (err) {
        if (entry.type === 'game-evidence' && getErrorStatus(err) === 409) {
          // Stale card state: silently skip without setting lastError
          await store.delete(entry.seq);
          callbacks.delete(entry.seq);
          retryAttempt = 0;
          const remaining = await store.count();
          updateSnapshot({ pendingCount: remaining });
          continue;
        }
        const message = err instanceof Error ? err.message : 'Failed to sync progress';
        if (isPermanentClientError(err)) {
          // Drop poison 4xx entry so it cannot block subsequent mutations
          await store.delete(entry.seq);
          callbacks.delete(entry.seq);
          retryAttempt = 0;
          const remaining = await store.count();
          updateSnapshot({ pendingCount: remaining, lastError: message });
          continue;
        }

        // Transient failure: keep entry at head and back off
        const remaining = await store.count();
        updateSnapshot({ pendingCount: remaining, syncing: false, lastError: message });
        scheduleRetry();
        return;
      }
    }
  };

  const flush = (): Promise<void> => {
    if (disposed) return Promise.resolve();
    if (flushPromise) {
      rescanRequested = true;
      return flushPromise;
    }
    flushPromise = runFlushLoop().finally(() => {
      flushPromise = null;
      if (rescanRequested && !disposed && retryTimer === null) {
        rescanRequested = false;
        void flush();
      }
    });
    return flushPromise;
  };

  const flushNow = (): void => {
    if (disposed) return;
    clearRetryTimer();
    retryAttempt = 0;
    void flush();
  };

  const enqueueMutation = <TRes>(
    mutation: OutboxMutationPayload,
    onSuccess?: (res: TRes) => void,
  ): Promise<OutboxEntry> => {
    let resolveEntry!: (entry: OutboxEntry) => void;
    let rejectEntry!: (err: unknown) => void;
    const entryPromise = new Promise<OutboxEntry>((resolve, reject) => {
      resolveEntry = resolve;
      rejectEntry = reject;
    });

    // Serialize enqueues to guarantee strict FIFO order even when fired synchronously
    enqueueChain = enqueueChain
      .then(async () => {
        api.invalidateBootstrapDashboard();
        const entry = await store.enqueue({ ...mutation, createdAt: Date.now() });
        if (onSuccess) {
          callbacks.set(entry.seq, onSuccess as (res: unknown) => void);
        }
        const count = await store.count();
        updateSnapshot({ pendingCount: count });
        resolveEntry(entry);
        void flush();
      })
      .catch((err) => {
        rejectEntry(err);
      });

    return entryPromise;
  };

  const onOnline = () => {
    flushNow();
  };

  if (listenOnline && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', onOnline);
  }

  if (autoStart) {
    void store.count().then((count) => {
      if (disposed) return;
      if (count > 0) {
        updateSnapshot({ pendingCount: count });
        void flush();
      }
    });
  }

  return {
    enqueueCompleteLine(input, onSuccess) {
      const cardsWithLogIds: OutboxCardPayload[] = input.cards.map((card) => ({
        ...card,
        logId: card.logId ?? generateId(),
      }));
      return enqueueMutation(
        {
          type: 'complete-line',
          payload: {
            courseId: input.courseId,
            chapterIdx: input.chapterIdx,
            lineId: input.lineId,
            cards: cardsWithLogIds,
          },
        },
        onSuccess,
      );
    },

    enqueueCompleteReview(input, onSuccess) {
      const cardsWithLogIds: OutboxCardPayload[] = input.cards.map((card) => ({
        ...card,
        logId: card.logId ?? generateId(),
      }));
      return enqueueMutation(
        {
          type: 'complete-review',
          payload: {
            courseId: input.courseId,
            cards: cardsWithLogIds,
          },
        },
        onSuccess,
      );
    },

    enqueuePuzzleResult(input, onSuccess) {
      return enqueueMutation(
        {
          type: 'puzzle-result',
          payload: {
            ...input,
            logId: input.logId ?? generateId(),
          },
        },
        onSuccess,
      );
    },

    enqueueGameEvidence(input, onSuccess) {
      const cardWithLogId: OutboxCardPayload = {
        ...input.card,
        logId: input.card.logId ?? generateId(),
      };
      return enqueueMutation(
        {
          type: 'game-evidence',
          payload: {
            courseId: input.courseId,
            card: cardWithLogId,
            baseLastReview: input.baseLastReview,
            event: input.event,
          },
        },
        onSuccess,
      );
    },

    flush,
    flushNow,

    getSnapshot() {
      return snapshot;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    dispose() {
      disposed = true;
      clearRetryTimer();
      callbacks.clear();
      listeners.clear();
      if (
        listenOnline &&
        typeof window !== 'undefined' &&
        typeof window.removeEventListener === 'function'
      ) {
        window.removeEventListener('online', onOnline);
      }
    },
  };
}

export const trainingOutbox = createTrainingOutbox();

export function useOutboxStatus(): OutboxStatus & { flushNow: () => void } {
  const status = useSyncExternalStore(
    trainingOutbox.subscribe,
    trainingOutbox.getSnapshot,
    trainingOutbox.getSnapshot,
  );
  return {
    ...status,
    flushNow: trainingOutbox.flushNow,
  };
}
