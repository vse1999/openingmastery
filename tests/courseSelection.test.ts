import { describe, expect, it } from 'vitest';
import {
  hasValidSelectedCourses,
  parsePuzzlesSelection,
  parseReviewSelection,
  parseSingleCourseSelection,
  sortCoursesForSelector,
} from '@shared/courseSelection';
import type { CourseSummary } from '@shared/types';

function makeCourse(overrides: Partial<CourseSummary> & { id: string }): CourseSummary {
  return {
    name: overrides.id,
    color: 'white',
    chapterCount: 5,
    lineCount: 10,
    learnedLines: 0,
    dueToday: 0,
    accuracy: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('courseSelection helpers', () => {
  describe('parseSingleCourseSelection', () => {
    it('returns hasSelection: false when missing, blank, or all', () => {
      expect(parseSingleCourseSelection(new URLSearchParams(''))).toEqual({
        courseId: '',
        hasSelection: false,
      });
      expect(parseSingleCourseSelection(new URLSearchParams('courseId=   '))).toEqual({
        courseId: '',
        hasSelection: false,
      });
      expect(parseSingleCourseSelection(new URLSearchParams('courseId=all'))).toEqual({
        courseId: 'all',
        hasSelection: false,
      });
    });

    it('returns hasSelection: true for a valid courseId', () => {
      expect(parseSingleCourseSelection(new URLSearchParams('courseId=abc-123'))).toEqual({
        courseId: 'abc-123',
        hasSelection: true,
      });
    });
  });

  describe('parseReviewSelection', () => {
    it('returns hasSelection: false when no params are set', () => {
      expect(parseReviewSelection(new URLSearchParams(''))).toEqual({
        selectedCourseId: 'all',
        hasSelection: false,
        isDrillMode: false,
        isLeechesMode: false,
      });
    });

    it('bypasses selector for courseId=all, specific courseId, drill=1, or leeches=1', () => {
      expect(parseReviewSelection(new URLSearchParams('courseId=all'))).toEqual({
        selectedCourseId: 'all',
        hasSelection: true,
        isDrillMode: false,
        isLeechesMode: false,
      });
      expect(parseReviewSelection(new URLSearchParams('courseId=c1'))).toEqual({
        selectedCourseId: 'c1',
        hasSelection: true,
        isDrillMode: false,
        isLeechesMode: false,
      });
      expect(parseReviewSelection(new URLSearchParams('drill=1'))).toEqual({
        selectedCourseId: 'all',
        hasSelection: true,
        isDrillMode: true,
        isLeechesMode: false,
      });
      expect(parseReviewSelection(new URLSearchParams('leeches=1'))).toEqual({
        selectedCourseId: 'all',
        hasSelection: true,
        isDrillMode: false,
        isLeechesMode: true,
      });
    });
  });

  describe('parsePuzzlesSelection', () => {
    it('returns hasSelection: false when empty', () => {
      expect(parsePuzzlesSelection(new URLSearchParams(''))).toEqual({
        courseIds: [],
        isAll: false,
        hasSelection: false,
      });
    });

    it('parses courseId=all as isAll: true, hasSelection: true', () => {
      expect(parsePuzzlesSelection(new URLSearchParams('courseId=all'))).toEqual({
        courseIds: [],
        isAll: true,
        hasSelection: true,
      });
    });

    it('parses single courseId and comma-separated courseIds', () => {
      expect(parsePuzzlesSelection(new URLSearchParams('courseId=c1'))).toEqual({
        courseIds: ['c1'],
        isAll: false,
        hasSelection: true,
      });
      expect(parsePuzzlesSelection(new URLSearchParams('courseIds=c1,all, ,c2'))).toEqual({
        courseIds: ['c1', 'c2'],
        isAll: false,
        hasSelection: true,
      });
    });
  });

  describe('hasValidSelectedCourses', () => {
    const courses = [makeCourse({ id: 'c1' }), makeCourse({ id: 'c2' })];

    it('accepts isAll: true regardless of selectedIds', () => {
      expect(hasValidSelectedCourses(courses, [], true)).toBe(true);
    });

    it('rejects empty or stale/deleted IDs', () => {
      expect(hasValidSelectedCourses(courses, [], false)).toBe(false);
      expect(hasValidSelectedCourses(courses, ['deleted-id'], false)).toBe(false);
    });

    it('accepts when at least one selected ID matches an existing course', () => {
      expect(hasValidSelectedCourses(courses, ['c2'], false)).toBe(true);
      expect(hasValidSelectedCourses(courses, ['deleted-id', 'c1'], false)).toBe(true);
    });
  });

  describe('sortCoursesForSelector', () => {
    const cOldDue = makeCourse({ id: 'old-due', dueToday: 5, updatedAt: 100 });
    const cNewMoreDue = makeCourse({ id: 'new-more-due', dueToday: 12, updatedAt: 200 });
    const cNewNoDueLearned = makeCourse({
      id: 'new-learned',
      dueToday: 0,
      learnedLines: 10,
      lineCount: 10,
      updatedAt: 500,
    });
    const cMidUnlearned = makeCourse({
      id: 'mid-unlearned',
      dueToday: 0,
      learnedLines: 2,
      lineCount: 10,
      updatedAt: 300,
    });

    it('sorts review mode by due count descending, then updatedAt descending', () => {
      const sorted = sortCoursesForSelector(
        [cNewNoDueLearned, cOldDue, cMidUnlearned, cNewMoreDue],
        'review',
      );
      expect(sorted.map((c) => c.id)).toEqual([
        'new-more-due',
        'old-due',
        'new-learned',
        'mid-unlearned',
      ]);
    });

    it('sorts learn mode with unlearned courses first, then updatedAt descending', () => {
      const sorted = sortCoursesForSelector(
        [cNewNoDueLearned, cOldDue, cMidUnlearned],
        'learn',
      );
      expect(sorted.map((c) => c.id)).toEqual(['mid-unlearned', 'old-due', 'new-learned']);
    });

    it('sorts drill and puzzles modes by updatedAt descending', () => {
      expect(
        sortCoursesForSelector([cOldDue, cNewNoDueLearned, cMidUnlearned], 'drill').map((c) => c.id),
      ).toEqual(['new-learned', 'mid-unlearned', 'old-due']);
      expect(
        sortCoursesForSelector([cOldDue, cNewNoDueLearned, cMidUnlearned], 'puzzles').map(
          (c) => c.id,
        ),
      ).toEqual(['new-learned', 'mid-unlearned', 'old-due']);
    });
  });
});
