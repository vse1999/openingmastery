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
  },
  (table) => [
    uniqueIndex('line_progress_course_line_unique').on(table.courseId, table.lineId),
    index('line_progress_course_idx').on(table.courseId),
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
