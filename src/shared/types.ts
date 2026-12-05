export type CourseColor = 'white' | 'black' | 'both';
export const CHAPTER_CHUNK_SIZE = 25;
export const MAX_PGN_BYTES = 5 * 1024 * 1024; // 5 MB
export type ArrowColor = 'green' | 'red' | 'yellow' | 'blue';
export type BoardTheme = 'brown' | 'blue' | 'green' | 'slate';
export type PieceTheme = 'cburnett' | 'merida' | 'alpha';
export type ReviewStartMode = 'start' | 'near-due';
export type TrainingMode = 'learn' | 'review' | 'puzzle';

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
  startFen: string;
  moveCount: number;
}

export interface ChapterData {
  idx: number;
  id: string;
  title: string;
  headers: Record<string, string>;
  detectedColor: CourseColor;
  lineCount: number;
  isExercise: boolean;
  startFen: string;
  root: CourseNode;
}

export interface CourseIndex {
  id: string;
  name: string;
  color: CourseColor;
  createdAt: number;
  updatedAt: number;
  chunkSize?: number;
  contentVersion?: number;
  chapters: ChapterMeta[];
}

export interface CourseSummary {
  id: string;
  name: string;
  color: CourseColor;
  chapterCount: number;
  lineCount: number;
  learnedLines: number;
  dueToday: number;
  accuracy: number | null;
  contentVersion?: number;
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
};

export interface HeatmapDay {
  date: string; // YYYY-MM-DD
  count: number;
  accuracy: number | null;
}

export interface DashboardStats {
  dueToday: number;
  reviewsToday: number;
  currentStreak: number;
  overallAccuracy: number | null;
  heatmap: HeatmapDay[];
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

export interface ExplorerResponse {
  db: 'masters' | 'lichess';
  fen: string;
  white: number;
  draws: number;
  black: number;
  moves: ExplorerMoveStat[];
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
