import { decodePgnBytes, MAX_PGN_BYTES, parsePgnCourse } from '@shared/pgn';
import type { ChapterData, CourseIndex } from '@shared/types';

export interface ParseWorkerRequest {
  bytes: ArrayBuffer;
  courseId?: string;
  courseName?: string;
}

export type ParseWorkerResponse =
  | {
      type: 'progress';
      current: number;
      total: number;
    }
  | {
      type: 'done';
      encoding: string;
      courseIndex: CourseIndex;
      chapters: ChapterData[];
      warnings: string[];
      skippedGames: number;
    }
  | {
      type: 'error';
      message: string;
    };

self.onmessage = (ev: MessageEvent<ParseWorkerRequest>) => {
  try {
    const { bytes, courseId, courseName } = ev.data;
    if (bytes.byteLength > MAX_PGN_BYTES) {
      self.postMessage({
        type: 'error',
        message: `File exceeds the 5 MB limit (${(bytes.byteLength / (1024 * 1024)).toFixed(2)} MB).`,
      } satisfies ParseWorkerResponse);
      return;
    }

    const uint8 = new Uint8Array(bytes);
    const { text, encoding } = decodePgnBytes(uint8);

    const parsed = parsePgnCourse(text, {
      courseId,
      courseName,
      onProgress: (current, total) => {
        self.postMessage({ type: 'progress', current, total } satisfies ParseWorkerResponse);
      },
    });

    self.postMessage({
      type: 'done',
      encoding,
      courseIndex: parsed.courseIndex,
      chapters: parsed.chapters,
      warnings: parsed.warnings,
      skippedGames: parsed.skippedGames,
    } satisfies ParseWorkerResponse);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to parse PGN file';
    self.postMessage({ type: 'error', message } satisfies ParseWorkerResponse);
  }
};
