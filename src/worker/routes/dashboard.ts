import { Hono } from 'hono';
import { desc, gte, lte, sql } from 'drizzle-orm';
import type { Env } from '../env';
import { getDb } from '../db/client';
import { cards, courses, lineProgress, reviewLog } from '../db/schema';
import type { HeatmapDay } from '@shared/types';

export const dashboardRoutes = new Hono<{ Bindings: Env }>();

export function formatDateWithOffset(ms: number, tzOffsetMinutes: number): string {
  return new Date(ms - tzOffsetMinutes * 60_000).toISOString().slice(0, 10);
}

function parseTzOffset(raw: string | undefined): number {
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < -840 || n > 840) return 0;
  return n;
}

dashboardRoutes.get('/', async (c) => {
  const db = getDb(c.env.DB);
  const now = Date.now();
  const tzOffsetMinutes = parseTzOffset(c.req.query('tzOffset'));
  const offsetMs = tzOffsetMinutes * 60_000;
  const todayStr = formatDateWithOffset(now, tzOffsetMinutes);
  const thirtyOneDaysAgo = now - 31 * 24 * 60 * 60 * 1000;

  const dayExpr = sql<string>`strftime('%Y-%m-%d', (${reviewLog.timestamp} - ${offsetMs}) / 1000, 'unixepoch')`;

  const [courseRows, learnedCounts, dueCounts, accRows, dailyAggRows] = await Promise.all([
    db.select().from(courses).orderBy(desc(courses.updatedAt)),
    db
      .select({ courseId: lineProgress.courseId, count: sql<number>`count(*)` })
      .from(lineProgress)
      .groupBy(lineProgress.courseId),
    db
      .select({ courseId: cards.courseId, count: sql<number>`count(*)` })
      .from(cards)
      .where(lte(cards.due, now))
      .groupBy(cards.courseId),
    db
      .select({
        courseId: reviewLog.courseId,
        total: sql<number>`count(*)`,
        correct: sql<number>`sum(case when ${reviewLog.rating} >= 3 then 1 else 0 end)`,
      })
      .from(reviewLog)
      .groupBy(reviewLog.courseId),
    db
      .select({
        day: dayExpr,
        total: sql<number>`count(*)`,
        correct: sql<number>`sum(case when ${reviewLog.rating} >= 3 then 1 else 0 end)`,
      })
      .from(reviewLog)
      .where(gte(reviewLog.timestamp, thirtyOneDaysAgo))
      .groupBy(dayExpr),
  ]);

  const learnedMap = new Map(learnedCounts.map((r) => [r.courseId, Number(r.count)]));
  const dueMap = new Map(dueCounts.map((r) => [r.courseId, Number(r.count)]));
  const accMap = new Map(
    accRows.map((r) => [
      r.courseId,
      Number(r.total) > 0 ? Math.round((Number(r.correct) / Number(r.total)) * 100) : null,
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

  for (const row of dailyAggRows) {
    const bucket = dayBuckets.get(row.day);
    if (!bucket) continue;
    const total = Number(row.total);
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

  // Compute current daily streak ending today or yesterday
  let currentStreak = 0;
  for (let i = heatmap.length - 1; i >= 0; i--) {
    const day = heatmap[i]!;
    if (day.count > 0) {
      currentStreak++;
    } else if (i === heatmap.length - 1) {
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

  return c.json({
    dueToday: totalDue,
    reviewsToday,
    currentStreak,
    overallAccuracy: globalTotal > 0 ? Math.round((globalCorrect / globalTotal) * 100) : null,
    heatmap,
    courses: courseRows.map((row) => ({
      id: row.id,
      name: row.name,
      color: row.color,
      chapterCount: row.chapterCount,
      lineCount: row.lineCount,
      learnedLines: learnedMap.get(row.id) ?? 0,
      dueToday: dueMap.get(row.id) ?? 0,
      accuracy: accMap.get(row.id) ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
  });
});
