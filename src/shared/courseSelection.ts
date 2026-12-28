import type { CourseSummary } from './types';

export type CourseSelectorMode = 'learn' | 'review' | 'drill' | 'puzzles';

export interface SingleCourseSelection {
  courseId: string;
  hasSelection: boolean;
}

export interface ReviewCourseSelection {
  selectedCourseId: string;
  hasSelection: boolean;
  isDrillMode: boolean;
  isLeechesMode: boolean;
}

export interface PuzzlesCourseSelection {
  courseIds: string[];
  isAll: boolean;
  hasSelection: boolean;
}

export function parseSingleCourseSelection(params: URLSearchParams): SingleCourseSelection {
  const raw = params.get('courseId')?.trim() ?? '';
  return {
    courseId: raw,
    hasSelection: raw.length > 0 && raw !== 'all',
  };
}

export function parseReviewSelection(params: URLSearchParams): ReviewCourseSelection {
  const isDrillMode = params.get('drill') === '1';
  const isLeechesMode = params.get('leeches') === '1';
  const raw = params.get('courseId')?.trim() ?? '';
  const hasSelection = raw.length > 0 || isDrillMode || isLeechesMode;
  return {
    selectedCourseId: raw || 'all',
    hasSelection,
    isDrillMode,
    isLeechesMode,
  };
}

export function parsePuzzlesSelection(params: URLSearchParams): PuzzlesCourseSelection {
  const multi = params.get('courseIds');
  if (multi !== null) {
    const ids = multi
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s !== 'all');
    if (ids.length > 0) {
      return { courseIds: ids, isAll: false, hasSelection: true };
    }
  }

  const single = params.get('courseId')?.trim() ?? '';
  if (single === 'all') {
    return { courseIds: [], isAll: true, hasSelection: true };
  }
  if (single.length > 0) {
    return { courseIds: [single], isAll: false, hasSelection: true };
  }

  return { courseIds: [], isAll: false, hasSelection: false };
}

export function hasValidSelectedCourses(
  courses: readonly CourseSummary[],
  selectedIds: readonly string[],
  isAll: boolean,
): boolean {
  if (isAll) return true;
  if (selectedIds.length === 0) return false;
  return selectedIds.some((id) => courses.some((c) => c.id === id));
}

export function sortCoursesForSelector(
  courses: readonly CourseSummary[],
  mode: CourseSelectorMode,
): CourseSummary[] {
  const copy = [...courses];
  copy.sort((a, b) => {
    if (mode === 'review') {
      const aHasDue = a.dueToday > 0 ? 1 : 0;
      const bHasDue = b.dueToday > 0 ? 1 : 0;
      if (aHasDue !== bHasDue) return bHasDue - aHasDue;
      if (a.dueToday !== b.dueToday) return b.dueToday - a.dueToday;
      return b.updatedAt - a.updatedAt;
    }
    if (mode === 'learn') {
      const aRemaining = a.learnedLines < a.lineCount ? 1 : 0;
      const bRemaining = b.learnedLines < b.lineCount ? 1 : 0;
      if (aRemaining !== bRemaining) return bRemaining - aRemaining;
      return b.updatedAt - a.updatedAt;
    }
    return b.updatedAt - a.updatedAt;
  });
  return copy;
}
