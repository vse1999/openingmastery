import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Brain,
  Check,
  GraduationCap,
  Puzzle,
  Search,
  Swords,
} from 'lucide-react';
import { sortCoursesForSelector, type CourseSelectorMode } from '@shared/courseSelection';
import type { CourseSummary } from '@shared/types';
import { Badge, Button, PageHeader, Panel } from './ui';

export interface CourseSelectorProps {
  mode: CourseSelectorMode;
  courses: CourseSummary[];
  allowAll?: boolean;
  allowMultiSelect?: boolean;
  onSelectCourse: (courseId: string) => void;
  onSelectAll?: () => void;
  onSelectMultiple?: (courseIds: string[]) => void;
}

const MODE_META: Record<
  CourseSelectorMode,
  { title: string; description: string; icon: typeof GraduationCap }
> = {
  learn: {
    title: 'Learn',
    description: 'Choose a course to start learning new opening lines.',
    icon: GraduationCap,
  },
  review: {
    title: 'Review',
    description: 'Choose a course to review due spaced-repetition cards.',
    icon: Brain,
  },
  drill: {
    title: 'Drill',
    description: 'Choose a course to practice lines without affecting FSRS schedules.',
    icon: Swords,
  },
  puzzles: {
    title: 'Puzzles',
    description: 'Choose one or more courses for exercises and Find the Move drills.',
    icon: Puzzle,
  },
};

function formatCourseColor(color: CourseSummary['color']): string {
  if (color === 'white') return 'White';
  if (color === 'black') return 'Black';
  return 'Both';
}

export function CourseSelector({
  mode,
  courses,
  allowAll = false,
  allowMultiSelect = false,
  onSelectCourse,
  onSelectAll,
  onSelectMultiple,
}: CourseSelectorProps) {
  const [search, setSearch] = useState('');
  const [checkedIds, setCheckedIds] = useState<string[]>([]);

  const meta = MODE_META[mode];
  const sortedCourses = useMemo(() => sortCoursesForSelector(courses, mode), [courses, mode]);

  const filteredCourses = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sortedCourses;
    return sortedCourses.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.tags ?? []).some((t) => t.toLowerCase().includes(q)),
    );
  }, [sortedCourses, search]);

  const totalDue = useMemo(
    () => courses.reduce((sum, c) => sum + Math.max(0, c.dueToday), 0),
    [courses],
  );

  const toggleChecked = (courseId: string) => {
    setCheckedIds((prev) =>
      prev.includes(courseId) ? prev.filter((id) => id !== courseId) : [...prev, courseId],
    );
  };

  const canMultiSelect = allowMultiSelect && courses.length > 1 && Boolean(onSelectMultiple);
  const allLabel =
    mode === 'review' && totalDue > 0 ? `Review All Due (${totalDue})` : 'All Courses';

  const headerActions =
    allowAll && courses.length > 0 && onSelectAll ? (
      <Button
        variant={mode === 'review' && totalDue > 0 ? 'warn' : 'primary'}
        size="md"
        onClick={onSelectAll}
      >
        <meta.icon className="h-4 w-4" aria-hidden="true" />
        <span>{allLabel}</span>
      </Button>
    ) : undefined;

  return (
    <div className="om-enter mx-auto max-w-5xl space-y-5 style-console:space-y-3">
      <PageHeader
        title={meta.title}
        description={meta.description}
        actions={headerActions}
      />

      {(courses.length > 5 || (canMultiSelect && checkedIds.length > 0)) && (
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {courses.length > 5 ? (
            <div className="relative flex-1 min-w-[200px] max-w-xs">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-fg-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search courses or tags..."
                aria-label="Search courses"
                className="w-full rounded-control border border-border-strong bg-surface-control pl-8 pr-2.5 py-1.5 text-xs text-fg placeholder:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              />
            </div>
          ) : (
            <span />
          )}

          {canMultiSelect && checkedIds.length > 0 && onSelectMultiple && (
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="xs" onClick={() => setCheckedIds([])}>
                Clear ({checkedIds.length})
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => onSelectMultiple(checkedIds)}
              >
                <span>
                  Start with {checkedIds.length}{' '}
                  {checkedIds.length === 1 ? 'course' : 'courses'}
                </span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          )}
        </div>
      )}

      {filteredCourses.length === 0 ? (
        <Panel emphasis="flat" padding="lg" className="text-center text-sm text-fg-muted">
          No courses match &ldquo;{search}&rdquo;.
        </Panel>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {filteredCourses.map((course) => {
            const pct =
              course.lineCount > 0
                ? Math.min(100, Math.round((course.learnedLines / course.lineCount) * 100))
                : 0;
            const remaining = Math.max(0, course.lineCount - course.learnedLines);
            const isChecked = checkedIds.includes(course.id);

            return (
              <Panel
                key={course.id}
                emphasis="default"
                padding="md"
                className={`group relative flex flex-col justify-between gap-3 transition-colors hover:border-accent/60 focus-within:ring-2 focus-within:ring-accent/70 ${
                  isChecked ? 'border-accent bg-accent/5' : ''
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <button
                        type="button"
                        onClick={() => onSelectCourse(course.id)}
                        className="text-left w-full focus-visible:outline-none cursor-pointer"
                      >
                        <span className="om-display block text-base text-fg group-hover:text-accent-text transition-colors truncate">
                          {course.name}
                        </span>
                      </button>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone="neutral" size="sm">
                          {formatCourseColor(course.color)}
                        </Badge>
                        {course.kind === 'system' && (
                          <Badge tone="info" size="sm">
                            My Game Mistakes
                          </Badge>
                        )}
                      </div>
                    </div>

                    {canMultiSelect && (
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={isChecked}
                        aria-label={`Select ${course.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleChecked(course.id);
                        }}
                        className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
                          isChecked
                            ? 'border-accent bg-accent text-accent-fg'
                            : 'border-border-strong bg-surface-control text-transparent hover:border-accent'
                        }`}
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => onSelectCourse(course.id)}
                    className="w-full text-left space-y-2 focus-visible:outline-none cursor-pointer"
                  >
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-fg-muted tabular-nums style-console:om-mono">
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

                    <div className="h-1.5 w-full overflow-hidden rounded-full style-editorial:rounded-none style-console:rounded-none style-arena:rounded-none bg-surface-control">
                      <div
                        className="h-full bg-accent transition-[width] duration-200"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => onSelectCourse(course.id)}
                  className="pt-2 border-t border-border/70 flex items-center justify-between gap-2 text-xs w-full text-left focus-visible:outline-none cursor-pointer"
                >
                  <div>
                    {mode === 'review' ? (
                      course.dueToday > 0 ? (
                        <Badge tone="warn" size="sm">
                          {course.dueToday} due
                        </Badge>
                      ) : (
                        <Badge tone="neutral" size="sm">
                          Caught up
                        </Badge>
                      )
                    ) : mode === 'learn' ? (
                      remaining > 0 ? (
                        <Badge tone="accent" size="sm">
                          {remaining} to learn
                        </Badge>
                      ) : (
                        <Badge tone="neutral" size="sm">
                          All learned
                        </Badge>
                      )
                    ) : mode === 'drill' ? (
                      <Badge tone="neutral" size="sm">
                        {course.lineCount === 1 ? '1 line' : `${course.lineCount} lines`}
                      </Badge>
                    ) : (
                      <Badge tone="neutral" size="sm">
                        {course.chapterCount === 1
                          ? '1 chapter'
                          : `${course.chapterCount} chapters`}
                      </Badge>
                    )}
                  </div>

                  <span className="inline-flex items-center gap-1 font-medium text-accent-text group-hover:translate-x-0.5 transition-transform">
                    <span>Start</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                </button>
              </Panel>
            );
          })}
        </div>
      )}
    </div>
  );
}
