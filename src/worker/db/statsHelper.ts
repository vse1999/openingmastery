const MAX_PAST_REVIEW_MS = 30 * 86_400_000;
const MAX_FUTURE_REVIEW_MS = 5 * 60_000;

export function clampReviewedAt(reviewedAt: number | undefined, now: number): number {
  if (reviewedAt === undefined || !Number.isFinite(reviewedAt)) {
    return now;
  }
  const minTs = Math.max(0, now - MAX_PAST_REVIEW_MS);
  const maxTs = now + MAX_FUTURE_REVIEW_MS;
  return Math.min(maxTs, Math.max(minTs, Math.trunc(reviewedAt)));
}

export function buildCourseStatsIncrementStmt(
  d1: D1Database,
  courseId: string,
  rating: number,
  timestamp: number,
  logId: string,
): D1PreparedStatement {
  const isCorrect = rating >= 3 ? 1 : 0;
  return d1
    .prepare(
      `INSERT INTO course_stats (course_id, total_reviews, correct_reviews, updated_at)
       SELECT ?, 1, ?, ?
       WHERE NOT EXISTS (SELECT 1 FROM review_log WHERE id = ?)
       ON CONFLICT(course_id) DO UPDATE SET
         total_reviews = course_stats.total_reviews + 1,
         correct_reviews = course_stats.correct_reviews + excluded.correct_reviews,
         updated_at = MAX(course_stats.updated_at, excluded.updated_at)`,
    )
    .bind(courseId, isCorrect, timestamp, logId);
}
