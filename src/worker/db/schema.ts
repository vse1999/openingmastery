import { sqliteTable, text, integer, real, index, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const courses = sqliteTable('courses', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  color: text('color').notNull(), // 'white' | 'black' | 'both'
  chapterCount: integer('chapter_count').notNull().default(0),
  lineCount: integer('line_count').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  contentVersion: integer('content_version').notNull().default(1),
  kind: text('kind').notNull().default('user'),
  puzzleFirstMoveAuto: integer('puzzle_first_move_auto', { mode: 'boolean' }).notNull().default(false),
  treatAsExercises: integer('treat_as_exercises', { mode: 'boolean' }).notNull().default(false),
  tagsJson: text('tags_json').notNull().default('[]'),
  lichessStudyId: text('lichess_study_id'),
});

export const chapters = sqliteTable(
  'chapters',
  {
    id: text('id').primaryKey(),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    idx: integer('idx').notNull(),
    title: text('title').notNull(),
    detectedColor: text('detected_color').notNull(), // 'white' | 'black' | 'both'
    colorOverride: text('color_override'), // null | 'white' | 'black' | 'both'
    lineCount: integer('line_count').notNull().default(0),
    isExercise: integer('is_exercise', { mode: 'boolean' }).notNull().default(false),
    exerciseOverride: integer('exercise_override', { mode: 'boolean' }),
    firstMoveAutoOverride: integer('first_move_auto_override', { mode: 'boolean' }),
  },
  (table) => [
    uniqueIndex('chapters_course_idx_unique').on(table.courseId, table.idx),
    index('chapters_course_idx').on(table.courseId),
  ],
);

export const cards = sqliteTable(
  'cards',
  {
    id: text('id').primaryKey(), // hash(courseId + fenKey + uci)
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    fen: text('fen').notNull(), // normalized 4-field FEN
    uci: text('uci').notNull(),
    san: text('san').notNull(),
    due: integer('due').notNull(), // epoch ms
    stability: real('stability').notNull().default(0),
    difficulty: real('difficulty').notNull().default(0),
    elapsedDays: integer('elapsed_days').notNull().default(0),
    scheduledDays: integer('scheduled_days').notNull().default(0),
    reps: integer('reps').notNull().default(0),
    lapses: integer('lapses').notNull().default(0),
    state: integer('state').notNull().default(0), // ts-fsrs State: 0=New, 1=Learning, 2=Review, 3=Relearning
    lastReview: integer('last_review'),
  },
  (table) => [
    uniqueIndex('cards_course_fen_uci_unique').on(table.courseId, table.fen, table.uci),
    index('cards_course_due_idx').on(table.courseId, table.due),
    index('cards_due_course_idx').on(table.due, table.courseId),
  ],
);

export const reviewLog = sqliteTable(
  'review_log',
  {
    id: text('id').primaryKey(),
    cardId: text('card_id'),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    rating: integer('rating').notNull(), // 1=Again, 2=Hard, 3=Good, 4=Easy
    timestamp: integer('timestamp').notNull(), // epoch ms
    mode: text('mode').notNull(), // 'learn' | 'review' | 'puzzle'
  },
  (table) => [
    index('review_log_ts_idx').on(table.timestamp),
    index('review_log_course_mode_idx').on(table.courseId, table.mode),
    index('review_log_course_rating_idx').on(table.courseId, table.rating),
    index('review_log_mode_ts_rating_idx').on(table.mode, table.timestamp, table.rating),
    index('review_log_puzzle_fail_idx').on(table.mode, table.rating, table.courseId, table.cardId),
  ],
);

export const lineProgress = sqliteTable(
  'line_progress',
  {
    id: text('id').primaryKey(),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    chapterIdx: integer('chapter_idx').notNull(),
    lineId: text('line_id').notNull(),
    learnedAt: integer('learned_at').notNull(),
    suspended: integer('suspended', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [
    uniqueIndex('line_progress_course_line_unique').on(table.courseId, table.lineId),
    index('line_progress_course_idx').on(table.courseId),
    index('line_progress_course_suspended_idx').on(table.courseId, table.suspended),
  ],
);

export const nodeEdits = sqliteTable(
  'node_edits',
  {
    id: text('id').primaryKey(),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    chapterIdx: integer('chapter_idx').notNull(),
    nodeId: text('node_id').notNull(),
    comment: text('comment').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('node_edits_course_node_unique').on(table.courseId, table.nodeId),
    index('node_edits_course_chapter_idx').on(table.courseId, table.chapterIdx),
  ],
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const explorerCache = sqliteTable(
  'explorer_cache',
  {
    cacheKey: text('cache_key').primaryKey(),
    data: text('data').notNull(),
    expiresAt: integer('expires_at').notNull(),
  },
  (table) => [index('explorer_cache_expires_idx').on(table.expiresAt)],
);

export const linkedAccounts = sqliteTable('linked_accounts', {
  id: text('id').primaryKey(),
  platform: text('platform').notNull(),
  username: text('username').notNull(),
  lastSyncMs: integer('last_sync_ms'),
  currentMonthEtag: text('current_month_etag'),
  timeClassesJson: text('time_classes_json').notNull().default('["rapid","blitz"]'),
  fsrsCreditGoodEnabled: integer('fsrs_credit_good_enabled', { mode: 'boolean' }).notNull().default(false),
  updatedAt: integer('updated_at').notNull(),
});

export const importedGames = sqliteTable(
  'imported_games',
  {
    id: text('id').primaryKey(),
    platform: text('platform').notNull(),
    sourceVerified: integer('source_verified', { mode: 'boolean' }).notNull().default(false),
    endTime: integer('end_time').notNull(),
    timeClass: text('time_class').notNull(),
    playerColor: text('player_color').notNull(),
    playerElo: integer('player_elo'),
    oppElo: integer('opp_elo'),
    result: real('result').notNull(),
    expectedScore: real('expected_score'),
    eco: text('eco'),
    r2PgnKey: text('r2_pgn_key'),
    r2AnalysisKey: text('r2_analysis_key'),
    analysisVersion: integer('analysis_version').notNull().default(1),
    analysisStatus: text('analysis_status').notNull().default('pending'),
    maxAdvantageCp: integer('max_advantage_cp'),
    minAdvantageCp: integer('min_advantage_cp'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('imported_games_end_time_idx').on(table.endTime),
    index('imported_games_status_end_idx').on(table.analysisStatus, table.endTime),
    index('imported_games_color_eco_idx').on(table.playerColor, table.eco),
  ],
);

export const gameRepertoireEvents = sqliteTable(
  'game_repertoire_events',
  {
    id: text('id').primaryKey(),
    gameId: text('game_id')
      .notNull()
      .references(() => importedGames.id, { onDelete: 'cascade' }),
    ply: integer('ply').notNull(),
    courseId: text('course_id'),
    chapterIdx: integer('chapter_idx'),
    cardId: text('card_id'),
    fenKey: text('fen_key').notNull(),
    playedUci: text('played_uci').notNull(),
    expectedUci: text('expected_uci'),
    outcome: text('outcome').notNull(),
    fsrsApplied: integer('fsrs_applied', { mode: 'boolean' }).notNull().default(false),
    gameEndTime: integer('game_end_time').notNull(),
  },
  (table) => [
    uniqueIndex('game_rep_events_unique').on(table.gameId, table.ply, table.cardId),
    index('game_rep_events_outcome_time_idx').on(table.outcome, table.gameEndTime),
  ],
);

export const mistakeEvents = sqliteTable(
  'mistake_events',
  {
    id: text('id').primaryKey(),
    gameId: text('game_id')
      .notNull()
      .references(() => importedGames.id, { onDelete: 'cascade' }),
    ply: integer('ply').notNull(),
    fenKey: text('fen_key').notNull(),
    playedUci: text('played_uci').notNull(),
    bestUci: text('best_uci').notNull(),
    winPctBefore: real('win_pct_before').notNull(),
    winPctAfter: real('win_pct_after').notNull(),
    winPctDrop: real('win_pct_drop').notNull(),
    pvGapWinPct: real('pv_gap_win_pct'),
    phase: text('phase').notNull(),
    pawnStructure: text('pawn_structure').notNull(),
    tagId: text('tag_id').notNull(),
    isQuietLoss: integer('is_quiet_loss', { mode: 'boolean' }).notNull().default(false),
    isPuzzleEligible: integer('is_puzzle_eligible', { mode: 'boolean' }).notNull().default(false),
    mistakeCardId: text('mistake_card_id'),
    userFlaggedWrong: integer('user_flagged_wrong', { mode: 'boolean' }).notNull().default(false),
    gameEndTime: integer('game_end_time').notNull(),
  },
  (table) => [
    index('mistake_events_tag_time_idx').on(table.tagId, table.gameEndTime),
    index('mistake_events_fen_uci_idx').on(table.fenKey, table.playedUci),
    index('mistake_events_flagged_idx').on(table.userFlaggedWrong),
  ],
);

export const playerProfileSnapshots = sqliteTable('player_profile_snapshots', {
  id: text('id').primaryKey(),
  computedAt: integer('computed_at').notNull(),
  gamesCount: integer('games_count').notNull(),
  profileJson: text('profile_json').notNull(),
  coachReportJson: text('coach_report_json'),
  modelVersion: text('model_version'),
});

export const courseStats = sqliteTable('course_stats', {
  courseId: text('course_id')
    .primaryKey()
    .references(() => courses.id, { onDelete: 'cascade' }),
  totalReviews: integer('total_reviews').notNull().default(0),
  correctReviews: integer('correct_reviews').notNull().default(0),
  updatedAt: integer('updated_at').notNull(),
});

export const authRateLimits = sqliteTable('auth_rate_limits', {
  clientKey: text('client_key').primaryKey(),
  count: integer('count').notNull().default(0),
  windowStart: integer('window_start').notNull(),
  updatedAt: integer('updated_at').notNull(),
});
