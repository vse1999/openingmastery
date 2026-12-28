import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, FileUp, Globe, Loader2, X } from 'lucide-react';
import { enumerateChapterLines } from '@shared/training';
import {
  CHAPTER_CHUNK_SIZE,
  MAX_PGN_BYTES,
  type ChapterData,
  type CourseIndex,
} from '@shared/types';
import { api, runPool } from '../api/client';
import { useModalDialog } from '../hooks/useModalDialog';
import type { ParseWorkerRequest, ParseWorkerResponse } from '../workers/pgnParser.worker';
import { Button, FeedbackBanner, SegmentedControl, segmentedItemClasses } from './ui';

interface ImportModalProps {
  reimportCourseId?: string;
  reimportCourseName?: string;
  initialLichessStudyId?: string;
  onClose: () => void;
  onSuccess: () => void;
}

export function ImportModal({
  reimportCourseId,
  reimportCourseName,
  initialLichessStudyId,
  onClose,
  onSuccess,
}: ImportModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const [sourceTab, setSourceTab] = useState<'file' | 'lichess'>(
    initialLichessStudyId ? 'lichess' : 'file',
  );
  const [studyUrlInput, setStudyUrlInput] = useState(initialLichessStudyId ?? '');
  const [courseName, setCourseName] = useState(reimportCourseName ?? '');
  const [status, setStatus] = useState<'idle' | 'parsing' | 'uploading' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState({ current: 0, total: 0, label: '' });
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const busy = status === 'parsing' || status === 'uploading';

  useModalDialog({
    open: true,
    onClose: busy ? undefined : onClose,
    containerRef: dialogRef,
  });

  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  const handleFiles = async (
    fileList: File[] | FileList | null,
    overrideLichessStudyId?: string,
    overrideDefaultName?: string,
  ) => {
    const files = fileList ? Array.from(fileList) : [];
    if (files.length === 0) return;
    setError(null);
    setWarnings([]);

    for (const file of files) {
      if (file.size > MAX_PGN_BYTES) {
        setStatus('error');
        setError(
          `"${file.name}" is ${(file.size / (1024 * 1024)).toFixed(2)} MB, which exceeds the 8 MB per-file limit.`,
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
            : overrideDefaultName?.trim() || file.name.replace(/\.pgn$/i, '');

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
        if (overrideLichessStudyId) {
          parsed.courseIndex.lichessStudyId = overrideLichessStudyId;
        }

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
          if (overrideLichessStudyId) {
            await api.updateCourse(reimportCourseId, { lichessStudyId: overrideLichessStudyId });
          }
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

  const handleImportLichessStudy = async () => {
    const trimmed = studyUrlInput.trim();
    if (!trimmed || busy) return;
    setError(null);
    setWarnings([]);
    setStatus('parsing');
    setProgress({ current: 0, total: 1, label: 'Fetching Lichess Study...' });
    try {
      const res = await api.fetchLichessStudy(trimmed);
      if (!courseName.trim() && res.suggestedName) {
        setCourseName(res.suggestedName);
      }
      const pgnFile = new File([res.pgn], `${res.studyId}.pgn`, {
        type: 'application/x-chess-pgn',
      });
      await handleFiles([pgnFile], res.studyId, res.suggestedName);
    } catch (err) {
      setStatus('error');
      setError(err instanceof Error ? err.message : 'Failed to fetch Lichess study');
    }
  };

  const pct = progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;

  const modal = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={reimportCourseId ? `Re-import ${reimportCourseName}` : 'Import PGN Course'}
      onClick={() => {
        if (!busy) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/75 p-4 backdrop-blur-xs"
    >
      <div
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
        className="om-enter w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-panel border border-border-strong bg-surface p-5 text-fg shadow-3 style-arena:border-l-4 style-arena:border-l-accent"
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="om-display text-lg text-fg">
            {reimportCourseId ? `Re-import "${reimportCourseName}"` : 'Import PGN Course'}
          </h2>
          <Button
            variant="ghost"
            size="icon"
            disabled={busy}
            onClick={onClose}
            aria-label="Close import modal"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </Button>
        </div>

        {reimportCourseId && (
          <p className="mb-3 rounded-control bg-accent/10 border border-accent/30 px-3 py-2 text-xs text-accent-text">
            Re-importing updates the chapters and moves while preserving your FSRS card progress
            where positions and moves still match.
          </p>
        )}

        <SegmentedControl role="tablist" aria-label="Import source" fullWidth className="mb-3 grid grid-cols-2">
          <button
            type="button"
            role="tab"
            aria-selected={sourceTab === 'file'}
            disabled={busy}
            onClick={() => setSourceTab('file')}
            className={segmentedItemClasses(sourceTab === 'file')}
          >
            PGN File
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={sourceTab === 'lichess'}
            disabled={busy}
            onClick={() => setSourceTab('lichess')}
            className={segmentedItemClasses(sourceTab === 'lichess')}
          >
            Lichess Study
          </button>
        </SegmentedControl>

        <label className="block mb-3">
          <span className="block text-xs font-medium text-fg-muted mb-1">
            Course Name (optional — defaults to filename)
          </span>
          <input
            type="text"
            value={courseName}
            onChange={(e) => setCourseName(e.target.value)}
            placeholder="e.g. Italian Game Repertoire"
            className="w-full rounded-control border border-border-strong bg-surface-control px-3 py-2 text-sm text-fg placeholder:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:border-accent"
          />
        </label>

        {sourceTab === 'lichess' ? (
          <div className="space-y-3 rounded-inset border border-border bg-surface-subtle p-4">
            <label className="block">
              <span className="block text-xs font-medium text-fg-muted mb-1">
                Lichess Study URL or 8-character Study ID
              </span>
              <input
                type="text"
                value={studyUrlInput}
                onChange={(e) => setStudyUrlInput(e.target.value)}
                placeholder="https://lichess.org/study/ab12CD34 or ab12CD34"
                className="w-full rounded-control border border-border-strong bg-surface-control px-3 py-2 text-sm text-fg placeholder:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:border-accent"
              />
            </label>
            <Button
              variant="primary"
              size="md"
              fullWidth
              disabled={busy || !studyUrlInput.trim()}
              onClick={() => void handleImportLichessStudy()}
            >
              <Globe className="h-4 w-4" aria-hidden="true" />
              <span>{reimportCourseId ? 'Sync Study Chapters' : 'Import Lichess Study'}</span>
            </Button>
          </div>
        ) : (
        <div
          role="button"
          tabIndex={0}
          onClick={triggerFilePicker}
          onKeyDown={onDropzoneKeyDown}
          onDragOver={onDragOver}
          onDragEnter={onDragEnter}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          className={`cursor-pointer rounded-inset border-2 border-dashed p-6 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-surface ${
            isDragging
              ? 'border-accent bg-accent/10'
              : 'border-border-strong bg-surface-subtle hover:border-accent/60 hover:bg-surface-control'
          }`}
        >
          <FileUp className="mx-auto h-8 w-8 text-accent-text mb-2" aria-hidden="true" />
          <p className="text-sm font-medium">Click or drag &amp; drop .pgn file(s)</p>
          <p className="mt-1 text-xs text-fg-muted">
            UTF-8 or Windows-1252 • Max 8 MB per file • Parsed in browser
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
        )}

        {(status === 'parsing' || status === 'uploading') && (
          <div aria-live="polite" className="mt-4 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-fg-secondary tabular-nums style-console:om-mono">
              <span className="flex items-center gap-1.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-text" aria-hidden="true" />
                {progress.label}
              </span>
              <span>{pct}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full style-editorial:rounded-none style-console:rounded-none style-arena:rounded-none bg-surface-control">
              <div
                className="h-full bg-accent transition-[width] duration-150"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        )}

        {error && (
          <FeedbackBanner kind="error" compact className="mt-4">
            {error}
          </FeedbackBanner>
        )}

        {warnings.length > 0 && (
          <div className="mt-4 rounded-inset border border-[color-mix(in_srgb,var(--om-warn-text)_40%,transparent)] bg-[color-mix(in_srgb,var(--om-warn-text)_11%,transparent)] p-3 text-xs text-warn-text space-y-1 max-h-36 overflow-y-auto">
            <div className="flex items-center gap-1.5 font-semibold text-warn-text">
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              <span>Imported with {warnings.length} warning(s):</span>
            </div>
            {warnings.map((w, idx) => (
              <p key={idx}>• {w}</p>
            ))}
            <Button variant="warn" size="xs" onClick={onClose} className="mt-2">
              Done
            </Button>
          </div>
        )}
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
}
