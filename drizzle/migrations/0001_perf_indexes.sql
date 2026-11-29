CREATE INDEX IF NOT EXISTS cards_due_course_idx ON cards (due, course_id);
CREATE INDEX IF NOT EXISTS cards_lapses_partial_idx ON cards (course_id, id, lapses) WHERE lapses > 0;
CREATE INDEX IF NOT EXISTS review_log_course_rating_idx ON review_log (course_id, rating);
CREATE INDEX IF NOT EXISTS review_log_mode_ts_rating_idx ON review_log (mode, timestamp, rating);
CREATE INDEX IF NOT EXISTS review_log_puzzle_fail_idx ON review_log (mode, rating, course_id, card_id);
CREATE INDEX IF NOT EXISTS explorer_cache_expires_idx ON explorer_cache (expires_at);
