import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BookOpen,
  Brain,
  CheckCircle2,
  Download,
  Flame,
  GraduationCap,
  Pencil,
  Plus,
  Puzzle,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { CourseColor, CourseSummary, DashboardStats } from '@shared/types';
import { api } from '../api/client';
import { ActivityHeatmap } from '../components/ActivityHeatmap';
import { useAuth } from '../components/AuthGate';

const ImportModal = lazy(() =>
  import('../components/ImportModal').then((m) => ({ default: m.ImportModal })),
);

export function DashboardPage() {
  const { initialDashboard } = useAuth();
  const [initialStats] = useState<DashboardStats | null>(
    () => initialDashboard ?? api.getCachedDashboard(),
  );
  const [stats, setStats] = useState<DashboardStats | null>(initialStats);
  const [loading, setLoading] = useState(!initialStats);
  const [error, setError] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [reimportTarget, setReimportTarget] = useState<CourseSummary | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CourseSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [exportingId, setExportingId] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    try {
      setError(null);
      const data = await api.getDashboard();
      api.setCachedDashboard(data);
      setStats(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialDashboard && api.consumeBootstrapDashboard()) {
      api.setCachedDashboard(initialDashboard);
      return;
    }
    if (initialStats) {
      api.setCachedDashboard(initialStats);
    }
    void loadDashboard();
  }, [initialDashboard, initialStats, loadDashboard]);

  useEffect(() => {
    if (!deleteTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deleting) {
        setDeleteTarget(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deleteTarget, deleting]);

  const handleRenameSave = async (courseId: string) => {
    const trimmed = editName.trim();
    if (!trimmed || renamingId) return;
    setRenamingId(courseId);
    try {
      setError(null);
      await api.updateCourse(courseId, { name: trimmed });
      setEditingId(null);
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rename course');
    } finally {
      setRenamingId(null);
    }
  };

  const handleColorChange = async (courseId: string, color: CourseColor) => {
    try {
      setError(null);
      await api.updateCourse(courseId, { color });
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update course color');
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      setError(null);
      await api.deleteCourse(deleteTarget.id);
      api.invalidateCourseCache(deleteTarget.id);
      setDeleteTarget(null);
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete course');
    } finally {
      setDeleting(false);
    }
  };

  const handleExportCourse = async (course: CourseSummary) => {
    setExportingId(course.id);
    try {
      setError(null);
      const [idx, { exportCourseToPgn }] = await Promise.all([
        api.getCourseIndex(course.id),
        import('@shared/pgn'),
      ]);
      const [chapters, editsRes] = await Promise.all([
        api.loadAllCourseChapters(idx),
        api.getNodeEdits(course.id),
      ]);
      const titles: Record<number, string> = {};
      for (const meta of idx.chapters) {
        titles[meta.idx] = meta.title;
      }

      const pgn = exportCourseToPgn(chapters, editsRes.nodeEdits, titles);
      const blob = new Blob([pgn], { type: 'application/x-chess-pgn;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${course.name.replace(/[^a-z0-9_-]+/gi, '_')}.pgn`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export course');
    } finally {
      setExportingId(null);
    }
  };

  if (loading) {
    return (
      <div className="py-16 text-center text-sm text-slate-400">
        Loading your opening library...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Library</h1>
          <p className="text-sm text-slate-400">
            Study, learn, and review your chess opening courses.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {stats && stats.dueToday > 0 && (
            <Link
              to="/review"
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 shadow-sm hover:bg-amber-400 transition"
            >
              <Brain className="h-4 w-4" />
              <span>Review Due ({stats.dueToday})</span>
            </Link>
          )}
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 shadow-sm hover:bg-emerald-400 transition"
          >
            <Plus className="h-4 w-4" />
            <span>Import PGN</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">
          {error}
        </div>
      )}

      {/* Global Stats */}
      {stats && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
              <div className="text-xs text-slate-400">Due Today</div>
              <div className="mt-1 flex items-center gap-2 text-2xl font-bold">
                <span>{stats.dueToday}</span>
                {stats.dueToday === 0 && (
                  <span className="text-xs font-medium text-emerald-400">No reviews due 🎉</span>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
              <div className="text-xs text-slate-400">Reviews Today</div>
              <div className="mt-1 flex items-center gap-2 text-2xl font-bold">
                <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                <span>{stats.reviewsToday}</span>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
              <div className="text-xs text-slate-400">Daily Streak</div>
              <div className="mt-1 flex items-center gap-2 text-2xl font-bold">
                <Flame className="h-5 w-5 text-amber-400" />
                <span>{stats.currentStreak}d</span>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
              <div className="text-xs text-slate-400">30d Accuracy</div>
              <div className="mt-1 text-2xl font-bold">
                {stats.overallAccuracy !== null ? `${stats.overallAccuracy}%` : '—'}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <ActivityHeatmap days={stats.heatmap} />
          </div>
        </div>
      )}

      {/* Courses List */}
      {stats && stats.courses.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/30 p-10 text-center space-y-3">
          <BookOpen className="mx-auto h-10 w-10 text-emerald-400" />
          <h2 className="text-lg font-semibold">Import your first course</h2>
          <p className="mx-auto max-w-md text-sm text-slate-400">
            Upload any ChessBase, Lichess, or Chessable-style PGN file (up to 5 MB) to study lines,
            train with spaced repetition, and solve puzzles.
          </p>
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400"
          >
            <Plus className="h-4 w-4" />
            <span>Import PGN</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {stats?.courses.map((course) => {
            const pct =
              course.lineCount > 0
                ? Math.min(100, Math.round((course.learnedLines / course.lineCount) * 100))
                : 0;
            const isEditing = editingId === course.id;

            return (
              <div
                key={course.id}
                className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      {isEditing ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={editName}
                            disabled={renamingId === course.id}
                            onChange={(e) => setEditName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void handleRenameSave(course.id);
                              if (e.key === 'Escape' && renamingId !== course.id) setEditingId(null);
                            }}
                            autoFocus
                            className="w-full rounded border border-emerald-500 bg-slate-800 px-2 py-1 text-sm text-slate-100 focus:outline-none disabled:opacity-50"
                          />
                          <button
                            type="button"
                            disabled={renamingId === course.id || !editName.trim()}
                            onClick={() => void handleRenameSave(course.id)}
                            className="rounded bg-emerald-500 px-2.5 py-1 text-xs font-semibold text-slate-950 disabled:opacity-50"
                          >
                            {renamingId === course.id ? 'Saving...' : 'Save'}
                          </button>
                          <button
                            type="button"
                            disabled={renamingId === course.id}
                            onClick={() => setEditingId(null)}
                            className="rounded bg-slate-800 px-2 py-1 text-xs text-slate-300 hover:bg-slate-700 disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <Link
                            to={`/viewer/${course.id}`}
                            className="truncate text-lg font-semibold hover:text-emerald-400 transition"
                          >
                            {course.name}
                          </Link>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(course.id);
                              setEditName(course.name);
                            }}
                            title="Rename course"
                            aria-label={`Rename ${course.name}`}
                            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        <span>
                          {course.chapterCount === 1 ? '1 chapter' : `${course.chapterCount} chapters`}
                        </span>
                        <span>•</span>
                        <span>
                          {course.lineCount === 1 ? '1 line' : `${course.lineCount} lines`}
                        </span>
                        {course.accuracy !== null && (
                          <>
                            <span>•</span>
                            <span>{course.accuracy}% acc</span>
                          </>
                        )}
                      </div>
                    </div>

                    <select
                      aria-label={`Color for ${course.name}`}
                      title="Repertoire side for this course"
                      value={course.color}
                      onChange={(e) => void handleColorChange(course.id, e.target.value as CourseColor)}
                      className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-xs font-medium text-slate-200 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
                    >
                      <option value="white">Play as White</option>
                      <option value="black">Play as Black</option>
                      <option value="both">Play Both Sides</option>
                    </select>
                  </div>

                  {/* Progress bar */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-400">
                        Learned {course.learnedLines} / {course.lineCount} lines ({pct}%)
                      </span>
                      {course.dueToday > 0 && (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-amber-400">
                          {course.dueToday} due
                        </span>
                      )}
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                      <div
                        className="h-full bg-emerald-500 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                </div>

                {/* Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Link
                      to={`/viewer/${course.id}`}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                    >
                      <BookOpen className="h-3.5 w-3.5" />
                      <span>Study</span>
                    </Link>
                    <Link
                      to={`/learn?courseId=${course.id}`}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-400 hover:bg-emerald-500/25"
                    >
                      <GraduationCap className="h-3.5 w-3.5" />
                      <span>Learn</span>
                    </Link>
                    <Link
                      to={`/review?courseId=${course.id}`}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-500/15 px-2.5 py-1.5 text-xs font-medium text-amber-400 hover:bg-amber-500/25"
                    >
                      <Brain className="h-3.5 w-3.5" />
                      <span>Review</span>
                    </Link>
                    <Link
                      to={`/puzzles?courseId=${course.id}`}
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-500/15 px-2.5 py-1.5 text-xs font-medium text-indigo-400 hover:bg-indigo-500/25"
                    >
                      <Puzzle className="h-3.5 w-3.5" />
                      <span>Puzzles</span>
                    </Link>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setReimportTarget(course)}
                      title="Re-import PGN (keep progress)"
                      aria-label={`Re-import ${course.name}`}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                    >
                      <RefreshCw className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleExportCourse(course)}
                      disabled={exportingId === course.id}
                      title="Export Course PGN"
                      aria-label={`Export ${course.name}`}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200 disabled:opacity-50"
                    >
                      <Download className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(course)}
                      title="Delete Course"
                      aria-label={`Delete ${course.name}`}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-red-500/15 hover:text-red-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {importOpen && (
        <Suspense fallback={null}>
          <ImportModal
            onClose={() => setImportOpen(false)}
            onSuccess={() => void loadDashboard()}
          />
        </Suspense>
      )}

      {reimportTarget && (
        <Suspense fallback={null}>
          <ImportModal
            reimportCourseId={reimportTarget.id}
            reimportCourseName={reimportTarget.name}
            onClose={() => setReimportTarget(null)}
            onSuccess={() => void loadDashboard()}
          />
        </Suspense>
      )}

      {deleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Delete course"
          onClick={() => {
            if (!deleting) setDeleteTarget(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-5 text-slate-100 shadow-2xl space-y-4"
          >
            <h3 className="text-lg font-semibold">Delete Course?</h3>
            <p className="text-sm text-slate-400">
              Delete <strong className="text-slate-200">{deleteTarget.name}</strong> and all its
              review progress? This cannot be undone.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg bg-slate-800 px-3 py-1.5 text-sm text-slate-300 hover:bg-slate-700 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleDeleteConfirm()}
                className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-50"
              >
                {deleting ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
