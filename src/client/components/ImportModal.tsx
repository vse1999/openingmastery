import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { AlertTriangle, FileUp, Loader2, X } from 'lucide-react';
import { enumerateChapterLines } from '@shared/training';
import {
  CHAPTER_CHUNK_SIZE,
  MAX_PGN_BYTES,
  type ChapterData,
  type CourseIndex,
} from '@shared/types';
import { api, runPool } from '../api/client';
import type { ParseWorkerRequest, ParseWorkerResponse } from '../workers/pgnParser.worker';

interface ImportModalProps {
  reimportCourseId?: string;
  reimportCourseName?: string;
  onClose: () => void;
  onSuccess: () => void;
}

export function ImportModal({
  reimportCourseId,
  reimportCourseName,
  onClose,
  onSuccess,
}: ImportModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const [courseName, setCourseName] = useState(reimportCourseName ?? '');
  const [status, setStatus] = useState<'idle' | 'parsing' | 'uploading' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState({ current: 0, total: 0, label: '' });
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const busy = status === 'parsing' || status === 'uploading';

  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const handleFiles = async (fileList: File[] | FileList | null) => {
    const files = fileList ? Array.from(fileList) : [];
    if (files.length === 0) return;
    setError(null);
    setWarnings([]);

    for (const file of files) {
      if (file.size > MAX_PGN_BYTES) {
        setStatus('error');
        setError(
          `"${file.name}" is ${(file.size / (1024 * 1024)).toFixed(2)} MB, which exceeds the 5 MB per-file limit.`,
        );
        return;
      }
    }

    let importedCount = 0;
    try {
      const allWarnings: string[] = [];
      for (let fileIdx = 0; fileIdx < files.length; fileIdx++) {
        const file = files[fileIdx]!;
        const buffer = await file.arrayBuffer();
        const bytesCopy = new Uint8Array(buffer.slice(0));
        const defaultName =
          files.length === 1 && courseName.trim()
            ? courseName.trim()
            : file.name.replace(/\.pgn$/i, '');

        setStatus('parsing');
        setProgress({ current: 0, total: 1, label: `Parsing ${file.name}...` });

        const parsed = await new Promise<{
          courseIndex: CourseIndex;
          chapters: ChapterData[];
          warnings: string[];
        }>((resolve, reject) => {
          const worker = new Worker(new URL('../workers/pgnParser.worker.ts', import.meta.url), {
            type: 'module',
          });
          workerRef.current = worker;

          const cleanupWorker = () => {
            worker.terminate();
            if (workerRef.current === worker) {
              workerRef.current = null;
            }
          };

          worker.onmessage = (ev: MessageEvent<ParseWorkerResponse>) => {
            const msg = ev.data;
            if (msg.type === 'progress') {
              setProgress({
                current: msg.current,
                total: msg.total,
                label: `Parsing ${file.name} (${msg.current}/${msg.total})...`,
              });
            } else if (msg.type === 'done') {
              cleanupWorker();
              resolve({
                courseIndex: msg.courseIndex,
                chapters: msg.chapters,
                warnings: msg.warnings,
              });
            } else if (msg.type === 'error') {
              cleanupWorker();
              reject(new Error(msg.message));
            }
          };

          worker.onerror = (err) => {
            cleanupWorker();
            reject(new Error(err.message || 'PGN worker failed'));
          };

          const req: ParseWorkerRequest = {
            bytes: buffer,
            courseId: reimportCourseId,
            courseName: defaultName,
          };
          worker.postMessage(req, [buffer]);
        });

        allWarnings.push(...parsed.warnings);

        if (parsed.chapters.length === 0) {
          throw new Error(`No valid games found in "${file.name}".`);
        }

        setStatus('uploading');
        const targetId = reimportCourseId ?? parsed.courseIndex.id;
        parsed.courseIndex.chunkSize = CHAPTER_CHUNK_SIZE;

        const chunks: ChapterData[][] = [];
        for (let i = 0; i < parsed.chapters.length; i += CHAPTER_CHUNK_SIZE) {
          chunks.push(parsed.chapters.slice(i, i + CHAPTER_CHUNK_SIZE));
        }

        const totalSteps = chunks.length + 2;
        let completedSteps = 0;
        setProgress({
          current: 0,
          total: totalSteps,
          label: `Creating ${parsed.courseIndex.name}...`,
        });

        let createdNewCourseId: string | null = null;
        if (reimportCourseId) {
          const validLineIds = parsed.chapters.flatMap((ch) =>
            enumerateChapterLines(ch).map((l) => l.lineId),
          );
          await api.reimportCourse(
            reimportCourseId,
            parsed.courseIndex,
            validLineIds,
            chunks.length,
          );
        } else {
          await api.createCourse(parsed.courseIndex, bytesCopy.byteLength);
          createdNewCourseId = targetId;
        }
        completedSteps++;
        setProgress({
          current: completedSteps,
          total: totalSteps,
          label: `Uploading ${parsed.chapters.length} chapters in ${chunks.length} batch(es)...`,
        });

        const uploadTasks = [
          () => api.uploadCourseSource(targetId, bytesCopy),
          ...chunks.map((chunk, chunkIdx) => () => api.uploadChapterChunk(targetId, chunkIdx, chunk)),
        ];

        try {
          await runPool(uploadTasks, 6, async (task) => {
            await task();
            completedSteps++;
            const chaptersDone = Math.min(
              parsed.chapters.length,
              Math.max(0, completedSteps - 2) * CHAPTER_CHUNK_SIZE,
            );
            setProgress({
              current: completedSteps,
              total: totalSteps,
              label: `Uploading chapters (${chaptersDone}/${parsed.chapters.length})...`,
            });
          });
          createdNewCourseId = null;
        } catch (uploadErr) {
          if (createdNewCourseId) {
            await api.deleteCourse(createdNewCourseId).catch(() => {});
          }
          throw uploadErr;
        }

        importedCount++;
      }

      setWarnings(allWarnings);
      setStatus('done');
      onSuccess();
      if (allWarnings.length === 0) {
        onClose();
      }
    } catch (err) {
      if (importedCount > 0) {
        onSuccess();
      }
      setStatus('error');
      setError(err instanceof Error ? err.message : 'Import failed');
    }
  };

  const onFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    void handleFiles(selected);
  };

  const triggerFilePicker = () => {
    if (!busy) {
      fileInputRef.current?.click();
    }
  };

  const onDropzoneKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      triggerFilePicker();
    }
  };

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!busy && !isDragging) setIsDragging(true);
  };

  const onDragEnter = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!busy) setIsDragging(true);
  };

  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDragging(false);
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (busy) return;
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length > 0) {
      void handleFiles(reimportCourseId ? dropped.slice(0, 1) : dropped);
    }
  };

  const pct = progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={reimportCourseId ? `Re-import ${reimportCourseName}` : 'Import PGN Course'}
      onClick={() => {
        if (!busy) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-5 text-slate-100 shadow-2xl"
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold">
            {reimportCourseId ? `Re-import "${reimportCourseName}"` : 'Import PGN Course'}
          </h2>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close import modal"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40 disabled:pointer-events-none"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {reimportCourseId && (
          <p className="mb-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 px-3 py-2 text-xs text-emerald-300">
            Re-importing updates the chapters and moves while preserving your FSRS card progress
            where positions and moves still match.
          </p>
        )}

        <label className="block mb-3">
          <span className="block text-xs font-medium text-slate-400 mb-1">
            Course Name (optional — defaults to filename)
          </span>
          <input
            type="text"
            value={courseName}
            onChange={(e) => setCourseName(e.target.value)}
            placeholder="e.g. Italian Game Repertoire"
            className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
          />
        </label>

        <div
          role="button"
          tabIndex={0}
          onClick={triggerFilePicker}
          onKeyDown={onDropzoneKeyDown}
          onDragOver={onDragOver}
          onDragEnter={onDragEnter}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          className={`cursor-pointer rounded-xl border-2 border-dashed p-6 text-center transition focus:border-emerald-500 focus:outline-none ${
            isDragging
              ? 'border-emerald-500 bg-emerald-500/10'
              : 'border-slate-700 bg-slate-800/40 hover:border-emerald-500/60 hover:bg-slate-800/70'
          }`}
        >
          <FileUp className="mx-auto h-8 w-8 text-emerald-400 mb-2" />
          <p className="text-sm font-medium">Click or drag &amp; drop .pgn file(s)</p>
          <p className="mt-1 text-xs text-slate-400">
            UTF-8 or Windows-1252 • Max 5 MB per file • Parsed in browser
          </p>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pgn,application/x-chess-pgn,text/plain"
            multiple={!reimportCourseId}
            onChange={onFileChange}
            className="hidden"
          />
        </div>

        {(status === 'parsing' || status === 'uploading') && (
          <div className="mt-4 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-300">
              <span className="flex items-center gap-1.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                {progress.label}
              </span>
              <span>{pct}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full bg-emerald-500 transition-all duration-150"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        )}

        {error && (
          <div className="mt-4 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">
            {error}
          </div>
        )}

        {warnings.length > 0 && (
          <div className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200 space-y-1 max-h-36 overflow-y-auto">
            <div className="flex items-center gap-1.5 font-semibold text-amber-300">
              <AlertTriangle className="h-4 w-4" />
              <span>Imported with {warnings.length} warning(s):</span>
            </div>
            {warnings.map((w, idx) => (
              <p key={idx}>• {w}</p>
            ))}
            <button
              type="button"
              onClick={onClose}
              className="mt-2 rounded bg-amber-500/20 px-3 py-1 text-xs font-medium text-amber-200 hover:bg-amber-500/30"
            >
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
