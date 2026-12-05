import type { ChapterData } from '@shared/types';

const DB_NAME = 'opening-mastery-course-cache';
const DB_VERSION = 1;
const STORE_NAME = 'chunks';

export function makeChunkCacheKey(
  courseId: string,
  contentVersion: number,
  chunkIdx: number,
): string {
  return `${courseId}:v${contentVersion}:${chunkIdx}`;
}

export interface CourseCacheStore {
  getChunk(
    courseId: string,
    contentVersion: number,
    chunkIdx: number,
  ): Promise<ChapterData[] | null>;
  putChunk(
    courseId: string,
    contentVersion: number,
    chunkIdx: number,
    chapters: ChapterData[],
  ): Promise<void>;
  deleteCourse(courseId: string): Promise<void>;
  clearAll(): Promise<void>;
}

class IndexedDbCourseCache implements CourseCacheStore {
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private openedIdb: IDBFactory | null = null;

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
            db.createObjectStore(STORE_NAME);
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

  async getChunk(
    courseId: string,
    contentVersion: number,
    chunkIdx: number,
  ): Promise<ChapterData[] | null> {
    const db = await this.openDb();
    if (!db) return null;

    const key = makeChunkCacheKey(courseId, contentVersion, chunkIdx);
    try {
      return await new Promise<ChapterData[] | null>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(key);
        req.onsuccess = () => {
          const val = req.result;
          resolve(Array.isArray(val) ? (val as ChapterData[]) : null);
        };
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    }
  }

  async putChunk(
    courseId: string,
    contentVersion: number,
    chunkIdx: number,
    chapters: ChapterData[],
  ): Promise<void> {
    const db = await this.openDb();
    if (!db) return;

    const key = makeChunkCacheKey(courseId, contentVersion, chunkIdx);
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.put(chapters, key);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
      });
    } catch {
      // Ignore quota / privacy mode errors
    }
  }

  async deleteCourse(courseId: string): Promise<void> {
    const db = await this.openDb();
    if (!db) return;

    const prefix = `${courseId}:`;
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        if (typeof IDBKeyRange !== 'undefined') {
          const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
          const req = store.delete(range);
          req.onsuccess = () => resolve();
          req.onerror = () => resolve();
          return;
        }
        const cursorReq = store.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) {
            resolve();
            return;
          }
          if (typeof cursor.key === 'string' && cursor.key.startsWith(prefix)) {
            cursor.delete();
          }
          cursor.continue();
        };
        cursorReq.onerror = () => resolve();
      });
    } catch {
      // Ignore storage errors
    }
  }

  async clearAll(): Promise<void> {
    const db = await this.openDb();
    if (!db) return;

    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.clear();
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
      });
    } catch {
      // Ignore storage errors
    }
  }
}

export const courseCache: CourseCacheStore = new IndexedDbCourseCache();
