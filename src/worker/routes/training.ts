import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import type { Env } from '../env';
import { getDb } from '../db/client';
import { cards } from '../db/schema';
import type { CardRecord } from '@shared/types';
import {
  completeLineSchema,
  completeReviewSchema,
  gameEvidenceSchema,
  markKnownSchema,
  suspendLineSchema,
} from '@shared/validation';
import { buildCourseStatsIncrementStmt, clampReviewedAt } from '../db/statsHelper';

export const trainingRoutes = new Hono<{ Bindings: Env }>();

async function courseExists(d1: D1Database, courseId: string): Promise<boolean> {
  const row = await d1.prepare('SELECT id FROM courses WHERE id = ?').bind(courseId).first();
  return Boolean(row);
}

trainingRoutes.get('/learn', async (c) => {
  const courseId = c.req.query('courseId');
  if (!courseId) {
    return c.json({ error: 'courseId is required' }, 400);
  }

  const [learnedRes, cardsRes] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT line_id AS lineId, learned_at AS learnedAt, suspended FROM line_progress WHERE course_id = ?`,
    ).bind(courseId),
    c.env.DB.prepare(
      `SELECT id, course_id AS courseId, fen, uci, san, due, stability, difficulty,
              elapsed_days AS elapsedDays, scheduled_days AS scheduledDays, reps, lapses, state, last_review AS lastReview
       FROM cards
       WHERE course_id = ?`,
    ).bind(courseId),
  ]);

  const learnedRows = (learnedRes?.results ?? []) as Array<{
    lineId: string;
    learnedAt: number;
    suspended: number;
  }>;
  const cardRows = (cardsRes?.results ?? []) as CardRecord[];

  return c.json({
    learnedLineIds: learnedRows.filter((r) => r.learnedAt > 0 && !r.suspended).map((r) => r.lineId),
    suspendedLineIds: learnedRows.filter((r) => Boolean(r.suspended)).map((r) => r.lineId),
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
  const body = await c.req.json().catch(() => null);
  const parsed = completeLineSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid complete-line payload', details: parsed.error.flatten() }, 400);
  }

  const { courseId, chapterIdx, lineId, cards: cardList, reviewedAt } = parsed.data;
  if (!(await courseExists(c.env.DB, courseId))) {
    return c.json({ error: 'Course not found' }, 404);
  }
  const now = Date.now();
  const reviewTs = clampReviewedAt(reviewedAt, now);
  const stmts: D1PreparedStatement[] = [];

  for (const card of cardList) {
    const logId = card.logId ?? crypto.randomUUID();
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
           last_review = excluded.last_review
         WHERE cards.last_review IS NULL OR excluded.last_review >= cards.last_review`,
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

    stmts.push(buildCourseStatsIncrementStmt(c.env.DB, courseId, card.rating, reviewTs, logId));

    stmts.push(
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO review_log (id, card_id, course_id, rating, timestamp, mode)
         VALUES (?, ?, ?, ?, ?, 'learn')`,
      ).bind(logId, card.id, courseId, card.rating, reviewTs),
    );
  }

  stmts.push(
    c.env.DB.prepare(
      `INSERT INTO line_progress (id, course_id, chapter_idx, line_id, learned_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(course_id, line_id) DO UPDATE SET learned_at = excluded.learned_at`,
    ).bind(`${courseId}:${lineId}`, courseId, chapterIdx, lineId, reviewTs),
  );

  for (let i = 0; i < stmts.length; i += 75) {
    await c.env.DB.batch(stmts.slice(i, i + 75));
  }

  return c.json({ ok: true, savedCards: cardList.length });
});

trainingRoutes.post('/suspend-line', async (c) => {
  const body = await c.req.json();
  const parsed = suspendLineSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid suspend payload' }, 400);
  }

  const { courseId, chapterIdx, lineId, suspended } = parsed.data;
  if (!(await courseExists(c.env.DB, courseId))) {
    return c.json({ error: 'Course not found' }, 404);
  }

  const suspendedFlag = suspended ? 1 : 0;
  await c.env.DB.prepare(
    `INSERT INTO line_progress (course_id, line_id, chapter_idx, learned_at, suspended)
     VALUES (?, ?, ?, 0, ?)
     ON CONFLICT(course_id, line_id) DO UPDATE SET
       chapter_idx = excluded.chapter_idx,
       suspended = excluded.suspended`,
  )
    .bind(courseId, lineId, chapterIdx, suspendedFlag)
    .run();

  return c.json({ ok: true });
});

trainingRoutes.post('/mark-known', async (c) => {
  const body = await c.req.json();
  const parsed = markKnownSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid mark-known payload' }, 400);
  }

  const { courseId, chapterIdx, lineId, cards: cardList } = parsed.data;
  if (!(await courseExists(c.env.DB, courseId))) {
    return c.json({ error: 'Course not found' }, 404);
  }

  const now = Date.now();
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO line_progress (course_id, line_id, chapter_idx, learned_at, suspended)
       VALUES (?, ?, ?, ?, 0)
       ON CONFLICT(course_id, line_id) DO UPDATE SET
         chapter_idx = excluded.chapter_idx,
         learned_at = CASE WHEN line_progress.learned_at > 0 THEN line_progress.learned_at ELSE excluded.learned_at END,
         suspended = 0`,
    ).bind(courseId, lineId, chapterIdx, now),
  ];

  for (const card of cardList) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO cards (id, course_id, fen, uci, san, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, last_review)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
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
  }

  for (let i = 0; i < stmts.length; i += 75) {
    await c.env.DB.batch(stmts.slice(i, i + 75));
  }

  return c.json({ ok: true, savedCards: cardList.length });
});

trainingRoutes.post('/game-evidence', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = gameEvidenceSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid game-evidence payload', details: parsed.error.flatten() }, 400);
  }

  const { courseId, card, baseLastReview, event } = parsed.data;
  const existing = await c.env.DB.prepare(
    'SELECT id, last_review AS lastReview FROM cards WHERE course_id = ? AND fen = ? AND uci = ?',
  )
    .bind(courseId, card.fen, card.uci)
    .first<{ id: string; lastReview: number | null }>();

  if (!existing || existing.lastReview !== baseLastReview) {
    return c.json({ error: 'Stale card state', stale: true }, 409);
  }

  const logId = card.logId ?? crypto.randomUUID();
  const reviewTs = event.gameEndTime > 0 ? event.gameEndTime : Date.now();

  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE cards
       SET due = ?, stability = ?, difficulty = ?, elapsed_days = ?, scheduled_days = ?,
           reps = ?, lapses = ?, state = ?, last_review = ?
       WHERE id = ? AND (last_review IS ? OR (? IS NULL AND last_review IS NULL))`,
    ).bind(
      card.due,
      card.stability,
      card.difficulty,
      card.elapsedDays,
      card.scheduledDays,
      card.reps,
      card.lapses,
      card.state,
      card.lastReview,
      existing.id,
      baseLastReview,
      baseLastReview,
    ),
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO game_repertoire_events
         (id, game_id, ply, course_id, chapter_idx, card_id, fen_key, played_uci, expected_uci, outcome, fsrs_applied, game_end_time)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      event.id,
      event.gameId,
      event.ply,
      event.courseId,
      event.chapterIdx,
      event.cardId,
      event.fenKey,
      event.playedUci,
      event.expectedUci,
      event.outcome,
      event.fsrsApplied ? 1 : 0,
      event.gameEndTime,
    ),
    buildCourseStatsIncrementStmt(c.env.DB, courseId, card.rating, reviewTs, logId),
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO review_log (id, card_id, course_id, rating, timestamp, mode)
       VALUES (?, ?, ?, ?, ?, 'review')`,
    ).bind(logId, existing.id, courseId, card.rating, reviewTs),
  ]);

  return c.json({ ok: true, applied: true });
});

trainingRoutes.post('/complete-review', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = completeReviewSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid complete-review payload', details: parsed.error.flatten() }, 400);
  }

  const { courseId, cards: cardList, reviewedAt } = parsed.data;
  if (!(await courseExists(c.env.DB, courseId))) {
    return c.json({ error: 'Course not found' }, 404);
  }
  const now = Date.now();
  const reviewTs = clampReviewedAt(reviewedAt, now);
  const stmts: D1PreparedStatement[] = [];

  for (const card of cardList) {
    const logId = card.logId ?? crypto.randomUUID();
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
           last_review = excluded.last_review
         WHERE cards.last_review IS NULL OR excluded.last_review >= cards.last_review`,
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

    stmts.push(buildCourseStatsIncrementStmt(c.env.DB, courseId, card.rating, reviewTs, logId));

    stmts.push(
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO review_log (id, card_id, course_id, rating, timestamp, mode)
         VALUES (?, ?, ?, ?, ?, 'review')`,
      ).bind(logId, card.id, courseId, card.rating, reviewTs),
    );
  }

  for (let i = 0; i < stmts.length; i += 75) {
    await c.env.DB.batch(stmts.slice(i, i + 75));
  }

  return c.json({ ok: true, savedCards: cardList.length });
});

trainingRoutes.post('/suspend-line', async (c) => {
  const body = await c.req.json();
  const parsed = suspendLineSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid suspend payload' }, 400);
  }

  const { courseId, chapterIdx, lineId, suspended } = parsed.data;
  if (!(await courseExists(c.env.DB, courseId))) {
    return c.json({ error: 'Course not found' }, 404);
  }

  const suspendedFlag = suspended ? 1 : 0;
  await c.env.DB.prepare(
    `INSERT INTO line_progress (course_id, line_id, chapter_idx, learned_at, suspended)
     VALUES (?, ?, ?, 0, ?)
     ON CONFLICT(course_id, line_id) DO UPDATE SET
       chapter_idx = excluded.chapter_idx,
       suspended = excluded.suspended`,
  )
    .bind(courseId, lineId, chapterIdx, suspendedFlag)
    .run();

  return c.json({ ok: true });
});

trainingRoutes.post('/mark-known', async (c) => {
  const body = await c.req.json();
  const parsed = markKnownSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid mark-known payload' }, 400);
  }

  const { courseId, chapterIdx, lineId, cards: cardList } = parsed.data;
  if (!(await courseExists(c.env.DB, courseId))) {
    return c.json({ error: 'Course not found' }, 404);
  }

  const now = Date.now();
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO line_progress (course_id, line_id, chapter_idx, learned_at, suspended)
       VALUES (?, ?, ?, ?, 0)
       ON CONFLICT(course_id, line_id) DO UPDATE SET
         chapter_idx = excluded.chapter_idx,
         learned_at = CASE WHEN line_progress.learned_at > 0 THEN line_progress.learned_at ELSE excluded.learned_at END,
         suspended = 0`,
    ).bind(courseId, lineId, chapterIdx, now),
  ];

  for (const card of cardList) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO cards (id, course_id, fen, uci, san, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, last_review)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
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
  }

  for (let i = 0; i < stmts.length; i += 75) {
    await c.env.DB.batch(stmts.slice(i, i + 75));
  }

  return c.json({ ok: true, savedCards: cardList.length });
});
