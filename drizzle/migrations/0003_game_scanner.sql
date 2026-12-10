ALTER TABLE courses ADD COLUMN kind TEXT NOT NULL DEFAULT 'user';

CREATE TABLE IF NOT EXISTS linked_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  platform TEXT NOT NULL,
  username TEXT NOT NULL,
  last_sync_ms INTEGER,
  current_month_etag TEXT,
  time_classes_json TEXT NOT NULL DEFAULT '["rapid","blitz"]',
  fsrs_credit_good_enabled INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS imported_games (
  id TEXT PRIMARY KEY NOT NULL,
  platform TEXT NOT NULL,
  source_verified INTEGER NOT NULL DEFAULT 0,
  end_time INTEGER NOT NULL,
  time_class TEXT NOT NULL,
  player_color TEXT NOT NULL,
  player_elo INTEGER,
  opp_elo INTEGER,
  result REAL NOT NULL,
  expected_score REAL,
  eco TEXT,
  r2_pgn_key TEXT,
  r2_analysis_key TEXT,
  analysis_version INTEGER NOT NULL DEFAULT 1,
  analysis_status TEXT NOT NULL DEFAULT 'pending',
  max_advantage_cp INTEGER,
  min_advantage_cp INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS imported_games_end_time_idx ON imported_games (end_time);
CREATE INDEX IF NOT EXISTS imported_games_status_end_idx ON imported_games (analysis_status, end_time);
CREATE INDEX IF NOT EXISTS imported_games_color_eco_idx ON imported_games (player_color, eco);

CREATE TABLE IF NOT EXISTS game_repertoire_events (
  id TEXT PRIMARY KEY NOT NULL,
  game_id TEXT NOT NULL,
  ply INTEGER NOT NULL,
  course_id TEXT,
  chapter_idx INTEGER,
  card_id TEXT,
  fen_key TEXT NOT NULL,
  played_uci TEXT NOT NULL,
  expected_uci TEXT,
  outcome TEXT NOT NULL,
  fsrs_applied INTEGER NOT NULL DEFAULT 0,
  game_end_time INTEGER NOT NULL,
  FOREIGN KEY (game_id) REFERENCES imported_games(id) ON UPDATE NO ACTION ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS game_rep_events_unique ON game_repertoire_events (game_id, ply, card_id);
CREATE INDEX IF NOT EXISTS game_rep_events_outcome_time_idx ON game_repertoire_events (outcome, game_end_time);

CREATE TABLE IF NOT EXISTS mistake_events (
  id TEXT PRIMARY KEY NOT NULL,
  game_id TEXT NOT NULL,
  ply INTEGER NOT NULL,
  fen_key TEXT NOT NULL,
  played_uci TEXT NOT NULL,
  best_uci TEXT NOT NULL,
  win_pct_before REAL NOT NULL,
  win_pct_after REAL NOT NULL,
  win_pct_drop REAL NOT NULL,
  pv_gap_win_pct REAL,
  phase TEXT NOT NULL,
  pawn_structure TEXT NOT NULL,
  tag_id TEXT NOT NULL,
  is_quiet_loss INTEGER NOT NULL DEFAULT 0,
  is_puzzle_eligible INTEGER NOT NULL DEFAULT 0,
  mistake_card_id TEXT,
  user_flagged_wrong INTEGER NOT NULL DEFAULT 0,
  game_end_time INTEGER NOT NULL,
  FOREIGN KEY (game_id) REFERENCES imported_games(id) ON UPDATE NO ACTION ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS mistake_events_tag_time_idx ON mistake_events (tag_id, game_end_time);
CREATE INDEX IF NOT EXISTS mistake_events_fen_uci_idx ON mistake_events (fen_key, played_uci);
CREATE INDEX IF NOT EXISTS mistake_events_flagged_idx ON mistake_events (user_flagged_wrong);

CREATE TABLE IF NOT EXISTS player_profile_snapshots (
  id TEXT PRIMARY KEY NOT NULL,
  computed_at INTEGER NOT NULL,
  games_count INTEGER NOT NULL,
  profile_json TEXT NOT NULL,
  coach_report_json TEXT,
  model_version TEXT
);
