import { Hono } from 'hono';
import type { Env } from '../env';
import type { CourseColor, DashboardStats, HeatmapDay } from '@shared/types';

export const dashboardRoutes = new Hono<{ Bindings: Env }>();

export function formatDateWithOffset(ms: number, tzOffsetMinutes: number): string {
  return new Date(ms - tzOffsetMinutes * 60_000).toISOString().slice(0, 10);
}

export function parseTzOffset(raw: string | undefined): number {
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < -840 || n > 840) return 0;
  return n;
}

interface CourseRow {
  id: string;
  name: string;
  color: string;
  chapterCount: number;
  lineCount: number;
  puzzleFirstMoveAuto?: number | boolean | null;
  treatAsExercises?: number | boolean | null;
  createdAt: number;
  updatedAt: number;
}

interface CountRow {
  courseId: string;
  count: number;
}

interface AccuracyRow {
  courseId: string;
  total: number;
  correct: number | null;
}

interface DailyAggRow {
  day: string;
  total: number;
  correct: number | null;
}

export function buildDashboardQueries(
  d1: D1Database,
  tzOffsetMinutes: number,
  now: number = Date.now(),
): D1PreparedStatement[] {
  const offsetMs = tzOffsetMinutes * 60_000;
  const streakWindowAgo = now - 400 * 24 * 60 * 60 * 1000;

  return [
    d1.prepare(
      `SELECT id, name, color, chapter_count AS chapterCount, line_count AS lineCount, puzzle_first_move_auto AS puzzleFirstMoveAuto, treat_as_exercises AS treatAsExercises, created_at AS createdAt, updated_at AS updatedAt
       FROM courses
       WHERE kind = 'user'
       ORDER BY updated_at DESC`,
    ),
    d1.prepare(`SELECT course_id AS courseId, count(*) AS count FROM line_progress GROUP BY course_id`),
    d1
      .prepare(
        `SELECT course_id AS courseId, count(*) AS count FROM cards WHERE due <= ? AND course_id IN (SELECT id FROM courses WHERE kind = 'user') GROUP BY course_id`,
      )
      .bind(now),
    d1.prepare(
      `SELECT course_id AS courseId, total_reviews AS total, correct_reviews AS correct
       FROM course_stats`,
    ),
    d1
      .prepare(
        `SELECT strftime('%Y-%m-%d', (timestamp - ?) / 1000, 'unixepoch') AS day,
                count(*) AS total,
                sum(case when rating >= 3 then 1 else 0 end) AS correct
         FROM review_log
         WHERE timestamp >= ?
         GROUP BY day`,
      )
      .bind(offsetMs, streakWindowAgo),
  ];
}

export function buildDashboardFromResults(
  results: D1Result<unknown>[],
  tzOffsetMinutes: number,
  now: number = Date.now(),
): DashboardStats {
  const courseRows = (results[0]?.results ?? []) as CourseRow[];
  const learnedCounts = (results[1]?.results ?? []) as CountRow[];
  const dueCounts = (results[2]?.results ?? []) as CountRow[];
  const accRows = (results[3]?.results ?? []) as AccuracyRow[];
  const dailyAggRows = (results[4]?.results ?? []) as DailyAggRow[];

  const todayStr = formatDateWithOffset(now, tzOffsetMinutes);

  const learnedMap = new Map(learnedCounts.map((r) => [r.courseId, Number(r.count)]));
  const dueMap = new Map(dueCounts.map((r) => [r.courseId, Number(r.count)]));
  const accMap = new Map(
    accRows.map((r) => [
      r.courseId,
      Number(r.total) > 0 ? Math.round((Number(r.correct ?? 0) / Number(r.total)) * 100) : null,
    ]),
  );

  // Build 30-day heatmap in the user's local calendar
  const dayBuckets = new Map<string, { total: number; correct: number }>();
  for (let i = 29; i >= 0; i--) {
    const d = formatDateWithOffset(now - i * 24 * 60 * 60 * 1000, tzOffsetMinutes);
    dayBuckets.set(d, { total: 0, correct: 0 });
  }

  let globalTotal = 0;
  let globalCorrect = 0;
  const activeDays = new Set<string>();

  for (const row of dailyAggRows) {
    const total = Number(row.total);
    if (total > 0) {
      activeDays.add(row.day);
    }
    const bucket = dayBuckets.get(row.day);
    if (!bucket) continue;
    const correct = Number(row.correct ?? 0);
    bucket.total += total;
    bucket.correct += correct;
    globalTotal += total;
    globalCorrect += correct;
  }

  const reviewsToday = dayBuckets.get(todayStr)?.total ?? 0;

  const heatmap: HeatmapDay[] = Array.from(dayBuckets.entries()).map(([date, b]) => ({
    date,
    count: b.total,
    accuracy: b.total > 0 ? Math.round((b.correct / b.total) * 100) : null,
  }));

  // Compute current daily streak ending today or yesterday (up to 400-day window)
  let currentStreak = 0;
  for (let i = 0; i < 400; i++) {
    const d = formatDateWithOffset(now - i * 24 * 60 * 60 * 1000, tzOffsetMinutes);
    if (activeDays.has(d)) {
      currentStreak++;
    } else if (i === 0) {
      // Today has 0 so far; check yesterday
      continue;
    } else {
      break;
    }
  }

  let totalDue = 0;
  for (const count of dueMap.values()) {
    totalDue += count;
  }

  return {
    dueToday: totalDue,
    reviewsToday,
    currentStreak,
    overallAccuracy: globalTotal > 0 ? Math.round((globalCorrect / globalTotal) * 100) : null,
    heatmap,
    courses: courseRows.map((row) => ({
      id: row.id,
      name: row.name,
      color: row.color as CourseColor,
      chapterCount: row.chapterCount,
      lineCount: row.lineCount,
      learnedLines: learnedMap.get(row.id) ?? 0,
      dueToday: dueMap.get(row.id) ?? 0,
      accuracy: accMap.get(row.id) ?? null,
      puzzleFirstMoveAuto: Boolean(row.puzzleFirstMoveAuto),
      treatAsExercises: Boolean(row.treatAsExercises),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
  };
}

export async function buildDashboardStats(
  d1: D1Database,
  tzOffsetMinutes: number,
): Promise<DashboardStats> {
  const now = Date.now();
  const stmts = buildDashboardQueries(d1, tzOffsetMinutes, now);
  const results = await d1.batch(stmts);
  return buildDashboardFromResults(results, tzOffsetMinutes, now);
}

dashboardRoutes.get('/', async (c) => {
  const tzOffsetMinutes = parseTzOffset(c.req.query('tzOffset'));
  const stats = await buildDashboardStats(c.env.DB, tzOffsetMinutes);
  return c.json(stats);
});
