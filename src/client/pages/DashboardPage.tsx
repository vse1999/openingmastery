import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  BookOpen,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Flame,
  FolderOpen,
  GitBranch,
  GraduationCap,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Puzzle,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { groupChaptersIntoSections } from '@shared/sections';
import { CHAPTER_CHUNK_SIZE, type CourseColor, type CourseIndex, type CourseSummary, type DashboardStats } from '@shared/types';
import { api } from '../api/client';
import { trainingOutbox, useOutboxStatus } from '../api/outbox';
import { ActivityHeatmap } from '../components/ActivityHeatmap';
import { useAuth } from '../components/AuthGate';
import { BottomSheet, Button, buttonClasses, Card, FeedbackBanner, Select } from '../components/ui';
import { useModalDialog } from '../hooks/useModalDialog';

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
  const [expandedCourses, setExpandedCourses] = useState<Record<string, boolean>>({});
  const [courseIndices, setCourseIndices] = useState<Record<string, CourseIndex>>({});
  const [loadingIndexId, setLoadingIndexId] = useState<string | null>(null);
  const [loadingStarter, setLoadingStarter] = useState(false);
  const [manageTarget, setManageTarget] = useState<CourseSummary | null>(null);

  const deleteDialogRef = useRef<HTMLDivElement | null>(null);
  const consumedBootstrapRef = useRef(false);

  const outboxStatus = useOutboxStatus();
  const prevPendingRef = useRef(outboxStatus.pendingCount);

  useModalDialog({
    open: Boolean(deleteTarget),
    onClose: deleting ? undefined : () => setDeleteTarget(null),
    containerRef: deleteDialogRef,
  });

  const loadDashboard = useCallback(async () => {
    try {
      setError(null);
      if (trainingOutbox.getSnapshot().pendingCount > 0) {
        await Promise.race([
          trainingOutbox.flush(),
          new Promise<void>((resolve) => setTimeout(resolve, 1500)),
        ]);
      }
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
    if (consumedBootstrapRef.current) return;
    if (
      initialDashboard &&
      trainingOutbox.getSnapshot().pendingCount === 0 &&
      api.consumeBootstrapDashboard()
    ) {
      consumedBootstrapRef.current = true;
      api.setCachedDashboard(initialDashboard);
      return;
    }
    if (initialStats) {
      api.setCachedDashboard(initialStats);
    }
    void loadDashboard();
  }, [initialDashboard, initialStats, loadDashboard]);

  useEffect(() => {
    const prev = prevPendingRef.current;
    prevPendingRef.current = outboxStatus.pendingCount;
    if (prev > 0 && outboxStatus.pendingCount === 0) {
      void loadDashboard();
    }
  }, [outboxStatus.pendingCount, loadDashboard]);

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

  const handleToggleChapters = async (courseId: string) => {
    const nextOpen = !expandedCourses[courseId];
    setExpandedCourses((prev) => ({ ...prev, [courseId]: nextOpen }));
    if (nextOpen && !courseIndices[courseId]) {
      setLoadingIndexId(courseId);
      try {
        const idx = await api.getCourseIndex(courseId);
        setCourseIndices((prev) => ({ ...prev, [courseId]: idx }));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load course chapters');
      } finally {
        setLoadingIndexId((cur) => (cur === courseId ? null : cur));
      }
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

  const handleLoadStarterCourse = async () => {
    if (loadingStarter) return;
    setLoadingStarter(true);
    setError(null);
    try {
      const [{ parsePgnCourse }, { STARTER_COURSE_NAME, STARTER_COURSE_PGN }] = await Promise.all([
        import('@shared/pgn'),
        import('../data/starterCourse'),
      ]);
      const parsed = parsePgnCourse(STARTER_COURSE_PGN, { courseName: STARTER_COURSE_NAME });
      parsed.courseIndex.chunkSize = CHAPTER_CHUNK_SIZE;
      const rawBytes = new TextEncoder().encode(STARTER_COURSE_PGN);
      await api.createCourse(parsed.courseIndex, rawBytes.byteLength);
      await api.uploadCourseSource(parsed.courseIndex.id, rawBytes);
      for (let i = 0; i < parsed.chapters.length; i += CHAPTER_CHUNK_SIZE) {
        const chunkIdx = Math.floor(i / CHAPTER_CHUNK_SIZE);
        await api.uploadChapterChunk(
          parsed.courseIndex.id,
          chunkIdx,
          parsed.chapters.slice(i, i + CHAPTER_CHUNK_SIZE),
        );
      }
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load starter course');
    } finally {
      setLoadingStarter(false);
    }
  };

  if (loading) {
    return (
      <div className="py-16 text-center text-sm text-fg-muted">
        Loading your opening library...
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Library</h1>
          <p className="text-sm text-fg-muted">
            Study, learn, and review your chess opening courses.
          </p>
        </div>

        {stats && stats.courses.length > 0 && (
          <div className="flex flex-wrap items-center justify-start sm:justify-end gap-2">
            {stats.dueToday > 0 ? (
              <Link
                to="/review"
                className={buttonClasses({ variant: 'warn', size: 'md' })}
              >
                <Brain className="h-4 w-4" aria-hidden="true" />
                <span>Review Due ({stats.dueToday})</span>
              </Link>
            ) : (
              stats.courses.some((c) => c.learnedLines < c.lineCount) && (
                <Link
                  to={`/learn?courseId=${stats.courses.find((c) => c.learnedLines < c.lineCount)!.id}`}
                  className={buttonClasses({ variant: 'outline', size: 'md' })}
                >
                  <GraduationCap className="h-4 w-4" aria-hidden="true" />
                  <span>Continue Learning</span>
                </Link>
              )
            )}
            <Button
              variant="primary"
              size="md"
              onClick={() => setImportOpen(true)}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Import PGN</span>
            </Button>
            {!stats.courses.some((c) => c.name.toLowerCase().includes('starter')) && (
              <Button
                variant="ghost"
                size="md"
                disabled={loadingStarter}
                onClick={() => void handleLoadStarterCourse()}
              >
                {loadingStarter ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <BookOpen className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{loadingStarter ? 'Loading...' : 'Load Sample'}</span>
              </Button>
            )}
          </div>
        )}
      </div>

      {error && <FeedbackBanner kind="error">{error}</FeedbackBanner>}

      {/* Global Stats */}
      {stats && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {stats.dueToday > 0 ? (
              <Link
                to="/review"
                className="group rounded-xl border border-amber-500/35 bg-surface p-3.5 text-fg transition-colors hover:border-amber-500/70 hover:bg-amber-500/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <div className="flex items-center justify-between text-xs text-warn-text font-medium">
                  <span>Due Today</span>
                  <ArrowRight
                    className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5"
                    aria-hidden="true"
                  />
                </div>
                <div className="mt-1 text-2xl font-bold">{stats.dueToday}</div>
              </Link>
            ) : (
              <Card padding="sm" className="rounded-xl p-3.5">
                <div className="text-xs text-fg-muted">Due Today</div>
                <div className="mt-1 flex items-center gap-2 text-2xl font-bold">
                  <span>0</span>
                  <span className="text-xs font-medium text-accent-text">Caught up 🎉</span>
                </div>
              </Card>
            )}

            <Card padding="sm" className="rounded-xl p-3.5">
              <div className="text-xs text-fg-muted">Reviews Today</div>
              <div className="mt-1 flex items-center gap-2 text-2xl font-bold">
                <CheckCircle2 className="h-5 w-5 text-accent-text" aria-hidden="true" />
                <span>{stats.reviewsToday}</span>
              </div>
            </Card>

            <Card padding="sm" className="rounded-xl p-3.5">
              <div className="text-xs text-fg-muted">Daily Streak</div>
              <div className="mt-1 flex items-center gap-2 text-2xl font-bold">
                <Flame className="h-5 w-5 text-warn-text" aria-hidden="true" />
                <span>{stats.currentStreak}d</span>
              </div>
            </Card>

            <Card padding="sm" className="rounded-xl p-3.5">
              <div className="text-xs text-fg-muted">30d Accuracy</div>
              <div className="mt-1 text-2xl font-bold">
                {stats.overallAccuracy !== null ? `${stats.overallAccuracy}%` : '—'}
              </div>
            </Card>
          </div>

          <Card padding="md" className="rounded-xl">
            <ActivityHeatmap days={stats.heatmap} />
          </Card>
        </div>
      )}

      {/* Courses List */}
      {stats && stats.courses.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border-strong bg-surface-subtle p-10 text-center space-y-3">
          <BookOpen className="mx-auto h-10 w-10 text-accent-text" aria-hidden="true" />
          <h2 className="text-lg font-semibold">Import your first course</h2>
          <p className="mx-auto max-w-md text-sm text-fg-muted">
            Upload any ChessBase, Lichess, or Chessable-style PGN file (up to 8 MB) to study lines,
            train with spaced repetition, and solve puzzles.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <Button
              variant="primary"
              size="md"
              onClick={() => setImportOpen(true)}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Import PGN</span>
            </Button>
            <Button
              variant="outline"
              size="md"
              disabled={loadingStarter}
              onClick={() => void handleLoadStarterCourse()}
            >
              {loadingStarter ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <BookOpen className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{loadingStarter ? 'Loading Sample...' : 'Load Sample Repertoire'}</span>
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {stats?.courses.map((course) => {
            const pct =
              course.lineCount > 0
                ? Math.min(100, Math.round((course.learnedLines / course.lineCount) * 100))
                : 0;
            const isEditing = editingId === course.id;

            return (
              <Card
                key={course.id}
                padding="md"
                className="flex flex-col justify-between gap-4"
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
                            aria-label="Course name"
                            className="w-full rounded-lg border border-accent bg-surface-control px-2 py-1 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 disabled:opacity-50"
                          />
                          <Button
                            variant="primary"
                            size="xs"
                            disabled={renamingId === course.id || !editName.trim()}
                            onClick={() => void handleRenameSave(course.id)}
                          >
                            {renamingId === course.id ? 'Saving...' : 'Save'}
                          </Button>
                          <Button
                            variant="secondary"
                            size="xs"
                            disabled={renamingId === course.id}
                            onClick={() => setEditingId(null)}
                          >
                            Cancel
                          </Button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <Link
                            to={`/viewer/${course.id}`}
                            className="truncate rounded text-lg font-semibold text-fg hover:text-accent-text transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                          >
                            {course.name}
                          </Link>
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => {
                              setEditingId(course.id);
                              setEditName(course.name);
                            }}
                            title="Rename course"
                            aria-label={`Rename ${course.name}`}
                            className="min-h-0 p-1 text-fg-muted"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </Button>
                        </div>
                      )}
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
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

                    {!isEditing && (
                      <Select
                        aria-label={`Color for ${course.name}`}
                        title="Repertoire side for this course"
                        value={course.color}
                        onChange={(e) => void handleColorChange(course.id, e.target.value as CourseColor)}
                        className="min-h-[32px] rounded-lg py-1 pl-2.5 pr-8 text-xs font-medium"
                      >
                        <option value="white">White</option>
                        <option value="black">Black</option>
                        <option value="both">Both Sides</option>
                      </Select>
                    )}
                  </div>

                  {/* Progress bar */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-fg-muted">
                        Learned {course.learnedLines} / {course.lineCount} lines ({pct}%)
                      </span>
                      {course.dueToday > 0 && (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-warn-text">
                          {course.dueToday} due
                        </span>
                      )}
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-surface-control">
                      <div
                        className="h-full bg-accent transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                </div>

                {/* Actions */}
                <div className="space-y-2.5 pt-2 border-t border-border">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {course.dueToday > 0 ? (
                        <Link
                          to={`/review?courseId=${course.id}`}
                          className={buttonClasses({ variant: 'warn', size: 'xs' })}
                        >
                          <Brain className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Review ({course.dueToday})</span>
                        </Link>
                      ) : null}
                      <Link
                        to={`/learn?courseId=${course.id}`}
                        className={buttonClasses({
                          variant:
                            course.dueToday === 0 && course.learnedLines < course.lineCount
                              ? 'primary'
                              : 'ghost',
                          size: 'xs',
                          className:
                            course.dueToday === 0 && course.learnedLines < course.lineCount
                              ? ''
                              : 'bg-accent/15 text-accent-text hover:bg-accent/25',
                        })}
                      >
                        <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Learn</span>
                      </Link>
                      <Link
                        to={`/viewer/${course.id}`}
                        className={buttonClasses({
                          variant:
                            course.dueToday === 0 && course.learnedLines >= course.lineCount
                              ? 'primary'
                              : 'secondary',
                          size: 'xs',
                        })}
                      >
                        <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Study</span>
                      </Link>
                      {course.lineCount > 0 && (
                        <Link
                          to={`/viewer/${course.id}?mode=merged`}
                          title="View all chapters merged in one tree"
                          className={buttonClasses({
                            variant: 'secondary',
                            size: 'xs',
                          })}
                        >
                          <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Tree</span>
                        </Link>
                      )}
                      {course.dueToday === 0 && (
                        <Link
                          to={`/review?courseId=${course.id}`}
                          className={buttonClasses({ variant: 'secondary', size: 'xs' })}
                        >
                          <Brain className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Review</span>
                        </Link>
                      )}
                      <Link
                        to={`/puzzles?courseId=${course.id}`}
                        className={buttonClasses({
                          variant: 'ghost',
                          size: 'xs',
                          className: 'bg-sky-500/15 text-info-text hover:bg-sky-500/25',
                        })}
                      >
                        <Puzzle className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Puzzles</span>
                      </Link>
                    </div>

                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => void handleToggleChapters(course.id)}
                        aria-expanded={Boolean(expandedCourses[course.id])}
                        title="Browse sections and chapters"
                        className="min-h-0 px-2 py-1 text-xs text-fg-muted"
                      >
                        <span>Chapters</span>
                        {expandedCourses[course.id] ? (
                          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => setManageTarget(course)}
                        aria-label={`Manage ${course.name}`}
                        aria-haspopup="dialog"
                        className="sm:hidden text-fg-muted"
                      >
                        <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                      </Button>
                      <div className="hidden sm:flex items-center gap-1.5">
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => setReimportTarget(course)}
                          title="Re-import PGN (keep progress)"
                          aria-label={`Re-import ${course.name}`}
                          className="min-h-[32px] px-2 text-fg-muted"
                        >
                          <RefreshCw className="h-4 w-4" aria-hidden="true" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => void handleExportCourse(course)}
                          disabled={exportingId === course.id}
                          title="Export Course PGN"
                          aria-label={`Export ${course.name}`}
                          className="min-h-[32px] px-2 text-fg-muted"
                        >
                          <Download className="h-4 w-4" aria-hidden="true" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => setDeleteTarget(course)}
                          title="Delete Course"
                          aria-label={`Delete ${course.name}`}
                          className="min-h-[32px] px-2 text-fg-muted hover:bg-red-500/15 hover:text-danger-text"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </Button>
                      </div>
                    </div>
                  </div>

                  {expandedCourses[course.id] && (
                    <div className="rounded-xl border border-border bg-surface-subtle p-2.5 space-y-1.5 max-h-64 overflow-y-auto">
                      {loadingIndexId === course.id && !courseIndices[course.id] ? (
                        <div className="flex items-center justify-center gap-2 py-4 text-xs text-fg-muted">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          <span>Loading chapters…</span>
                        </div>
                      ) : courseIndices[course.id] ? (
                        groupChaptersIntoSections(courseIndices[course.id]!.chapters).map(
                          (group) => (
                            <div key={group.id} className="space-y-1">
                              {group.isCollapsible && (
                                <div className="flex items-center justify-between gap-2 px-1.5 pt-1 text-[11px] font-semibold text-accent-text">
                                  <span className="flex items-center gap-1 min-w-0">
                                    <FolderOpen className="h-3 w-3 shrink-0" aria-hidden="true" />
                                    <span className="truncate">{group.title}</span>
                                  </span>
                                  <span className="shrink-0 font-normal text-fg-muted">
                                    {group.totalLines} vars
                                    {typeof group.avgDepth === 'number' && group.avgDepth > 0
                                      ? ` · ${group.avgDepth.toFixed(1)} depth`
                                      : ''}
                                  </span>
                                </div>
                              )}
                              {group.chapters.map((ch) => (
                                <div
                                  key={ch.id}
                                  className={`flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs ${
                                    group.isCollapsible ? 'ml-2' : ''
                                  }`}
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="font-medium text-fg truncate">{ch.title}</div>
                                    <div className="text-[11px] text-fg-muted">
                                      {ch.lineCount === 1
                                        ? '1 variation'
                                        : `${ch.lineCount} variations`}
                                      {typeof ch.avgDepth === 'number' && ch.avgDepth > 0
                                        ? `, ${ch.avgDepth.toFixed(1)} avg. depth`
                                        : ''}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0">
                                    <Link
                                      to={`/viewer/${course.id}?chapterIdx=${ch.idx}`}
                                      className={buttonClasses({ variant: 'secondary', size: 'xs' })}
                                    >
                                      Study
                                    </Link>
                                    <Link
                                      to={`/learn?courseId=${course.id}&chapterIdx=${ch.idx}`}
                                      className={buttonClasses({
                                        variant: 'ghost',
                                        size: 'xs',
                                        className:
                                          'bg-accent/15 text-accent-text hover:bg-accent/25',
                                      })}
                                    >
                                      Learn
                                    </Link>
                                  </div>
                                </div>
                              ))}
                            </div>
                          ),
                        )
                      ) : null}
                    </div>
                  )}
                </div>
              </Card>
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

      <BottomSheet
        open={Boolean(manageTarget)}
        onClose={() => setManageTarget(null)}
        title={manageTarget ? `Manage "${manageTarget.name}"` : 'Manage Course'}
      >
        {manageTarget && (
          <div className="space-y-2">
            <Button
              variant="secondary"
              size="md"
              fullWidth
              className="justify-start"
              onClick={() => {
                const target = manageTarget;
                setManageTarget(null);
                setEditingId(target.id);
                setEditName(target.name);
              }}
            >
              <Pencil className="h-4 w-4" aria-hidden="true" />
              <span>Rename Course</span>
            </Button>
            <Button
              variant="secondary"
              size="md"
              fullWidth
              className="justify-start"
              onClick={() => {
                const target = manageTarget;
                setManageTarget(null);
                setReimportTarget(target);
              }}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Re-import PGN (Keep Progress)</span>
            </Button>
            <Button
              variant="secondary"
              size="md"
              fullWidth
              disabled={exportingId === manageTarget.id}
              className="justify-start"
              onClick={() => {
                const target = manageTarget;
                setManageTarget(null);
                void handleExportCourse(target);
              }}
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>Export Course PGN</span>
            </Button>
            <Button
              variant="danger"
              size="md"
              fullWidth
              className="justify-start"
              onClick={() => {
                const target = manageTarget;
                setManageTarget(null);
                setDeleteTarget(target);
              }}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              <span>Delete Course</span>
            </Button>
          </div>
        )}
      </BottomSheet>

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
            ref={deleteDialogRef}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm"
          >
            <Card
              padding="lg"
              className="w-full border-border-strong shadow-2xl space-y-4"
            >
              <h3 className="text-lg font-semibold">Delete Course?</h3>
              <p className="text-sm text-fg-muted">
                Delete <strong className="text-fg">{deleteTarget.name}</strong> and all its
                review progress? This cannot be undone.
              </p>
              <div className="flex justify-end gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={deleting}
                  onClick={() => setDeleteTarget(null)}
                >
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={deleting}
                  onClick={() => void handleDeleteConfirm()}
                >
                  {deleting ? 'Deleting...' : 'Delete'}
                </Button>
              </div>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
