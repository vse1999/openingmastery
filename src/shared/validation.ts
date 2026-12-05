import { z } from 'zod';
import { parseFen } from 'chessops/fen';
import { MAX_PGN_BYTES } from './types';

const validateFenString = (fen: string): boolean => parseFen(fen).isOk;

export const courseColorSchema = z.enum(['white', 'black', 'both']);

export const chapterMetaSchema = z.object({
  idx: z.number().int().min(0),
  id: z.string().min(1),
  title: z.string().min(1).max(300),
  headers: z.record(z.string(), z.string()),
  detectedColor: courseColorSchema,
  colorOverride: courseColorSchema.nullable(),
  lineCount: z.number().int().min(0),
  isExercise: z.boolean(),
  startFen: z.string().min(1),
  moveCount: z.number().int().min(0),
});

export const courseIndexSchema = z.object({
  id: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  name: z.string().min(1).max(200),
  color: courseColorSchema,
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  chunkSize: z.number().int().min(1).max(200).optional(),
  contentVersion: z.number().int().min(1).optional(),
  chapters: z.array(chapterMetaSchema).min(1),
});

export const createCourseSchema = z.object({
  courseIndex: courseIndexSchema,
  rawByteLength: z.number().int().min(1).max(MAX_PGN_BYTES),
});

export const reimportCourseSchema = z.object({
  courseIndex: courseIndexSchema,
  validLineIds: z.array(z.string().min(1)).optional(),
  chunkCount: z.number().int().min(1).optional(),
});

export const updateCourseSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  color: courseColorSchema.optional(),
});

export const updateChapterSchema = z.object({
  title: z.string().min(1).max(300).optional(),
  colorOverride: courseColorSchema.nullable().optional(),
});

export const nodeEditSchema = z.object({
  chapterIdx: z.number().int().min(0),
  comment: z.string().max(10000),
});

export const cardUpdatePayloadSchema = z.object({
  id: z.string().min(1),
  fen: z.string().min(1),
  uci: z.string().min(1),
  san: z.string().min(1),
  due: z.number().int(),
  stability: z.number(),
  difficulty: z.number(),
  elapsedDays: z.number().int().min(0),
  scheduledDays: z.number().int().min(0),
  reps: z.number().int().min(0),
  lapses: z.number().int().min(0),
  state: z.number().int().min(0).max(3),
  lastReview: z.number().int().nullable(),
  rating: z.number().int().min(1).max(4),
  logId: z.string().min(1).max(128).optional(),
});

export const completeLineSchema = z.object({
  courseId: z.string().min(1),
  chapterIdx: z.number().int().min(0),
  lineId: z.string().min(1),
  cards: z.array(cardUpdatePayloadSchema),
});

export const completeReviewSchema = z.object({
  courseId: z.string().min(1),
  cards: z.array(cardUpdatePayloadSchema),
});

export const puzzleResultSchema = z.object({
  courseId: z.string().min(1),
  cardId: z.string().nullable().optional(),
  rating: z.number().int().min(1).max(4),
  statsCourseId: z.string().min(1).optional(),
  logId: z.string().min(1).max(128).optional(),
});

export const settingsSchema = z.object({
  dailyReviewLimit: z.number().int().min(1).max(500),
  newLinesPerDay: z.number().int().min(1).max(100),
  autoPlayDelayMs: z.number().int().min(0).max(3000),
  autoPlayKnownPrefix: z.boolean(),
  reviewStartMode: z.enum(['start', 'near-due']),
  fastEasyEnabled: z.boolean(),
  boardTheme: z.enum(['brown', 'blue', 'green', 'slate']),
  pieceTheme: z.enum(['cburnett', 'merida', 'alpha']),
  soundEnabled: z.boolean(),
  showCoordinates: z.boolean(),
  darkMode: z.boolean(),
});

export const partialSettingsSchema = settingsSchema.partial();

export const explorerQuerySchema = z.object({
  db: z.enum(['masters', 'lichess']),
  fen: z.string().min(10).max(120).refine(validateFenString, 'Invalid FEN'),
});
