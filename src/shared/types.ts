export type CourseColor = 'white' | 'black' | 'both';
export type CourseKind = 'user' | 'system';
export const CHAPTER_CHUNK_SIZE = 25;
export const MAX_PGN_BYTES = 8 * 1024 * 1024; // 8 MB
export const SYSTEM_MISTAKES_COURSE_ID = 'sys:my-game-mistakes';
export type ArrowColor = 'green' | 'red' | 'yellow' | 'blue';
export type BoardTheme = 'brown' | 'blue' | 'green' | 'slate';
export type PieceTheme = 'cburnett' | 'merida' | 'alpha' | 'neo';
export type ReviewStartMode = 'start' | 'near-due';
export type TrainingMode = 'learn' | 'review' | 'puzzle';
export type SiteTheme = 'midnight' | 'obsidian' | 'walnut' | 'royal' | 'light';
export type DarkSiteTheme = Exclude<SiteTheme, 'light'>;
export type DesignStyle = 'studio' | 'editorial' | 'console' | 'arena';

export interface BoardArrow {
  orig: string;
  dest: string;
  brush: ArrowColor;
}

export interface BoardHighlight {
  square: string;
  brush: ArrowColor;
}

export interface CourseNode {
  id: string;
  san: string; // empty string '' for root node
  uci: string; // empty string '' for root node, '--' for null move
  fen: string;
  ply: number; // 0 for root
  turn: 'w' | 'b'; // side to move AFTER this node's move (or at root)
  nags: number[];
  preComments: string[];
  comments: string[];
  arrows: BoardArrow[];
  highlights: BoardHighlight[];
  tquTags: string[];
  isNullMove: boolean;
  children: CourseNode[];
}

export interface ChapterMeta {
  idx: number;
  id: string;
  title: string;
  headers: Record<string, string>;
  detectedColor: CourseColor;
  colorOverride: CourseColor | null;
  lineCount: number;
  isExercise: boolean;
  exerciseOverride?: boolean | null;
  firstMoveAutoOverride?: boolean | null;
  startFen: string;
  moveCount: number;
  avgDepth?: number;
}

export interface ChapterData {
  idx: number;
  id: string;
  title: string;
  headers: Record<string, string>;
  detectedColor: CourseColor;
  lineCount: number;
  isExercise: boolean;
  exerciseOverride?: boolean | null;
  firstMoveAutoOverride?: boolean | null;
  startFen: string;
  root: CourseNode;
}

export interface CourseIndex {
  id: string;
  name: string;
  color: CourseColor;
  kind?: CourseKind;
  createdAt: number;
  updatedAt: number;
  chunkSize?: number;
  contentVersion?: number;
  puzzleFirstMoveAuto?: boolean;
  treatAsExercises?: boolean;
  tags?: string[];
  lichessStudyId?: string | null;
  chapters: ChapterMeta[];
}

export interface CourseSummary {
  id: string;
  name: string;
  color: CourseColor;
  kind?: CourseKind;
  chapterCount: number;
  lineCount: number;
  learnedLines: number;
  dueToday: number;
  accuracy: number | null;
  contentVersion?: number;
  puzzleFirstMoveAuto?: boolean;
  treatAsExercises?: boolean;
  tags?: string[];
  lichessStudyId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CardRecord {
  id: string;
  courseId: string;
  fen: string;
  uci: string;
  san: string;
  due: number;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  reps: number;
  lapses: number;
  state: number;
  lastReview: number | null;
}

export interface AppSettings {
  dailyReviewLimit: number;
  newLinesPerDay: number;
  autoPlayDelayMs: number;
  autoPlayKnownPrefix: boolean;
  reviewStartMode: ReviewStartMode;
  fastEasyEnabled: boolean;
  boardTheme: BoardTheme;
  pieceTheme: PieceTheme;
  soundEnabled: boolean;
  showCoordinates: boolean;
  darkMode: boolean;
  siteTheme: SiteTheme;
  designStyle: DesignStyle;
  desiredRetention: number;
  hapticsEnabled: boolean;
  learnMaxDepth: number;
  sparringRatingBucket: number;
}

export const DEFAULT_SETTINGS: AppSettings = {
  dailyReviewLimit: 50,
  newLinesPerDay: 5,
  autoPlayDelayMs: 350,
  autoPlayKnownPrefix: true,
  reviewStartMode: 'start',
  fastEasyEnabled: false,
  boardTheme: 'brown',
  pieceTheme: 'cburnett',
  soundEnabled: true,
  showCoordinates: true,
  darkMode: true,
  siteTheme: 'midnight',
  designStyle: 'studio',
  desiredRetention: 0.9,
  hapticsEnabled: true,
  learnMaxDepth: 0,
  sparringRatingBucket: 1600,
};

export interface HeatmapDay {
  date: string; // YYYY-MM-DD
  count: number;
  accuracy: number | null;
}

export interface ForecastDay {
  date: string; // YYYY-MM-DD
  dueCount: number;
}

export interface DashboardStats {
  dueToday: number;
  reviewsToday: number;
  currentStreak: number;
  overallAccuracy: number | null;
  heatmap: HeatmapDay[];
  forecast?: ForecastDay[];
  leechCount?: number;
  courses: CourseSummary[];
}

export interface ExplorerMoveStat {
  uci: string;
  san: string;
  white: number;
  draws: number;
  black: number;
  averageRating?: number;
}

export interface ExplorerTopGame {
  id: string;
  white: { name: string; rating: number };
  black: { name: string; rating: number };
  winner?: 'white' | 'black' | null;
  year?: number;
}

export interface ExplorerResponse {
  db: 'masters' | 'lichess';
  fen: string;
  white: number;
  draws: number;
  black: number;
  moves: ExplorerMoveStat[];
  topGames?: ExplorerTopGame[];
}

export interface PuzzleStats {
  totalSolved: number;
  accuracy: number | null;
  currentStreak: number;
  lapsesByCardKey: Record<string, number>;
}

export interface BootstrapResponse {
  authenticated: boolean;
  mode: 'bypass' | 'password' | 'access';
  error?: string;
  settings?: AppSettings;
  dashboard?: DashboardStats;
}

export interface CourseBundleResponse {
  index: CourseIndex;
  chunk: ChapterData[] | null;
  chunkIdx: number;
  nodeEdits: Record<string, string>;
}

export type Platform = 'lichess' | 'chesscom';

export type TimeClass =
  | 'ultraBullet'
  | 'bullet'
  | 'blitz'
  | 'rapid'
  | 'classical'
  | 'correspondence';

export interface LinkedAccount {
  id: string;
  platform: Platform;
  username: string;
  lastSyncMs: number | null;
  currentMonthEtag: string | null;
  timeClasses: TimeClass[];
  fsrsCreditGoodEnabled: boolean;
  updatedAt: number;
}

export interface ImportedGameSummary {
  id: string;
  platform: Platform;
  sourceVerified: boolean;
  endTime: number;
  timeClass: string;
  playerColor: 'white' | 'black';
  playerElo: number | null;
  oppElo: number | null;
  result: number;
  expectedScore: number | null;
  eco: string | null;
  r2PgnKey: string | null;
  r2AnalysisKey: string | null;
  analysisVersion: number;
  analysisStatus: 'pending' | 'rep_done' | 'analyzed';
  maxAdvantageCp: number | null;
  minAdvantageCp: number | null;
  createdAt: number;
}

export interface ParsedPlatformGame {
  id: string;
  platform: Platform;
  sourceVerified: boolean;
  endTime: number;
  timeClass: string;
  playerColor: 'white' | 'black';
  playerElo: number | null;
  oppElo: number | null;
  result: number;
  expectedScore: number | null;
  eco: string | null;
  openingName?: string | null;
  pgn: string;
  movesUci: string[];
  url?: string | null;
}

export type RepertoireOutcome = 'correct' | 'alternative' | 'wrong' | 'unstudied' | 'hole';

export interface GameRepertoireEventRecord {
  id: string;
  gameId: string;
  ply: number;
  courseId: string | null;
  chapterIdx: number | null;
  cardId: string | null;
  fenKey: string;
  playedUci: string;
  expectedUci: string | null;
  outcome: RepertoireOutcome;
  fsrsApplied: boolean;
  gameEndTime: number;
  courseName?: string;
  chapterTitle?: string;
  expectedSan?: string;
  playedSan?: string;
  nodeId?: string | null;
}

export interface RepertoireReport {
  lapses: Array<{
    fenKey: string;
    courseId: string;
    chapterIdx: number | null;
    cardId: string | null;
    expectedUci: string | null;
    playedUci: string;
    count: number;
    lastSeen: number;
    sampleGameId: string;
  }>;
  unstudied: Array<{
    fenKey: string;
    courseId: string;
    chapterIdx: number | null;
    expectedUci: string | null;
    count: number;
    lastSeen: number;
    sampleGameId: string;
  }>;
  holes: Array<{
    fenKey: string;
    courseId: string | null;
    chapterIdx: number | null;
    opponentMoveUci: string;
    count: number;
    lastSeen: number;
    sampleGameId: string;
  }>;
  deviationTrend: {
    rolling30dRate: number | null;
    preDrillRate: number | null;
    postDrillRate: number | null;
    totalGames: number;
    series: Array<{ date: string; games: number; deviations: number; rate: number }>;
  };
}

export type PawnStructureId =
  | 'iqp'
  | 'carlsbad'
  | 'hanging_pawns'
  | 'french_chain'
  | 'kid_chain'
  | 'slav'
  | 'maroczy'
  | 'open_sicilian'
  | 'symmetrical'
  | 'benoni'
  | 'other';

export type TacticalTagId =
  | 'hanging_piece'
  | 'fork'
  | 'pin'
  | 'skewer'
  | 'discovered_attack'
  | 'back_rank_mate'
  | 'mate_in_le_3'
  | 'trapped_piece';

export type StructuralTagId =
  | 'uncastled_king_open_center_after_10'
  | 'isolated_pawn_created'
  | 'doubled_pawns_created'
  | 'passed_pawn_allowed';

export type PositionalTagId =
  | 'king_shelter_degradation'
  | 'mobility_collapse'
  | 'pawn_structure_damage'
  | 'outpost_conceded'
  | 'open_file_conceded';

export type MistakeTagId = TacticalTagId | StructuralTagId | PositionalTagId | 'unclassified';

export type GamePhase = 'opening' | 'middlegame' | 'endgame';

export interface Tier0EvalEntry {
  fenKey: string;
  cp: number | null;
  mate: number | null;
  depth: number;
  source: string;
}

export interface PlyEvalRecord {
  ply: number;
  fen: string;
  fenKey: string;
  playedUci: string;
  playedSan?: string;
  moverColor: 'white' | 'black';
  tier: 0 | 1 | 2;
  scoreCp: number | null;
  scoreMate: number | null;
  winPctBefore: number;
  winPctAfter: number;
  winPctDrop: number;
  bestUci?: string;
  bestSan?: string;
  pvUci?: string[];
  pvGapWinPct?: number | null;
  multiPv?: Array<{
    uci: string;
    scoreCp: number | null;
    scoreMate: number | null;
    winPct: number;
    pvUci: string[];
  }>;
}

export interface MistakeEventRecord {
  id: string;
  gameId: string;
  ply: number;
  fenKey: string;
  fen?: string;
  playedUci: string;
  bestUci: string;
  winPctBefore: number;
  winPctAfter: number;
  winPctDrop: number;
  pvGapWinPct: number | null;
  phase: GamePhase;
  pawnStructure: PawnStructureId;
  tagId: MistakeTagId;
  isQuietLoss: boolean;
  isPuzzleEligible: boolean;
  mistakeCardId: string | null;
  userFlaggedWrong: boolean;
  gameEndTime: number;
  pvUci?: string[];
  alternativeUcis?: string[];
}

export interface StyleCategoryStat {
  category: string;
  family: 'color' | 'pawn_structure' | 'phase' | 'choice_node';
  games: number;
  meanExpected: number;
  rawResidual: number;
  shrunkEstimate: number;
  relativeDelta: number;
  posteriorSd: number;
  ciLow: number;
  ciHigh: number;
  probAboveBaseline: number;
  eloEquivalent: number;
  thresholdResidual30Elo: number;
  status: 'strength' | 'weakness' | 'neutral';
}

export interface TagPrecisionStat {
  tagId: MistakeTagId;
  totalShown: number;
  flaggedWrong: number;
  livePrecision: number;
  autoDisabled: boolean;
}

export interface TagRecurrenceStat {
  tagId: MistakeTagId;
  trained: boolean;
  mistakesPer100Eligible: number;
  mistakeCount: number;
  eligiblePositions: number;
}

export interface PlayerProfile {
  computedAt: number;
  gamesCount: number;
  analyzedGamesCount: number;
  overallTrend: {
    pooledResidual: number;
    ciLow: number;
    ciHigh: number;
    eloDelta: number;
    status: 'outperforming' | 'underperforming' | 'on_rating';
  };
  categories: StyleCategoryStat[];
  conversion: {
    advantageCapitalization: { games: number; wins: number; rate: number | null };
    resourcefulness: { games: number; saved: number; rate: number | null };
  };
  topWeaknesses: Array<{
    tagId: MistakeTagId;
    count: number;
    avgWinPctDrop: number;
    recentSampleIds: string[];
    autoDisabled: boolean;
  }>;
  tagPrecision: TagPrecisionStat[];
  tagRecurrence: TagRecurrenceStat[];
}

export interface ChoiceNodeFeature {
  id: string;
  name: string;
  eco: string;
  color: 'white' | 'black';
  branchKey: string;
  movesSan: string;
  sharpness: number;
  drawRate: number;
  oppositeCastlingRate: number;
  queenRetentionMove20: number;
  theoryDepth: number;
  primaryStructures: PawnStructureId[];
  targetStyleVector: {
    tactical: number;
    structural: number;
    endgame: number;
    attack: number;
  };
}

export interface OpeningFeatureGraph {
  version: string;
  studyStatus: 'preregistered-baseline' | 'validated' | 'rejected';
  validated: boolean;
  sampleSize: number;
  populationTauSq: Record<'color' | 'pawn_structure' | 'phase' | 'choice_node', number>;
  nodes: ChoiceNodeFeature[];
}

export interface OpeningRecommendation {
  node: ChoiceNodeFeature;
  matchScore: number;
  theoryFit: number;
  reason: string;
  status: 'recommended' | 'review_switch';
}

export interface CoachClaim {
  tagId: MistakeTagId;
  evidenceIds: string[];
  severity: 'high' | 'medium' | 'low';
  summary: string;
}

export interface CoachReport {
  generatedAt: number;
  provider: 'workers-ai' | 'gemini' | 'template-fallback';
  fallbackReason?: string;
  claims: CoachClaim[];
  remediations: Array<{
    tagId: MistakeTagId;
    title: string;
    lesson: string;
    checklist: string[];
  }>;
}
