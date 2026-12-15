import { Hono } from 'hono';
import type { Env } from '../env';
import type { PuzzleStats } from '@shared/types';
import { puzzleResultSchema } from '@shared/validation';
import { buildCourseStatsIncrementStmt, clampReviewedAt } from '../db/statsHelper';

export const puzzlesRoutes = new Hono<{ Bindings: Env }>();

async function courseExists(d1: D1Database, courseId: string): Promise<boolean> {
  const row = await d1.prepare('SELECT id FROM courses WHERE id = ?').bind(courseId).first();
  return Boolean(row);
}

interface TotalsRow {
  total: number;
  correct: number | null;
}

interface RatingRow {
  rating: number;
}

interface CardLapseRow {
  id: string;
  lapses: number;
}

interface PuzzleFailRow {
  cardId: string | null;
  count: number;
}

function buildPuzzleStatsStatements(d1: D1Database, courseId?: string): D1PreparedStatement[] {
  const totalsStmt = courseId
    ? d1
        .prepare(
          `SELECT count(*) AS total, sum(case when rating >= 3 then 1 else 0 end) AS correct
           FROM review_log
           WHERE mode = 'puzzle' AND course_id = ?`,
        )
        .bind(courseId)
    : d1.prepare(
        `SELECT count(*) AS total, sum(case when rating >= 3 then 1 else 0 end) AS correct
         FROM review_log
         WHERE mode = 'puzzle'`,
      );

  const logsStmt = courseId
    ? d1
        .prepare(
          `SELECT rating FROM review_log
           WHERE mode = 'puzzle' AND course_id = ?
           ORDER BY timestamp DESC
           LIMIT 500`,
        )
        .bind(courseId)
    : d1.prepare(
        `SELECT rating FROM review_log
         WHERE mode = 'puzzle'
         ORDER BY timestamp DESC
         LIMIT 500`,
      );

  const cardRowsStmt = courseId
    ? d1
        .prepare(`SELECT id, lapses FROM cards WHERE course_id = ? AND lapses > 0`)
        .bind(courseId)
    : d1.prepare(`SELECT id, lapses FROM cards WHERE lapses > 0`);

  const puzzleFailStmt = courseId
    ? d1
        .prepare(
          `SELECT card_id AS cardId, count(*) AS count
           FROM review_log
           WHERE mode = 'puzzle' AND rating = 1 AND card_id IS NOT NULL AND course_id = ?
           GROUP BY card_id`,
        )
        .bind(courseId)
    : d1.prepare(
        `SELECT card_id AS cardId, count(*) AS count
         FROM review_log
         WHERE mode = 'puzzle' AND rating = 1 AND card_id IS NOT NULL
         GROUP BY card_id`,
      );

  return [totalsStmt, logsStmt, cardRowsStmt, puzzleFailStmt];
}

function parsePuzzleStatsResults(results: D1Result<unknown>[]): PuzzleStats {
  const totalsRows = (results[0]?.results ?? []) as TotalsRow[];
  const logs = (results[1]?.results ?? []) as RatingRow[];
  const cardRows = (results[2]?.results ?? []) as CardLapseRow[];
  const puzzleFailRows = (results[3]?.results ?? []) as PuzzleFailRow[];

  const totalSolved = Number(totalsRows[0]?.total ?? 0);
  const totalCorrect = Number(totalsRows[0]?.correct ?? 0);

  let streak = 0;
  for (const row of logs) {
    if (Number(row.rating) >= 3) {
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

async function computePuzzleStats(d1: D1Database, courseId?: string): Promise<PuzzleStats> {
  const results = await d1.batch(buildPuzzleStatsStatements(d1, courseId));
  return parsePuzzleStatsResults(results);
}

puzzlesRoutes.get('/stats', async (c) => {
  const courseId = c.req.query('courseId');
  return c.json(await computePuzzleStats(c.env.DB, courseId));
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

  const logId = parsed.data.logId ?? crypto.randomUUID();
  const reviewTs = clampReviewedAt(parsed.data.reviewedAt, Date.now());
  const courseStatsStmt = buildCourseStatsIncrementStmt(
    c.env.DB,
    parsed.data.courseId,
    parsed.data.rating,
    reviewTs,
    logId,
  );
  const insertStmt = c.env.DB.prepare(
    `INSERT OR IGNORE INTO review_log (id, card_id, course_id, rating, timestamp, mode)
     VALUES (?, ?, ?, ?, ?, 'puzzle')`,
  ).bind(
    logId,
    parsed.data.cardId ?? null,
    parsed.data.courseId,
    parsed.data.rating,
    reviewTs,
  );

  if (c.req.query('skipStats') === '1') {
    await c.env.DB.batch([courseStatsStmt, insertStmt]);
    return c.json({ ok: true });
  }

  const statsStmts = buildPuzzleStatsStatements(c.env.DB, parsed.data.statsCourseId);
  const results = await c.env.DB.batch([courseStatsStmt, insertStmt, ...statsStmts]);
  const stats = parsePuzzleStatsResults(results.slice(2));

  return c.json({ ok: true, stats });
});
