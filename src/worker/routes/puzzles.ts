import { Hono } from 'hono';
import { and, desc, eq, gt, isNotNull, sql } from 'drizzle-orm';
import type { Env } from '../env';
import { getDb } from '../db/client';
import { cards, reviewLog } from '../db/schema';
import type { PuzzleStats } from '@shared/types';
import { puzzleResultSchema } from '@shared/validation';

export const puzzlesRoutes = new Hono<{ Bindings: Env }>();

async function computePuzzleStats(
  db: ReturnType<typeof getDb>,
  courseId?: string,
): Promise<PuzzleStats> {
  const logsPromise = courseId
    ? db
        .select()
        .from(reviewLog)
        .where(and(eq(reviewLog.mode, 'puzzle'), eq(reviewLog.courseId, courseId)))
        .orderBy(desc(reviewLog.timestamp))
        .limit(500)
    : db
        .select()
        .from(reviewLog)
        .where(eq(reviewLog.mode, 'puzzle'))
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

  const [logs, cardRows, puzzleFailRows] = await Promise.all([
    logsPromise,
    cardRowsPromise,
    puzzleFailRowsPromise,
  ]);

  let correct = 0;
  let streak = 0;
  let streakBroken = false;
  for (const row of logs) {
    if (row.rating >= 3) {
      correct++;
      if (!streakBroken) streak++;
    } else {
      streakBroken = true;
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
    totalSolved: logs.length,
    accuracy: logs.length > 0 ? Math.round((correct / logs.length) * 100) : null,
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
  const body = await c.req.json();
  const parsed = puzzleResultSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid puzzle result payload' }, 400);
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
