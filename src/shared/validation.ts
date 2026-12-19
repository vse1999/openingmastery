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
  exerciseOverride: z.boolean().nullable().optional(),
  firstMoveAutoOverride: z.boolean().nullable().optional(),
  startFen: z.string().min(1),
  moveCount: z.number().int().min(0),
  avgDepth: z.number().min(0).optional(),
});

export const courseIndexSchema = z.object({
  id: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  name: z.string().min(1).max(200),
  color: courseColorSchema,
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  chunkSize: z.number().int().min(1).max(200).optional(),
  contentVersion: z.number().int().min(1).optional(),
  puzzleFirstMoveAuto: z.boolean().optional(),
  treatAsExercises: z.boolean().optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
  lichessStudyId: z.string().max(64).nullable().optional(),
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
  puzzleFirstMoveAuto: z.boolean().optional(),
  treatAsExercises: z.boolean().optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
  lichessStudyId: z.string().max(64).nullable().optional(),
});

export const saveChapterTreeSchema = z.object({
  chapter: z.object({
    idx: z.number().int().min(0),
    id: z.string().min(1),
    title: z.string().min(1).max(300),
    headers: z.record(z.string(), z.string()),
    detectedColor: courseColorSchema,
    lineCount: z.number().int().min(0),
    isExercise: z.boolean(),
    exerciseOverride: z.boolean().nullable().optional(),
    firstMoveAutoOverride: z.boolean().nullable().optional(),
    startFen: z.string().min(1),
    root: z.any(),
  }),
});

export const updateChapterSchema = z.object({
  title: z.string().min(1).max(300).optional(),
  colorOverride: courseColorSchema.nullable().optional(),
  exerciseOverride: z.boolean().nullable().optional(),
  firstMoveAutoOverride: z.boolean().nullable().optional(),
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
  reviewedAt: z.number().int().min(0).optional(),
});

export const completeReviewSchema = z.object({
  courseId: z.string().min(1),
  cards: z.array(cardUpdatePayloadSchema),
  reviewedAt: z.number().int().min(0).optional(),
});

export const suspendLineSchema = z.object({
  courseId: z.string().min(1),
  chapterIdx: z.number().int().min(0),
  lineId: z.string().min(1),
  suspended: z.boolean(),
});

export const markKnownSchema = z.object({
  courseId: z.string().min(1),
  chapterIdx: z.number().int().min(0),
  lineId: z.string().min(1),
  cards: z.array(cardUpdatePayloadSchema),
});

export const puzzleResultSchema = z.object({
  courseId: z.string().min(1),
  cardId: z.string().nullable().optional(),
  rating: z.number().int().min(1).max(4),
  statsCourseId: z.string().min(1).optional(),
  logId: z.string().min(1).max(128).optional(),
  reviewedAt: z.number().int().min(0).optional(),
});

export const siteThemeSchema = z.enum(['midnight', 'obsidian', 'walnut', 'royal', 'light']);
export const designStyleSchema = z.enum(['studio', 'editorial', 'console', 'arena']);

export const settingsSchema = z.object({
  dailyReviewLimit: z.number().int().min(1).max(500),
  newLinesPerDay: z.number().int().min(1).max(100),
  autoPlayDelayMs: z.number().int().min(0).max(3000),
  autoPlayKnownPrefix: z.boolean(),
  reviewStartMode: z.enum(['start', 'near-due']),
  fastEasyEnabled: z.boolean(),
  boardTheme: z.enum(['brown', 'blue', 'green', 'slate']),
  pieceTheme: z.enum(['cburnett', 'merida', 'alpha', 'neo']),
  soundEnabled: z.boolean(),
  showCoordinates: z.boolean(),
  darkMode: z.boolean(),
  siteTheme: siteThemeSchema,
  designStyle: designStyleSchema.default('studio'),
  desiredRetention: z.number().min(0.75).max(0.97).default(0.9),
  hapticsEnabled: z.boolean().default(true),
  learnMaxDepth: z.number().int().min(0).max(40).default(0),
  sparringRatingBucket: z.number().int().min(1000).max(2500).default(1600),
});

export const partialSettingsSchema = settingsSchema.partial();

export const explorerQuerySchema = z.object({
  db: z.enum(['masters', 'lichess']),
  fen: z.string().min(10).max(120).refine(validateFenString, 'Invalid FEN'),
  ratings: z
    .string()
    .regex(/^\d+(,\d+)*$/)
    .max(64)
    .optional(),
  speeds: z
    .string()
    .regex(/^[a-zA-Z]+(,[a-zA-Z]+)*$/)
    .max(64)
    .optional(),
  topGames: z.coerce.number().int().min(0).max(4).optional(),
});

export const platformSchema = z.enum(['lichess', 'chesscom']);

export const timeClassSchema = z.enum([
  'ultraBullet',
  'bullet',
  'blitz',
  'rapid',
  'classical',
  'correspondence',
]);

export const saveAccountSchema = z.object({
  platform: platformSchema,
  username: z.string().trim().min(1).max(80),
  timeClasses: z.array(timeClassSchema).min(1).max(6).default(['blitz', 'rapid', 'classical']),
  fsrsCreditGoodEnabled: z.boolean().default(false),
});

export const syncGameItemSchema = z.object({
  id: z.string().min(1).max(120),
  platform: platformSchema,
  sourceVerified: z.boolean().default(true),
  endTime: z.number().int().min(0),
  timeClass: z.string().min(1).max(32),
  playerColor: z.enum(['white', 'black']),
  playerElo: z.number().int().min(100).max(4000).nullable(),
  oppElo: z.number().int().min(100).max(4000).nullable(),
  result: z.number().min(0).max(1),
  expectedScore: z.number().min(0).max(1).nullable(),
  eco: z.string().max(16).nullable(),
  pgn: z.string().min(1),
  movesUci: z.array(z.string()).default([]),
});

export const syncGamesBatchSchema = z.object({
  platform: platformSchema,
  username: z.string().trim().min(1).max(80),
  bundleKey: z.string().min(1).max(240),
  bundleGzipBase64: z.string().min(1),
  lastSyncMs: z.number().int().min(0).nullable().optional(),
  currentMonthEtag: z.string().max(200).nullable().optional(),
  games: z.array(syncGameItemSchema).max(500),
});

export const repertoireOutcomeSchema = z.enum([
  'correct',
  'alternative',
  'wrong',
  'unstudied',
  'hole',
]);

export const gameRepertoireEventInputSchema = z.object({
  id: z.string().min(1).max(160),
  gameId: z.string().min(1).max(120),
  ply: z.number().int().min(0),
  courseId: z.string().min(1).max(128).nullable(),
  chapterIdx: z.number().int().min(0).nullable(),
  cardId: z.string().min(1).max(128).nullable(),
  fenKey: z.string().min(1).max(120),
  playedUci: z.string().min(1).max(10),
  expectedUci: z.string().min(1).max(10).nullable(),
  outcome: repertoireOutcomeSchema,
  fsrsApplied: z.boolean().default(false),
  gameEndTime: z.number().int().min(0),
});

export const gameEvidenceSchema = z.object({
  courseId: z.string().min(1).max(128),
  card: cardUpdatePayloadSchema,
  baseLastReview: z.number().int().nullable(),
  event: gameRepertoireEventInputSchema,
});

export const repertoireEventsBatchSchema = z.object({
  events: z.array(gameRepertoireEventInputSchema).max(500),
});

export const mistakeTagIdSchema = z.enum([
  'hanging_piece',
  'fork',
  'pin',
  'skewer',
  'discovered_attack',
  'back_rank_mate',
  'mate_in_le_3',
  'trapped_piece',
  'uncastled_king_open_center_after_10',
  'isolated_pawn_created',
  'doubled_pawns_created',
  'passed_pawn_allowed',
  'king_shelter_degradation',
  'mobility_collapse',
  'pawn_structure_damage',
  'outpost_conceded',
  'open_file_conceded',
  'unclassified',
]);

export const pawnStructureIdSchema = z.enum([
  'iqp',
  'carlsbad',
  'hanging_pawns',
  'french_chain',
  'kid_chain',
  'slav',
  'maroczy',
  'open_sicilian',
  'symmetrical',
  'benoni',
  'other',
]);

export const gamePhaseSchema = z.enum(['opening', 'middlegame', 'endgame']);

export const mistakeEventInputSchema = z.object({
  id: z.string().min(1).max(160),
  gameId: z.string().min(1).max(120),
  ply: z.number().int().min(0),
  fenKey: z.string().min(1).max(120),
  fen: z.string().min(1).max(140).optional(),
  playedUci: z.string().min(1).max(10),
  bestUci: z.string().min(1).max(10),
  winPctBefore: z.number().min(0).max(100),
  winPctAfter: z.number().min(0).max(100),
  winPctDrop: z.number().min(0).max(100),
  pvGapWinPct: z.number().nullable(),
  phase: gamePhaseSchema,
  pawnStructure: pawnStructureIdSchema,
  tagId: mistakeTagIdSchema,
  isQuietLoss: z.boolean(),
  isPuzzleEligible: z.boolean(),
  mistakeCardId: z.string().max(128).nullable(),
  userFlaggedWrong: z.boolean().default(false),
  gameEndTime: z.number().int().min(0),
  pvUci: z.array(z.string()).optional(),
  alternativeUcis: z.array(z.string()).optional(),
});

export const analysisBatchSchema = z.object({
  batchId: z.string().min(1).max(128),
  bundleGzipBase64: z.string().min(1),
  games: z
    .array(
      z.object({
        gameId: z.string().min(1).max(120),
        analysisVersion: z.number().int().min(1).default(1),
        maxAdvantageCp: z.number().int().nullable(),
        minAdvantageCp: z.number().int().nullable(),
        mistakes: z.array(mistakeEventInputSchema),
      }),
    )
    .min(1)
    .max(50),
});

export const tier2EvalRequestSchema = z.object({
  gameId: z.string().min(1).max(120),
  plies: z.array(z.number().int().min(0)).min(1).max(5),
});

export const syncMistakesCourseSchema = z.object({
  mistakes: z.array(mistakeEventInputSchema).max(500).optional(),
});

export const flagTagSchema = z.object({
  flagged: z.boolean().default(true),
});

export const coachClaimSchema = z.object({
  tagId: mistakeTagIdSchema,
  evidenceIds: z.array(z.string().min(1)).min(1),
  severity: z.enum(['high', 'medium', 'low']),
  summary: z.string().min(1).max(600),
});

export const coachReportPayloadSchema = z.object({
  claims: z.array(coachClaimSchema).max(12),
});

export const coachReportRequestSchema = z.object({
  forceRefresh: z.boolean().optional(),
});
