import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import {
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
  Search,
  Swords,
  Tag,
  Trash2,
} from 'lucide-react';
import { fixMojibake } from '@shared/text';
import { groupChaptersIntoSections } from '@shared/sections';
import {
  CHAPTER_CHUNK_SIZE,
  type CourseColor,
  type CourseIndex,
  type CourseSummary,
  type DashboardStats,
} from '@shared/types';
import { api } from '../api/client';
import { trainingOutbox, useOutboxStatus } from '../api/outbox';
import { ActivityHeatmap } from '../components/ActivityHeatmap';
import { ForecastChart } from '../components/ForecastChart';
import { useAuth } from '../components/AuthGate';
import {
  Badge,
  BentoGrid,
  BentoItem,
  BottomSheet,
  Button,
  buttonClasses,
  EmptyState,
  FeedbackBanner,
  PageHeader,
  Panel,
  Section,
  Select,
  Skeleton,
  Stat,
  StatBand,
} from '../components/ui';
import { useModalDialog } from '../hooks/useModalDialog';
import { loadLastTrainingSession } from '../hooks/useTrainingSession';

type LibraryDialogState =
  | { kind: 'closed' }
  | { kind: 'import' }
  | { kind: 'reimport'; course: CourseSummary; lichessStudyId?: string }
  | { kind: 'manage'; course: CourseSummary; tagsDraft: string; savingTags: boolean }
  | { kind: 'rename'; courseId: string; editName: string; saving: boolean }
  | { kind: 'delete'; course: CourseSummary; deleting: boolean };

const COURSES_PAGE_SIZE = 30;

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
  const [dialog, setDialog] = useState<LibraryDialogState>({ kind: 'closed' });
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [expandedCourses, setExpandedCourses] = useState<Record<string, boolean>>({});
  const [courseIndices, setCourseIndices] = useState<Record<string, CourseIndex>>({});
  const [loadingIndexId, setLoadingIndexId] = useState<string | null>(null);
  const [chapterSearchByCourse, setChapterSearchByCourse] = useState<Record<string, string>>({});
  const [chapterLimitByCourse, setChapterLimitByCourse] = useState<Record<string, number>>({});
  const [loadingStarter, setLoadingStarter] = useState(false);
  const [librarySearch, setLibrarySearch] = useState('');
  const [librarySort, setLibrarySort] = useState<'recent' | 'due' | 'alpha' | 'progress'>('recent');
  const [selectedTag, setSelectedTag] = useState<string>('all');
  const [visibleCourseLimit, setVisibleCourseLimit] = useState(COURSES_PAGE_SIZE);
  const [lastSession] = useState(() => loadLastTrainingSession());

  const deleteDialogRef = useRef<HTMLDivElement | null>(null);
  const consumedBootstrapRef = useRef(false);

  const outboxStatus = useOutboxStatus();
  const prevPendingRef = useRef(outboxStatus.pendingCount);

  useModalDialog({
    open: dialog.kind === 'delete',
    onClose: dialog.kind === 'delete' && dialog.deleting ? undefined : () => setDialog({ kind: 'closed' }),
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
    if (dialog.kind !== 'rename' || dialog.courseId !== courseId) return;
    const trimmed = dialog.editName.trim();
    if (!trimmed || dialog.saving) return;
    setDialog({ ...dialog, saving: true });
    try {
      setError(null);
      await api.updateCourse(courseId, { name: trimmed });
      setDialog({ kind: 'closed' });
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rename course');
      setDialog((prev) =>
        prev.kind === 'rename' && prev.courseId === courseId ? { ...prev, saving: false } : prev,
      );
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
    if (dialog.kind !== 'delete' || dialog.deleting) return;
    const target = dialog.course;
    setDialog({ kind: 'delete', course: target, deleting: true });
    try {
      setError(null);
      await api.deleteCourse(target.id);
      api.invalidateCourseCache(target.id);
      setDialog({ kind: 'closed' });
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete course');
      setDialog((prev) =>
        prev.kind === 'delete' && prev.course.id === target.id
          ? { ...prev, deleting: false }
          : prev,
      );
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
      <div
        role="status"
        aria-live="polite"
        className="space-y-6 style-console:space-y-3"
      >
        <div className="space-y-2">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-4 w-72 max-w-full" />
        </div>
        <Skeleton className="h-24 w-full rounded-panel" />
        <Skeleton className="h-20 w-full rounded-panel" />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <Skeleton className="h-44 lg:col-span-7 rounded-panel" />
          <Skeleton className="h-44 lg:col-span-5 rounded-panel" />
        </div>
        <span className="sr-only">Loading your opening library...</span>
      </div>
    );
  }

  const resumeCourse =
    lastSession && stats?.courses.find((c) => c.id === lastSession.courseId);
  const resumeHref =
    lastSession && resumeCourse
      ? `/${lastSession.mode}?courseId=${lastSession.courseId}&chapterIdx=${lastSession.chapterIdx}`
      : null;

  const headerActions =
    stats && stats.courses.length > 0 ? (
      <>
        {resumeHref && lastSession && (
          <Link to={resumeHref} className={buttonClasses({ variant: 'outline', size: 'md' })}>
            {lastSession.mode === 'review' ? (
              <Brain className="h-4 w-4" aria-hidden="true" />
            ) : lastSession.mode === 'drill' ? (
              <Swords className="h-4 w-4" aria-hidden="true" />
            ) : (
              <GraduationCap className="h-4 w-4" aria-hidden="true" />
            )}
            <span>
              Resume {lastSession.mode[0]!.toUpperCase() + lastSession.mode.slice(1)} (
              {Math.min(lastSession.queueIdx + 1, Math.max(1, lastSession.queueLength))}/
              {Math.max(1, lastSession.queueLength)})
            </span>
          </Link>
        )}
        {stats.dueToday > 0 ? (
          <Link to="/review?courseId=all" className={buttonClasses({ variant: 'warn', size: 'md' })}>
            <Brain className="h-4 w-4" aria-hidden="true" />
            <span>Review Due ({stats.dueToday})</span>
          </Link>
        ) : (
          !resumeHref &&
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
        <Button variant="primary" size="md" onClick={() => setDialog({ kind: 'import' })}>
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
      </>
    ) : undefined;

  return (
    <div className="om-enter space-y-8 style-editorial:space-y-12 style-console:space-y-4 style-arena:space-y-6">
      {/* Page Header */}
      <PageHeader
        title="Library"
        description="Study, learn, and review your chess opening courses."
        actions={headerActions}
      />

      {error && <FeedbackBanner kind="error">{error}</FeedbackBanner>}

      {/* Hero KPI StatBand + Activity Feature Band */}
      {stats && (
        <div className="space-y-4 style-console:space-y-2.5">
          <Panel
            emphasis="hero"
            padding="none"
            className="overflow-hidden style-editorial:border-0 style-editorial:bg-transparent style-console:border-0"
          >
            <StatBand
              columns={4}
              className="style-studio:border-0 style-studio:bg-transparent style-studio:shadow-none style-arena:border-0 style-arena:bg-transparent"
            >
              {stats.dueToday > 0 ? (
                <Stat
                  label="Due Today"
                  value={stats.dueToday}
                  tone="warn"
                  to="/review?courseId=all"
                />
              ) : (
                <Stat
                  label="Due Today"
                  value="0"
                  hint={<span className="text-accent-text">Caught up 🎉</span>}
                />
              )}

              <Stat
                label="Reviews Today"
                value={stats.reviewsToday}
                icon={
                  <CheckCircle2
                    className="h-4 w-4 text-accent-text"
                    aria-hidden="true"
                  />
                }
              />

              <Stat
                label="Daily Streak"
                value={`${stats.currentStreak}d`}
                icon={<Flame className="h-4 w-4 text-warn-text" aria-hidden="true" />}
              />

              <Stat
                label="30d Accuracy"
                value={stats.overallAccuracy !== null ? `${stats.overallAccuracy}%` : '—'}
              />
            </StatBand>
          </Panel>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 style-console:gap-2.5">
            <Panel
              emphasis="flat"
              padding="md"
              className="lg:col-span-7 style-studio:border style-studio:border-border/70 style-studio:bg-surface/65 style-console:border style-console:border-border style-console:bg-surface"
            >
              <ActivityHeatmap days={stats.heatmap} />
            </Panel>
            <Panel
              emphasis="flat"
              padding="md"
              className="lg:col-span-5 style-studio:border style-studio:border-border/70 style-studio:bg-surface/65 style-console:border style-console:border-border style-console:bg-surface"
            >
              <ForecastChart forecast={stats.forecast} leechCount={stats.leechCount} />
            </Panel>
          </div>
        </div>
      )}

      {/* Courses Collection */}
      {stats && stats.courses.length === 0 ? (
        <EmptyState
          icon={<BookOpen className="h-6 w-6" aria-hidden="true" />}
          title="Import your first course"
          description="Upload any ChessBase, Lichess, or Chessable-style PGN file (up to 8 MB) to study lines, train with spaced repetition, and solve puzzles."
          action={
            <>
              <Button variant="primary" size="md" onClick={() => setDialog({ kind: 'import' })}>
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
            </>
          }
        />
      ) : (
        <Section index="01">
          {(() => {
            const allCourses = stats?.courses ?? [];
            const allTags = Array.from(
              new Set(allCourses.flatMap((c) => c.tags ?? [])),
            ).sort((a, b) => a.localeCompare(b));
            const q = librarySearch.trim().toLowerCase();
            const filteredCourses = allCourses
              .filter((c) => {
                if (selectedTag !== 'all' && !(c.tags ?? []).includes(selectedTag)) return false;
                if (!q) return true;
                return (
                  c.name.toLowerCase().includes(q) ||
                  (c.tags ?? []).some((t) => t.toLowerCase().includes(q))
                );
              })
              .sort((a, b) => {
                if (librarySort === 'due') return b.dueToday - a.dueToday || b.updatedAt - a.updatedAt;
                if (librarySort === 'alpha') return a.name.localeCompare(b.name);
                if (librarySort === 'progress') {
                  const pctA = a.lineCount > 0 ? a.learnedLines / a.lineCount : 0;
                  const pctB = b.lineCount > 0 ? b.learnedLines / b.lineCount : 0;
                  return pctB - pctA;
                }
                return b.updatedAt - a.updatedAt;
              });

            return (
              <>
                {allCourses.length > 1 && (
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[200px]">
                      <div className="relative flex-1 max-w-xs">
                        <Search
                          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-fg-muted"
                          aria-hidden="true"
                        />
                        <input
                          type="search"
                          value={librarySearch}
                          onChange={(e) => setLibrarySearch(e.target.value)}
                          placeholder="Search courses or tags..."
                          aria-label="Search courses"
                          className="w-full rounded-control border border-border-strong bg-surface-control pl-8 pr-2.5 py-1.5 text-xs text-fg placeholder:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                        />
                      </div>

                      {allTags.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setSelectedTag('all')}
                            className={`rounded-chip px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                              selectedTag === 'all'
                                ? 'bg-accent text-accent-fg'
                                : 'bg-surface-control text-fg-muted hover:text-fg'
                            }`}
                          >
                            All
                          </button>
                          {allTags.map((tag) => (
                            <button
                              key={tag}
                              type="button"
                              onClick={() => setSelectedTag((prev) => (prev === tag ? 'all' : tag))}
                              className={`rounded-chip px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                                selectedTag === tag
                                  ? 'bg-accent text-accent-fg'
                                  : 'bg-surface-control text-fg-muted hover:text-fg'
                              }`}
                            >
                              #{tag}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <Select
                      aria-label="Sort courses"
                      value={librarySort}
                      onChange={(e) =>
                        setLibrarySort(e.target.value as 'recent' | 'due' | 'alpha' | 'progress')
                      }
                      className="min-h-[32px] py-1 pl-2.5 pr-8 text-xs"
                    >
                      <option value="recent">Sort: Recent</option>
                      <option value="due">Sort: Due first</option>
                      <option value="alpha">Sort: A–Z</option>
                      <option value="progress">Sort: Progress</option>
                    </Select>
                  </div>
                )}

                <BentoGrid tiled gap="md">
                  {filteredCourses.slice(0, visibleCourseLimit).map((course, idx) => {
              const pct =
                course.lineCount > 0
                  ? Math.min(100, Math.round((course.learnedLines / course.lineCount) * 100))
                  : 0;
              const isEditing = dialog.kind === 'rename' && dialog.courseId === course.id;
              const isSavingRename = isEditing && dialog.saving;
              const editNameValue = isEditing ? dialog.editName : '';
              const isFeatured = idx === 0 && filteredCourses.length > 1;
              const studioSpan =
                filteredCourses.length === 1
                  ? { base: 12 }
                  : isFeatured
                    ? { base: 12, lg: 7 }
                    : idx === 1
                      ? { base: 12, lg: 5 }
                      : { base: 12, lg: 6 };

              return (
                <BentoItem
                  key={course.id}
                  span={studioSpan}
                  className="[content-visibility:auto] [contain-intrinsic-size:0_220px] style-editorial:lg:col-span-12 style-console:lg:col-span-12"
                >
                  <Panel
                    emphasis={isFeatured ? 'hero' : 'default'}
                    padding="md"
                    className="h-full flex flex-col justify-between gap-4 style-console:gap-2.5 style-editorial:border-b style-editorial:border-border"
                  >
                    <div className="space-y-3 style-console:space-y-2">
                      {/* Title & Color Side Row */}
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          {isEditing ? (
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                value={editNameValue}
                                disabled={isSavingRename}
                                onChange={(e) =>
                                  setDialog((prev) =>
                                    prev.kind === 'rename' && prev.courseId === course.id
                                      ? { ...prev, editName: e.target.value }
                                      : prev,
                                  )
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') void handleRenameSave(course.id);
                                  if (e.key === 'Escape' && !isSavingRename)
                                    setDialog({ kind: 'closed' });
                                }}
                                autoFocus
                                aria-label="Course name"
                                className="w-full rounded-control border border-accent bg-surface-control px-2.5 py-1 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 disabled:opacity-50"
                              />
                              <Button
                                variant="primary"
                                size="xs"
                                disabled={isSavingRename || !editNameValue.trim()}
                                onClick={() => void handleRenameSave(course.id)}
                              >
                                {isSavingRename ? 'Saving...' : 'Save'}
                              </Button>
                              <Button
                                variant="secondary"
                                size="xs"
                                disabled={isSavingRename}
                                onClick={() => setDialog({ kind: 'closed' })}
                              >
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            <div className="flex items-baseline gap-2 min-w-0">
                              <Link
                                to={`/viewer/${course.id}`}
                                className={`om-display truncate rounded-chip text-fg hover:text-accent-text transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
                                  isFeatured
                                    ? 'text-xl sm:text-2xl style-console:text-sm style-editorial:text-2xl'
                                    : 'text-lg style-console:text-sm style-editorial:text-xl'
                                }`}
                              >
                                {course.name}
                              </Link>
                              <span
                                aria-hidden="true"
                                data-slot="data-row-leader"
                                className="hidden"
                              />
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={() =>
                                  setDialog({
                                    kind: 'rename',
                                    courseId: course.id,
                                    editName: course.name,
                                    saving: false,
                                  })
                                }
                                title="Rename course"
                                aria-label={`Rename ${course.name}`}
                                className="min-h-0 p-1 text-fg-muted shrink-0"
                              >
                                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              </Button>
                            </div>
                          )}

                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-fg-muted tabular-nums style-console:om-mono">
                            <span>
                              {course.chapterCount === 1
                                ? '1 chapter'
                                : `${course.chapterCount} chapters`}
                            </span>
                            <span aria-hidden="true">•</span>
                            <span>
                              {course.lineCount === 1 ? '1 line' : `${course.lineCount} lines`}
                            </span>
                            {course.accuracy !== null && (
                              <>
                                <span aria-hidden="true">•</span>
                                <span>{course.accuracy}% acc</span>
                              </>
                            )}
                          </div>
                          {(course.tags?.length ?? 0) > 0 && (
                            <div className="mt-1.5 flex flex-wrap items-center gap-1">
                              {course.tags!.map((tag) => (
                                <Badge key={tag} tone="neutral" size="sm">
                                  #{tag}
                                </Badge>
                              ))}
                            </div>
                          )}
                        </div>

                        {!isEditing && (
                          <Select
                            aria-label={`Color for ${course.name}`}
                            title="Repertoire side for this course"
                            value={course.color}
                            onChange={(e) =>
                              void handleColorChange(course.id, e.target.value as CourseColor)
                            }
                            className="min-h-[32px] py-1 pl-2.5 pr-8 text-xs font-medium"
                          >
                            <option value="white">White</option>
                            <option value="black">Black</option>
                            <option value="both">Both Sides</option>
                          </Select>
                        )}
                      </div>

                      {/* Progress Bar */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-xs tabular-nums style-console:om-mono">
                          <span className="text-fg-muted">
                            Learned {course.learnedLines} / {course.lineCount} lines ({pct}%)
                          </span>
                          {course.dueToday > 0 && (
                            <Badge tone="warn" size="sm">
                              {course.dueToday} due
                            </Badge>
                          )}
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full style-editorial:rounded-none style-console:rounded-none style-arena:rounded-none bg-surface-control">
                          <div
                            className="h-full bg-accent transition-[width] duration-200"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Actions Strip (4 clear controls: Primary CTA, Study, Chapters, Manage) */}
                    <div className="space-y-2.5 pt-3 border-t border-border style-console:pt-2">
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
                          ) : course.learnedLines < course.lineCount ? (
                            <Link
                              to={`/learn?courseId=${course.id}`}
                              className={buttonClasses({ variant: 'primary', size: 'xs' })}
                            >
                              <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Learn</span>
                            </Link>
                          ) : (
                            <Link
                              to={`/drill?courseId=${course.id}`}
                              className={buttonClasses({ variant: 'primary', size: 'xs' })}
                            >
                              <Swords className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Drill</span>
                            </Link>
                          )}
                          <Link
                            to={`/viewer/${course.id}`}
                            className={buttonClasses({ variant: 'secondary', size: 'xs' })}
                          >
                            <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Study</span>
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
                            size="xs"
                            onClick={() =>
                              setDialog({
                                kind: 'manage',
                                course,
                                tagsDraft: (course.tags ?? []).join(', '),
                                savingTags: false,
                              })
                            }
                            aria-label={`Manage ${course.name}`}
                            aria-haspopup="dialog"
                            title="More actions & settings"
                            className="min-h-[30px] px-2 text-fg-muted"
                          >
                            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                            <span className="hidden sm:inline">Manage</span>
                          </Button>
                        </div>
                      </div>

                      {/* Expanded Chapters List (flat inset + hairlines, zero nested boxes) */}
                      {expandedCourses[course.id] && (
                        <div className="border-t border-border bg-surface-subtle/70 rounded-inset px-3 py-2 max-h-72 overflow-y-auto space-y-2">
                          {loadingIndexId === course.id && !courseIndices[course.id] ? (
                            <div className="flex items-center justify-center gap-2 py-4 text-xs text-fg-muted">
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              <span>Loading chapters…</span>
                            </div>
                          ) : courseIndices[course.id] ? (
                            (() => {
                              const allChs = courseIndices[course.id]!.chapters;
                              const q = (chapterSearchByCourse[course.id] ?? '').trim().toLowerCase();
                              const filtered = q
                                ? allChs.filter((ch) =>
                                    fixMojibake(ch.title).toLowerCase().includes(q),
                                  )
                                : allChs;
                              const limit = chapterLimitByCourse[course.id] ?? 50;
                              const visibleChs = filtered.slice(0, limit);
                              const groups = groupChaptersIntoSections(visibleChs);

                              return (
                                <>
                                  {allChs.length > 25 && (
                                    <div className="flex items-center gap-2 pb-1">
                                      <input
                                        type="search"
                                        value={chapterSearchByCourse[course.id] ?? ''}
                                        onChange={(e) => {
                                          const val = e.target.value;
                                          setChapterSearchByCourse((prev) => ({
                                            ...prev,
                                            [course.id]: val,
                                          }));
                                        }}
                                        placeholder={`Filter ${allChs.length} chapters…`}
                                        aria-label={`Filter chapters in ${course.name}`}
                                        className="w-full rounded-control border border-border-strong bg-surface-control px-2.5 py-1 text-xs text-fg placeholder:text-fg-muted focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                                      />
                                    </div>
                                  )}
                                  {visibleChs.length === 0 ? (
                                    <div className="py-3 text-center text-xs text-fg-muted">
                                      No chapters match &ldquo;{chapterSearchByCourse[course.id]}&rdquo;.
                                    </div>
                                  ) : (
                                    <div className="divide-y divide-border/70">
                                      {groups.map((group) => (
                                        <div key={group.id} className="py-1.5 first:pt-0 last:pb-0">
                                          {group.isCollapsible && (
                                            <div className="flex items-center justify-between gap-2 pb-1 text-[11px] font-semibold text-accent-text">
                                              <span className="flex items-center gap-1 min-w-0">
                                                <FolderOpen
                                                  className="h-3 w-3 shrink-0"
                                                  aria-hidden="true"
                                                />
                                                <span className="truncate">
                                                  {fixMojibake(group.title)}
                                                </span>
                                              </span>
                                              <span className="shrink-0 font-normal text-fg-muted tabular-nums style-console:om-mono">
                                                {group.totalLines} vars
                                                {typeof group.avgDepth === 'number' &&
                                                group.avgDepth > 0
                                                  ? ` · ${group.avgDepth.toFixed(1)} depth`
                                                  : ''}
                                              </span>
                                            </div>
                                          )}
                                          <div className="divide-y divide-border/50">
                                            {group.chapters.map((ch) => (
                                              <div
                                                key={ch.id}
                                                className={`flex items-center justify-between gap-2 py-1.5 text-xs ${
                                                  group.isCollapsible ? 'pl-3' : ''
                                                }`}
                                              >
                                                <div className="min-w-0 flex-1">
                                                  <div className="font-medium text-fg truncate">
                                                    {fixMojibake(ch.title)}
                                                  </div>
                                                  <div className="text-[11px] text-fg-muted tabular-nums style-console:om-mono">
                                                    {ch.lineCount === 1
                                                      ? '1 variation'
                                                      : `${ch.lineCount} variations`}
                                                    {typeof ch.avgDepth === 'number' &&
                                                    ch.avgDepth > 0
                                                      ? `, ${ch.avgDepth.toFixed(1)} avg. depth`
                                                      : ''}
                                                  </div>
                                                </div>
                                                <div className="flex items-center gap-1 shrink-0">
                                                  <Link
                                                    to={`/viewer/${course.id}?chapterIdx=${ch.idx}`}
                                                    className={buttonClasses({
                                                      variant: 'secondary',
                                                      size: 'xs',
                                                    })}
                                                  >
                                                    Study
                                                  </Link>
                                                  <Link
                                                    to={`/learn?courseId=${course.id}&chapterIdx=${ch.idx}`}
                                                    className={buttonClasses({
                                                      variant: 'ghost',
                                                      size: 'xs',
                                                      className:
                                                        'bg-accent/12 text-accent-text hover:bg-accent/22',
                                                    })}
                                                  >
                                                    Learn
                                                  </Link>
                                                  <Link
                                                    to={`/drill?courseId=${course.id}&chapterIdx=${ch.idx}`}
                                                    className={buttonClasses({
                                                      variant: 'secondary',
                                                      size: 'xs',
                                                    })}
                                                  >
                                                    Drill
                                                  </Link>
                                                </div>
                                              </div>
                                            ))}
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                  {filtered.length > visibleChs.length && (
                                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/60 text-xs">
                                      <span className="text-fg-muted tabular-nums">
                                        Showing {visibleChs.length} of {filtered.length}
                                      </span>
                                      <div className="flex items-center gap-2">
                                        <Button
                                          variant="secondary"
                                          size="xs"
                                          onClick={() =>
                                            setChapterLimitByCourse((prev) => ({
                                              ...prev,
                                              [course.id]: (prev[course.id] ?? 50) + 100,
                                            }))
                                          }
                                        >
                                          Show more
                                        </Button>
                                        <Link
                                          to={`/viewer/${course.id}`}
                                          className="text-accent-text hover:underline font-medium"
                                        >
                                          Open in Viewer
                                        </Link>
                                      </div>
                                    </div>
                                  )}
                                </>
                              );
                            })()
                          ) : null}
                        </div>
                      )}
                    </div>
                  </Panel>
                </BentoItem>
              );
            })}
                </BentoGrid>
                {filteredCourses.length > visibleCourseLimit && (
                  <div className="mt-4 flex justify-center">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setVisibleCourseLimit((n) => n + COURSES_PAGE_SIZE)}
                    >
                      Show more courses ({filteredCourses.length - visibleCourseLimit} remaining)
                    </Button>
                  </div>
                )}
              </>
            );
          })()}
        </Section>
      )}

      {dialog.kind === 'import' && (
        <Suspense fallback={null}>
          <ImportModal
            onClose={() => setDialog({ kind: 'closed' })}
            onSuccess={() => void loadDashboard()}
          />
        </Suspense>
      )}

      {dialog.kind === 'reimport' && (
        <Suspense fallback={null}>
          <ImportModal
            reimportCourseId={dialog.course.id}
            reimportCourseName={dialog.course.name}
            initialLichessStudyId={dialog.lichessStudyId}
            onClose={() => setDialog({ kind: 'closed' })}
            onSuccess={() => void loadDashboard()}
          />
        </Suspense>
      )}

      <BottomSheet
        open={dialog.kind === 'manage'}
        onClose={() => setDialog({ kind: 'closed' })}
        title={dialog.kind === 'manage' ? `Manage "${dialog.course.name}"` : 'Manage Course'}
      >
        {dialog.kind === 'manage' && (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-1.5 pb-2 border-b border-border">
              <Link
                to={`/learn?courseId=${dialog.course.id}`}
                onClick={() => setDialog({ kind: 'closed' })}
                className={buttonClasses({ variant: 'secondary', size: 'sm', className: 'justify-start' })}
              >
                <GraduationCap className="h-4 w-4" aria-hidden="true" />
                <span>Learn</span>
              </Link>
              <Link
                to={`/review?courseId=${dialog.course.id}`}
                onClick={() => setDialog({ kind: 'closed' })}
                className={buttonClasses({ variant: 'secondary', size: 'sm', className: 'justify-start' })}
              >
                <Brain className="h-4 w-4" aria-hidden="true" />
                <span>Review</span>
              </Link>
              {dialog.course.lineCount > 0 && (
                <Link
                  to={`/drill?courseId=${dialog.course.id}`}
                  onClick={() => setDialog({ kind: 'closed' })}
                  className={buttonClasses({ variant: 'secondary', size: 'sm', className: 'justify-start' })}
                >
                  <Swords className="h-4 w-4" aria-hidden="true" />
                  <span>Drill</span>
                </Link>
              )}
              {dialog.course.lineCount > 0 && (
                <Link
                  to={`/viewer/${dialog.course.id}?mode=merged`}
                  onClick={() => setDialog({ kind: 'closed' })}
                  className={buttonClasses({ variant: 'secondary', size: 'sm', className: 'justify-start' })}
                >
                  <GitBranch className="h-4 w-4" aria-hidden="true" />
                  <span>Merged Tree</span>
                </Link>
              )}
              <Link
                to={`/puzzles?courseId=${dialog.course.id}`}
                onClick={() => setDialog({ kind: 'closed' })}
                className={buttonClasses({ variant: 'secondary', size: 'sm', className: 'justify-start col-span-2' })}
              >
                <Puzzle className="h-4 w-4" aria-hidden="true" />
                <span>Puzzles</span>
              </Link>
            </div>
            {dialog.course.kind !== 'system' && (
              <div className="space-y-2 rounded-control border border-border bg-surface-subtle p-3 mb-2">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
                  Puzzle Defaults
                </div>
                <label className="flex items-center justify-between gap-3 text-xs text-fg cursor-pointer">
                  <span>Treat all chapters as exercises</span>
                  <input
                    type="checkbox"
                    checked={Boolean(dialog.course.treatAsExercises)}
                    onChange={async (e) => {
                      const next = e.target.checked;
                      const targetId = dialog.course.id;
                      setDialog((prev) =>
                        prev.kind === 'manage' && prev.course.id === targetId
                          ? { ...prev, course: { ...prev.course, treatAsExercises: next } }
                          : prev,
                      );
                      setStats((prev) =>
                        prev
                          ? {
                              ...prev,
                              courses: prev.courses.map((c) =>
                                c.id === targetId ? { ...c, treatAsExercises: next } : c,
                              ),
                            }
                          : prev,
                      );
                      await api.updateCourse(targetId, { treatAsExercises: next }).catch(() => {});
                    }}
                    className="h-4 w-4 accent-[var(--om-accent)]"
                  />
                </label>
                <label className="flex items-center justify-between gap-3 text-xs text-fg cursor-pointer">
                  <span>First move is auto-played in puzzles</span>
                  <input
                    type="checkbox"
                    checked={Boolean(dialog.course.puzzleFirstMoveAuto)}
                    onChange={async (e) => {
                      const next = e.target.checked;
                      const targetId = dialog.course.id;
                      setDialog((prev) =>
                        prev.kind === 'manage' && prev.course.id === targetId
                          ? { ...prev, course: { ...prev.course, puzzleFirstMoveAuto: next } }
                          : prev,
                      );
                      setStats((prev) =>
                        prev
                          ? {
                              ...prev,
                              courses: prev.courses.map((c) =>
                                c.id === targetId ? { ...c, puzzleFirstMoveAuto: next } : c,
                              ),
                            }
                          : prev,
                      );
                      await api
                        .updateCourse(targetId, { puzzleFirstMoveAuto: next })
                        .catch(() => {});
                    }}
                    className="h-4 w-4 accent-[var(--om-accent)]"
                  />
                </label>
              </div>
            )}
            {dialog.course.kind !== 'system' && (
              <div className="space-y-2 rounded-control border border-border bg-surface-subtle p-3 mb-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
                  <Tag className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Tags</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={dialog.tagsDraft}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDialog((prev) =>
                        prev.kind === 'manage' ? { ...prev, tagsDraft: val } : prev,
                      );
                    }}
                    placeholder={(dialog.course.tags ?? []).join(', ') || 'e.g. e4, white, sicilian'}
                    aria-label="Course tags"
                    className="flex-1 rounded-control border border-border-strong bg-surface-control px-2.5 py-1 text-xs text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                  />
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={dialog.savingTags}
                    onClick={async () => {
                      const targetId = dialog.course.id;
                      const parsedTags = Array.from(
                        new Set(
                          dialog.tagsDraft
                            .split(',')
                            .map((t) => t.trim())
                            .filter(Boolean),
                        ),
                      ).slice(0, 10);
                      setDialog((prev) =>
                        prev.kind === 'manage' && prev.course.id === targetId
                          ? { ...prev, savingTags: true }
                          : prev,
                      );
                      try {
                        await api.updateCourse(targetId, { tags: parsedTags });
                        setDialog((prev) =>
                          prev.kind === 'manage' && prev.course.id === targetId
                            ? { ...prev, course: { ...prev.course, tags: parsedTags } }
                            : prev,
                        );
                        setStats((prev) =>
                          prev
                            ? {
                                ...prev,
                                courses: prev.courses.map((c) =>
                                  c.id === targetId ? { ...c, tags: parsedTags } : c,
                                ),
                              }
                            : prev,
                        );
                      } finally {
                        setDialog((prev) =>
                          prev.kind === 'manage' && prev.course.id === targetId
                            ? { ...prev, savingTags: false }
                            : prev,
                        );
                      }
                    }}
                  >
                    {dialog.savingTags ? 'Saving...' : 'Save'}
                  </Button>
                </div>
              </div>
            )}
            {dialog.course.lichessStudyId && (
              <Button
                variant="secondary"
                size="md"
                fullWidth
                className="justify-start"
                onClick={() =>
                  setDialog({
                    kind: 'reimport',
                    course: dialog.course,
                    lichessStudyId: dialog.course.lichessStudyId ?? undefined,
                  })
                }
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>Sync Lichess Study</span>
              </Button>
            )}
            <Button
              variant="secondary"
              size="md"
              fullWidth
              className="justify-start"
              onClick={() =>
                setDialog({
                  kind: 'rename',
                  courseId: dialog.course.id,
                  editName: dialog.course.name,
                  saving: false,
                })
              }
            >
              <Pencil className="h-4 w-4" aria-hidden="true" />
              <span>Rename Course</span>
            </Button>
            <Button
              variant="secondary"
              size="md"
              fullWidth
              className="justify-start"
              onClick={() => setDialog({ kind: 'reimport', course: dialog.course })}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Re-import PGN (Keep Progress)</span>
            </Button>
            <Button
              variant="secondary"
              size="md"
              fullWidth
              disabled={exportingId === dialog.course.id}
              className="justify-start"
              onClick={() => {
                const target = dialog.course;
                setDialog({ kind: 'closed' });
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
              onClick={() =>
                setDialog({ kind: 'delete', course: dialog.course, deleting: false })
              }
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              <span>Delete Course</span>
            </Button>
          </div>
        )}
      </BottomSheet>

      {dialog.kind === 'delete' &&
        (() => {
          const deleteModal = (
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Delete course"
              onClick={() => {
                if (!dialog.deleting) setDialog({ kind: 'closed' });
              }}
              className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/75 p-4 backdrop-blur-xs"
            >
              <div
                ref={deleteDialogRef}
                onClick={(e) => e.stopPropagation()}
                className="om-enter w-full max-w-sm"
              >
                <Panel
                  emphasis="default"
                  padding="lg"
                  className="w-full border border-border-strong bg-surface shadow-3 space-y-4 style-editorial:border style-editorial:border-border-strong style-editorial:bg-surface style-editorial:p-6"
                >
                  <h3 className="om-display text-lg text-fg">Delete Course?</h3>
                  <p className="text-sm text-fg-muted">
                    Delete <strong className="text-fg">{dialog.course.name}</strong> and all its
                    review progress? This cannot be undone.
                  </p>
                  <div className="flex justify-end gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={dialog.deleting}
                      onClick={() => setDialog({ kind: 'closed' })}
                    >
                      Cancel
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={dialog.deleting}
                      onClick={() => void handleDeleteConfirm()}
                    >
                      {dialog.deleting ? 'Deleting...' : 'Delete'}
                    </Button>
                  </div>
                </Panel>
              </div>
            </div>
          );
          return typeof document !== 'undefined'
            ? createPortal(deleteModal, document.body)
            : deleteModal;
        })()}
    </div>
  );
}
