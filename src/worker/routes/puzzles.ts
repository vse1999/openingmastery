import { Hono } from 'hono';
import { and, desc, eq, gt, isNotNull, sql } from 'drizzle-orm';
import type { Env } from '../env';
import { getDb } from '../db/client';
import { cards, reviewLog } from '../db/schema';
import type { PuzzleStats } from '@shared/types';
import { puzzleResultSchema } from '@shared/validation';

export const puzzlesRoutes = new Hono<{ Bindings: Env }>();

async function courseExists(d1: D1Database, courseId: string): Promise<boolean> {
  const row = await d1.prepare('SELECT id FROM courses WHERE id = ?').bind(courseId).first();
  return Boolean(row);
}

async function computePuzzleStats(
  db: ReturnType<typeof getDb>,
  courseId?: string,
): Promise<PuzzleStats> {
  const modeFilter = courseId
    ? and(eq(reviewLog.mode, 'puzzle'), eq(reviewLog.courseId, courseId))
    : eq(reviewLog.mode, 'puzzle');

  const totalsPromise = db
    .select({
      total: sql<number>`count(*)`,
      correct: sql<number>`sum(case when ${reviewLog.rating} >= 3 then 1 else 0 end)`,
    })
    .from(reviewLog)
    .where(modeFilter);

  const logsPromise = db
    .select({ rating: reviewLog.rating })
    .from(reviewLog)
    .where(modeFilter)
    .orderBy(desc(reviewLog.timestamp))
    .limit(500);

  const cardRowsPromise = courseId
    ? db
        .select({ id: cards.id, lapses: cards.lapses })
        .from(cards)
        .where(and(eq(cards.courseId, courseId), gt(cards.lapses, 0)))
    : db
        .select({ id: cards.id, lapses: cards.lapses })
        .from(cards)
        .where(gt(cards.lapses, 0));

  const puzzleFailFilters = [
    eq(reviewLog.mode, 'puzzle'),
    eq(reviewLog.rating, 1),
    isNotNull(reviewLog.cardId),
  ];
  if (courseId) {
    puzzleFailFilters.push(eq(reviewLog.courseId, courseId));
  }

  const puzzleFailRowsPromise = db
    .select({
      cardId: reviewLog.cardId,
      count: sql<number>`count(*)`,
    })
    .from(reviewLog)
    .where(and(...puzzleFailFilters))
    .groupBy(reviewLog.cardId);

  const [totalsRows, logs, cardRows, puzzleFailRows] = await Promise.all([
    totalsPromise,
    logsPromise,
    cardRowsPromise,
    puzzleFailRowsPromise,
  ]);

  const totalSolved = Number(totalsRows[0]?.total ?? 0);
  const totalCorrect = Number(totalsRows[0]?.correct ?? 0);

  let streak = 0;
  for (const row of logs) {
    if (row.rating >= 3) {
      streak++;
    } else {
      break;
    }
  }

  const lapsesByCardKey: Record<string, number> = {};
  for (const card of cardRows) {
    if (card.lapses > 0) {
      lapsesByCardKey[card.id] = card.lapses;
    }
  }
  for (const row of puzzleFailRows) {
    if (!row.cardId) continue;
    const count = Number(row.count);
    if (count > 0) {
      lapsesByCardKey[row.cardId] = (lapsesByCardKey[row.cardId] ?? 0) + count;
    }
  }

  return {
    totalSolved,
    accuracy: totalSolved > 0 ? Math.round((totalCorrect / totalSolved) * 100) : null,
    currentStreak: streak,
    lapsesByCardKey,
  };
}

puzzlesRoutes.get('/stats', async (c) => {
  const courseId = c.req.query('courseId');
  const db = getDb(c.env.DB);
  return c.json(await computePuzzleStats(db, courseId));
});

puzzlesRoutes.post('/result', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = puzzleResultSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid puzzle result payload' }, 400);
  }

  if (!(await courseExists(c.env.DB, parsed.data.courseId))) {
    return c.json({ error: 'Course not found' }, 404);
  }

  const db = getDb(c.env.DB);
  await db.insert(reviewLog).values({
    id: crypto.randomUUID(),
    cardId: parsed.data.cardId ?? null,
    courseId: parsed.data.courseId,
    rating: parsed.data.rating,
    timestamp: Date.now(),
    mode: 'puzzle',
  });

  const stats = await computePuzzleStats(db, parsed.data.statsCourseId);
  return c.json({ ok: true, stats });
});
