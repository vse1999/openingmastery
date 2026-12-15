CREATE TABLE IF NOT EXISTS course_stats (
  course_id TEXT PRIMARY KEY NOT NULL,
  total_reviews INTEGER NOT NULL DEFAULT 0,
  correct_reviews INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (course_id) REFERENCES courses(id) ON UPDATE NO ACTION ON DELETE CASCADE
);

INSERT OR REPLACE INTO course_stats (course_id, total_reviews, correct_reviews, updated_at)
SELECT course_id,
       COUNT(*),
       COALESCE(SUM(CASE WHEN rating >= 3 THEN 1 ELSE 0 END), 0),
       COALESCE(MAX(timestamp), 0)
FROM review_log
GROUP BY course_id;

CREATE TABLE IF NOT EXISTS auth_rate_limits (
  client_key TEXT PRIMARY KEY NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS mistake_events_end_time_idx ON mistake_events (game_end_time DESC);
