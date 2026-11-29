import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import type { Env } from '../env';
import { getDb } from '../db/client';
import { cards, lineProgress } from '../db/schema';
import { completeLineSchema, completeReviewSchema } from '@shared/validation';

export const trainingRoutes = new Hono<{ Bindings: Env }>();

trainingRoutes.get('/learn', async (c) => {
  const courseId = c.req.query('courseId');
  if (!courseId) {
    return c.json({ error: 'courseId is required' }, 400);
  }

  const db = getDb(c.env.DB);
  const learnedRows = await db
    .select()
    .from(lineProgress)
    .where(eq(lineProgress.courseId, courseId));

  const cardRows = await db
    .select()
    .from(cards)
    .where(eq(cards.courseId, courseId));

  return c.json({
    learnedLineIds: learnedRows.map((r) => r.lineId),
    cards: cardRows,
  });
});

trainingRoutes.get('/review', async (c) => {
  const courseId = c.req.query('courseId');
  const db = getDb(c.env.DB);

  const cardRows = courseId
    ? await db.select().from(cards).where(eq(cards.courseId, courseId))
    : await db.select().from(cards);

  return c.json({ cards: cardRows });
});

trainingRoutes.post('/complete-line', async (c) => {
  const body = await c.req.json();
  const parsed = completeLineSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid complete-line payload', details: parsed.error.flatten() }, 400);
  }

  const { courseId, chapterIdx, lineId, cards: cardList } = parsed.data;
  const now = Date.now();
  const stmts: D1PreparedStatement[] = [];

  for (const card of cardList) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO cards (id, course_id, fen, uci, san, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, last_review)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(course_id, fen, uci) DO UPDATE SET
           due = excluded.due,
           stability = excluded.stability,
           difficulty = excluded.difficulty,
           elapsed_days = excluded.elapsed_days,
           scheduled_days = excluded.scheduled_days,
           reps = excluded.reps,
           lapses = excluded.lapses,
           state = excluded.state,
           last_review = excluded.last_review`,
      ).bind(
        card.id,
        courseId,
        card.fen,
        card.uci,
        card.san,
        card.due,
        card.stability,
        card.difficulty,
        card.elapsedDays,
        card.scheduledDays,
        card.reps,
        card.lapses,
        card.state,
        card.lastReview,
      ),
    );

    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO review_log (id, card_id, course_id, rating, timestamp, mode)
         VALUES (?, ?, ?, ?, ?, 'learn')`,
      ).bind(crypto.randomUUID(), card.id, courseId, card.rating, now),
    );
  }

  stmts.push(
    c.env.DB.prepare(
      `INSERT INTO line_progress (id, course_id, chapter_idx, line_id, learned_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(course_id, line_id) DO UPDATE SET learned_at = excluded.learned_at`,
    ).bind(`${courseId}:${lineId}`, courseId, chapterIdx, lineId, now),
  );

  for (let i = 0; i < stmts.length; i += 80) {
    await c.env.DB.batch(stmts.slice(i, i + 80));
  }

  return c.json({ ok: true, savedCards: cardList.length });
});

trainingRoutes.post('/complete-review', async (c) => {
  const body = await c.req.json();
  const parsed = completeReviewSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid complete-review payload', details: parsed.error.flatten() }, 400);
  }

  const { courseId, cards: cardList } = parsed.data;
  const now = Date.now();
  const stmts: D1PreparedStatement[] = [];

  for (const card of cardList) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO cards (id, course_id, fen, uci, san, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, last_review)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(course_id, fen, uci) DO UPDATE SET
           due = excluded.due,
           stability = excluded.stability,
           difficulty = excluded.difficulty,
           elapsed_days = excluded.elapsed_days,
           scheduled_days = excluded.scheduled_days,
           reps = excluded.reps,
           lapses = excluded.lapses,
           state = excluded.state,
           last_review = excluded.last_review`,
      ).bind(
        card.id,
        courseId,
        card.fen,
        card.uci,
        card.san,
        card.due,
        card.stability,
        card.difficulty,
        card.elapsedDays,
        card.scheduledDays,
        card.reps,
        card.lapses,
        card.state,
        card.lastReview,
      ),
    );

    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO review_log (id, card_id, course_id, rating, timestamp, mode)
         VALUES (?, ?, ?, ?, ?, 'review')`,
      ).bind(crypto.randomUUID(), card.id, courseId, card.rating, now),
    );
  }

  for (let i = 0; i < stmts.length; i += 80) {
    await c.env.DB.batch(stmts.slice(i, i + 80));
  }

  return c.json({ ok: true, savedCards: cardList.length });
});
