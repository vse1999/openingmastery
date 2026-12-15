import type { PlyEvalRecord } from '@shared/types';
import { api, type AnalysisBatchPayload, type MistakeEventPayload } from './client';
import { compressJsonToGzipBase64 } from './platformSync';

const DB_NAME = 'opening-mastery-scanner-checkpoints';
const DB_VERSION = 1;
const STORE_NAME = 'checkpoints';

export interface GameAnalysisCheckpoint {
  gameId: string;
  analysisVersion: number;
  maxAdvantageCp: number | null;
  minAdvantageCp: number | null;
  plies: PlyEvalRecord[];
  mistakes: MistakeEventPayload[];
  completedAt: number;
  flushed: boolean;
}

export interface CheckpointStore {
  getGameCheckpoint(gameId: string): Promise<GameAnalysisCheckpoint | null>;
  saveGameCheckpoint(checkpoint: GameAnalysisCheckpoint): Promise<void>;
  listPendingFlush(): Promise<GameAnalysisCheckpoint[]>;
  listCompletedGameIds(): Promise<string[]>;
  markFlushed(gameIds: string[]): Promise<void>;
  clearAll(): Promise<void>;
}

export class MemoryCheckpointStore implements CheckpointStore {
  private readonly records = new Map<string, GameAnalysisCheckpoint>();

  async getGameCheckpoint(gameId: string): Promise<GameAnalysisCheckpoint | null> {
    return this.records.get(gameId) ?? null;
  }

  async saveGameCheckpoint(checkpoint: GameAnalysisCheckpoint): Promise<void> {
    this.records.set(checkpoint.gameId, checkpoint);
  }

  async listPendingFlush(): Promise<GameAnalysisCheckpoint[]> {
    const pending: GameAnalysisCheckpoint[] = [];
    for (const rec of this.records.values()) {
      if (!rec.flushed) pending.push(rec);
    }
    return pending.sort((a, b) => a.completedAt - b.completedAt);
  }

  async listCompletedGameIds(): Promise<string[]> {
    return Array.from(this.records.keys());
  }

  async markFlushed(gameIds: string[]): Promise<void> {
    for (const id of gameIds) {
      const existing = this.records.get(id);
      if (existing) {
        this.records.set(id, { ...existing, flushed: true });
      }
    }
  }

  async clearAll(): Promise<void> {
    this.records.clear();
  }
}

export class IndexedDbCheckpointStore implements CheckpointStore {
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private openedIdb: IDBFactory | null = null;
  private readonly fallback = new MemoryCheckpointStore();

  private openDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') {
      return Promise.resolve(null);
    }
    if (this.dbPromise && this.openedIdb === indexedDB) {
      return this.dbPromise;
    }

    const idb = indexedDB;
    this.openedIdb = idb;
    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = idb.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'gameId' });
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

  private async readAll(db: IDBDatabase): Promise<GameAnalysisCheckpoint[]> {
    try {
      return await new Promise<GameAnalysisCheckpoint[]>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => {
          resolve(Array.isArray(req.result) ? (req.result as GameAnalysisCheckpoint[]) : []);
        };
        req.onerror = () => resolve([]);
      });
    } catch {
      return [];
    }
  }

  async getGameCheckpoint(gameId: string): Promise<GameAnalysisCheckpoint | null> {
    const db = await this.openDb();
    if (!db) return this.fallback.getGameCheckpoint(gameId);

    try {
      return await new Promise<GameAnalysisCheckpoint | null>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(gameId);
        req.onsuccess = () => resolve((req.result as GameAnalysisCheckpoint | undefined) ?? null);
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    }
  }

  async saveGameCheckpoint(checkpoint: GameAnalysisCheckpoint): Promise<void> {
    const db = await this.openDb();
    if (!db) {
      await this.fallback.saveGameCheckpoint(checkpoint);
      return;
    }

    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.put(checkpoint);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
      });
    } catch {
      await this.fallback.saveGameCheckpoint(checkpoint);
    }
  }

  async listPendingFlush(): Promise<GameAnalysisCheckpoint[]> {
    const db = await this.openDb();
    if (!db) return this.fallback.listPendingFlush();

    const all = await this.readAll(db);
    return all.filter((rec) => !rec.flushed).sort((a, b) => a.completedAt - b.completedAt);
  }

  async listCompletedGameIds(): Promise<string[]> {
    const db = await this.openDb();
    if (!db) return this.fallback.listCompletedGameIds();

    try {
      return await new Promise<string[]>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAllKeys();
        req.onsuccess = () => {
          resolve(Array.isArray(req.result) ? req.result.map((k) => String(k)) : []);
        };
        req.onerror = () => resolve([]);
      });
    } catch {
      return [];
    }
  }

  async markFlushed(gameIds: string[]): Promise<void> {
    const db = await this.openDb();
    if (!db) {
      await this.fallback.markFlushed(gameIds);
      return;
    }

    if (gameIds.length === 0) return;

    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        for (const id of gameIds) {
          const req = store.get(id);
          req.onsuccess = () => {
            const rec = req.result as GameAnalysisCheckpoint | undefined;
            if (rec && !rec.flushed) {
              store.put({ ...rec, flushed: true });
            }
          };
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // ignore storage errors
    }
  }

  async clearAll(): Promise<void> {
    const db = await this.openDb();
    if (!db) {
      await this.fallback.clearAll();
      return;
    }

    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.clear();
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
      });
    } catch {
      // ignore storage errors
    }
  }
}

export interface FlushBatchResult {
  batchId: string;
  gameIds: string[];
}

export interface CreateScannerCheckpointerOptions {
  store?: CheckpointStore;
  flushBatchSize?: number;
  uploadBatch?: (payload: AnalysisBatchPayload) => Promise<unknown>;
  onFlush?: (result: FlushBatchResult) => void;
}

export interface ScannerCheckpointer {
  readonly store: CheckpointStore;
  readonly flushBatchSize: number;
  isGameCompleted(gameId: string): Promise<boolean>;
  getCompletedGameIds(): Promise<Set<string>>;
  recordGame(
    result: Omit<GameAnalysisCheckpoint, 'completedAt' | 'flushed'>,
  ): Promise<{ flushedBatch: FlushBatchResult | null }>;
  flush(): Promise<FlushBatchResult | null>;
}

const MAX_UPLOAD_GAMES_PER_BATCH = 25;

export function createScannerCheckpointer(
  options: CreateScannerCheckpointerOptions = {},
): ScannerCheckpointer {
  const store: CheckpointStore =
    options.store ??
    (typeof indexedDB !== 'undefined'
      ? new IndexedDbCheckpointStore()
      : new MemoryCheckpointStore());
  const flushBatchSize = Math.max(1, options.flushBatchSize ?? 10);
  const uploadBatch = options.uploadBatch ?? ((payload) => api.uploadAnalysisBatch(payload));

  let batchSeq = 0;
  let flushPromise: Promise<FlushBatchResult | null> | null = null;

  async function runFlush(): Promise<FlushBatchResult | null> {
    const pending = await store.listPendingFlush();
    if (pending.length === 0) return null;

    let lastResult: FlushBatchResult | null = null;
    for (let i = 0; i < pending.length; i += MAX_UPLOAD_GAMES_PER_BATCH) {
      const slice = pending.slice(i, i + MAX_UPLOAD_GAMES_PER_BATCH);
      batchSeq++;
      const batchId = `batch-${Date.now()}-${batchSeq}-${slice.length}`;
      const bundleData = {
        batchId,
        games: slice.map((g) => ({
          gameId: g.gameId,
          analysisVersion: g.analysisVersion,
          plies: g.plies,
        })),
      };
      const bundleGzipBase64 = await compressJsonToGzipBase64(bundleData);

      const payload: AnalysisBatchPayload = {
        batchId,
        bundleGzipBase64,
        games: slice.map((g) => ({
          gameId: g.gameId,
          analysisVersion: g.analysisVersion,
          maxAdvantageCp: g.maxAdvantageCp,
          minAdvantageCp: g.minAdvantageCp,
          mistakes: g.mistakes,
        })),
      };

      await uploadBatch(payload);
      const gameIds = slice.map((g) => g.gameId);
      await store.markFlushed(gameIds);

      lastResult = { batchId, gameIds };
      options.onFlush?.(lastResult);
    }

    return lastResult;
  }

  function flush(): Promise<FlushBatchResult | null> {
    if (flushPromise) return flushPromise;
    flushPromise = runFlush().finally(() => {
      flushPromise = null;
    });
    return flushPromise;
  }

  return {
    store,
    flushBatchSize,

    async isGameCompleted(gameId: string): Promise<boolean> {
      const existing = await store.getGameCheckpoint(gameId);
      return existing !== null;
    },

    async getCompletedGameIds(): Promise<Set<string>> {
      const ids = await store.listCompletedGameIds();
      return new Set(ids);
    },

    async recordGame(
      result: Omit<GameAnalysisCheckpoint, 'completedAt' | 'flushed'>,
    ): Promise<{ flushedBatch: FlushBatchResult | null }> {
      await store.saveGameCheckpoint({
        ...result,
        completedAt: Date.now(),
        flushed: false,
      });

      const pending = await store.listPendingFlush();
      if (pending.length >= flushBatchSize) {
        const flushedBatch = await flush();
        return { flushedBatch };
      }
      return { flushedBatch: null };
    },

    flush,
  };
}
