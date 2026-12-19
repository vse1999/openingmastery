ALTER TABLE line_progress ADD COLUMN suspended integer NOT NULL DEFAULT 0;
ALTER TABLE courses ADD COLUMN tags_json text NOT NULL DEFAULT '[]';
ALTER TABLE courses ADD COLUMN lichess_study_id text;
CREATE INDEX IF NOT EXISTS line_progress_course_suspended_idx ON line_progress (course_id, suspended);
