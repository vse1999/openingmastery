import { INITIAL_FEN } from 'chessops/fen';
import { resolveChapterColor } from '@shared/colorDetect';
import {
  buildFindTheMovePool,
  extractExercisePuzzle,
  type ExercisePuzzle,
  type FindTheMovePuzzle,
} from '@shared/puzzles';
import {
  buildColorScopedRepertoireIndex,
  computeGameEvidenceCardUpdates,
  scanGameAgainstRepertoire,
  type GameEvidenceCardUpdate,
  type ScanGameInput,
} from '@shared/repertoireScan';
import {
  applyNodeEditsToChapters,
  buildPositionRepertoireMap,
  enumerateChapterLines,
  selectDueLines,
  type DueLineItem,
  type EnumeratedLine,
} from '@shared/training';
import {
  buildMergedCourseTree,
  type MergedCourseTree,
  type MergedNodeMeta,
  type PositionMoveOption,
} from '@shared/mergedTree';
import type {
  CardRecord,
  ChapterData,
  CourseColor,
  CourseIndex,
  CourseNode,
  GameRepertoireEventRecord,
  ReviewStartMode,
} from '@shared/types';

export type SerializedRepertoireMap = Array<[string, string[]]>;

export function serializeRepertoireMap(map: Map<string, Set<string>>): SerializedRepertoireMap {
  const entries: SerializedRepertoireMap = [];
  for (const [fenKey, moves] of map.entries()) {
    entries.push([fenKey, Array.from(moves)]);
  }
  return entries;
}

export function deserializeRepertoireMap(
  entries: SerializedRepertoireMap,
): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const [fenKey, moves] of entries) {
    map.set(fenKey, new Set(moves));
  }
  return map;
}

export interface PrepareLearnCourseInput {
  chapters: ChapterData[];
  nodeEdits: Record<string, string>;
}

export interface PrepareLearnCourseWireResult {
  chapterLines: Array<[number, EnumeratedLine[]]>;
  repertoireEntries: SerializedRepertoireMap;
}

export interface PreparedLearnCourse {
  chapterLines: Map<number, EnumeratedLine[]>;
  repertoireMap: Map<string, Set<string>>;
}

export interface PrepareReviewCourseInput {
  courseId: string;
  courseIndex: CourseIndex;
  chapters: ChapterData[];
  nodeEdits: Record<string, string>;
  cards: CardRecord[];
  dailyReviewLimit: number;
  nowMs: number;
  reviewStartMode: ReviewStartMode;
  leechesOnly?: boolean;
  filterLineIds?: string[];
  drill?: {
    chapterIdx: number;
    nodeId?: string | null;
  };
}

export type QueuedReviewItem = DueLineItem & { courseId: string };

export interface PrepareReviewCourseWireResult {
  courseId: string;
  items: QueuedReviewItem[];
  repertoireEntries: SerializedRepertoireMap;
}

export interface PreparedReviewCourse {
  courseId: string;
  items: QueuedReviewItem[];
  repertoireMap: Map<string, Set<string>>;
}

export interface PreparePuzzlesCourseInput {
  courseId: string;
  courseIndex: CourseIndex;
  chapters: ChapterData[];
  nodeEdits: Record<string, string>;
  lapsesByCardKey: Record<string, number>;
  includeAllChapters?: boolean;
}

export interface PreparePuzzlesCourseWireResult {
  courseId: string;
  exercises: ExercisePuzzle[];
  findPool: FindTheMovePuzzle[];
}

export interface PreparedPuzzlesCourse {
  courseId: string;
  exercises: ExercisePuzzle[];
  findPool: FindTheMovePuzzle[];
}

export interface ScanGamesRepertoireInput {
  courses: CourseIndex[];
  chaptersByCourse: Record<string, ChapterData[]>;
  cards: CardRecord[];
  games: ScanGameInput[];
  fsrsCreditGoodEnabled?: boolean;
  cardFirstLearnedAtEntries?: Array<[string, number]>;
  lastGoodCreditEntries?: Array<[string, number]>;
}

export interface ScanGamesRepertoireResult {
  events: GameRepertoireEventRecord[];
  cardUpdates: GameEvidenceCardUpdate[];
}

export interface BuildMergedCourseInput {
  courseId: string;
  chapters: ChapterData[];
  nodeEdits: Record<string, string>;
  chapterTitles?: Record<number, string>;
}

export interface BuildMergedCourseWireResult {
  root: CourseNode;
  metaEntries: Array<[string, MergedNodeMeta]>;
  movesByFenEntries: Array<[string, PositionMoveOption[]]>;
  includedChapterCount: number;
  skippedExerciseCount: number;
  skippedCustomFenCount: number;
  totalLines: number;
}

export function deserializeMergedCourseTree(wire: BuildMergedCourseWireResult): MergedCourseTree {
  const nodeById = new Map<string, { node: CourseNode; parent: CourseNode | null }>();
  const walk = (node: CourseNode, parent: CourseNode | null) => {
    nodeById.set(node.id, { node, parent });
    for (const child of node.children) {
      walk(child, node);
    }
  };
  walk(wire.root, null);

  return {
    root: wire.root,
    metaByNodeId: new Map(wire.metaEntries),
    nodeById,
    movesByFenKey: new Map(wire.movesByFenEntries),
    includedChapterCount: wire.includedChapterCount,
    skippedExerciseCount: wire.skippedExerciseCount,
    skippedCustomFenCount: wire.skippedCustomFenCount,
    totalLines: wire.totalLines,
  };
}

export type TrainingWorkerRequest =
  | { id: number; type: 'prepareLearnCourse'; payload: PrepareLearnCourseInput }
  | { id: number; type: 'prepareReviewCourse'; payload: PrepareReviewCourseInput }
  | { id: number; type: 'preparePuzzlesCourse'; payload: PreparePuzzlesCourseInput }
  | { id: number; type: 'scanGamesRepertoire'; payload: ScanGamesRepertoireInput }
  | { id: number; type: 'buildMergedCourse'; payload: BuildMergedCourseInput };

export type TrainingWorkerResponse =
  | { id: number; type: 'prepareLearnCourse'; ok: true; result: PrepareLearnCourseWireResult }
  | { id: number; type: 'prepareReviewCourse'; ok: true; result: PrepareReviewCourseWireResult }
  | { id: number; type: 'preparePuzzlesCourse'; ok: true; result: PreparePuzzlesCourseWireResult }
  | { id: number; type: 'scanGamesRepertoire'; ok: true; result: ScanGamesRepertoireResult }
  | { id: number; type: 'buildMergedCourse'; ok: true; result: BuildMergedCourseWireResult }
  | { id: number; ok: false; error: string };

export function runPrepareLearnCourse(
  input: PrepareLearnCourseInput,
): PrepareLearnCourseWireResult {
  const editedChapters = applyNodeEditsToChapters(input.chapters, input.nodeEdits);
  const chapterLines: Array<[number, EnumeratedLine[]]> = [];
  for (const ch of editedChapters) {
    chapterLines.push([ch.idx, enumerateChapterLines(ch)]);
  }
  const repertoireMap = buildPositionRepertoireMap(editedChapters);
  return {
    chapterLines,
    repertoireEntries: serializeRepertoireMap(repertoireMap),
  };
}

export function runPrepareReviewCourse(
  input: PrepareReviewCourseInput,
): PrepareReviewCourseWireResult {
  const editedChapters = applyNodeEditsToChapters(input.chapters, input.nodeEdits);
  const chapterColors: Record<number, CourseColor> = {};
  for (const meta of input.courseIndex.chapters) {
    chapterColors[meta.idx] = resolveChapterColor(
      input.courseIndex.color,
      meta.colorOverride,
      meta.detectedColor,
    );
  }

  const repertoireMap = buildPositionRepertoireMap(editedChapters);
  const items: QueuedReviewItem[] = [];

  if (input.drill) {
    const targetCh = editedChapters.find((c) => c.idx === input.drill!.chapterIdx);
    if (targetCh) {
      const lines = enumerateChapterLines(targetCh);
      const matched =
        input.drill.nodeId && input.drill.nodeId !== targetCh.root.id
          ? lines.filter((l) => l.nodes.some((n) => n.id === input.drill!.nodeId))
          : lines;
      const drillLines = matched.length > 0 ? matched : lines;
      const effColor = chapterColors[targetCh.idx] ?? input.courseIndex.color;
      for (const line of drillLines.slice(0, 5)) {
        items.push({
          courseId: input.courseId,
          line,
          effectiveColor: effColor,
          dueCardIds: [],
          mostOverdueAt: input.nowMs,
          startIndex: 0,
        });
      }
    }
  } else {
    const cardsById = new Map<string, CardRecord>();
    for (const card of input.cards) {
      if (card.courseId !== input.courseId) continue;
      if (input.leechesOnly) {
        if (card.lapses >= 4) {
          cardsById.set(card.id, { ...card, due: 0 });
        }
      } else {
        cardsById.set(card.id, card);
      }
    }
    const due = selectDueLines(
      input.courseId,
      editedChapters,
      chapterColors,
      cardsById,
      input.dailyReviewLimit,
      input.nowMs,
      input.reviewStartMode,
    );
    const allowedLineIds =
      input.filterLineIds && input.filterLineIds.length > 0 ? new Set(input.filterLineIds) : null;
    for (const item of due) {
      if (allowedLineIds && !allowedLineIds.has(item.line.lineId)) continue;
      items.push({ ...item, courseId: input.courseId });
    }
  }

  return {
    courseId: input.courseId,
    items,
    repertoireEntries: serializeRepertoireMap(repertoireMap),
  };
}

export function runPreparePuzzlesCourse(
  input: PreparePuzzlesCourseInput,
): PreparePuzzlesCourseWireResult {
  const editedChapters = applyNodeEditsToChapters(input.chapters, input.nodeEdits);
  const colors: Record<number, CourseColor> = {};
  const exercises: ExercisePuzzle[] = [];
  const autoFirstMoveChapters = new Set<number>();

  const initialFenKey = INITIAL_FEN.split(' ').slice(0, 4).join(' ');
  let standardFenCount = 0;
  for (const meta of input.courseIndex.chapters) {
    if (meta.startFen.split(' ').slice(0, 4).join(' ') === initialFenKey) {
      standardFenCount++;
    }
  }
  const isOpeningRepertoireCourse =
    input.courseIndex.color !== 'both' &&
    input.courseIndex.chapters.length > 0 &&
    standardFenCount / input.courseIndex.chapters.length >= 0.7;

  for (const ch of editedChapters) {
    const meta = input.courseIndex.chapters[ch.idx];
    const effColor = resolveChapterColor(
      input.courseIndex.color,
      meta?.colorOverride,
      meta?.detectedColor,
    );
    colors[ch.idx] = effColor;
    const ex = extractExercisePuzzle(input.courseId, ch, effColor, {
      treatAsExercises: input.courseIndex.treatAsExercises,
      includeAllChapters: input.includeAllChapters,
      exerciseOverride: meta?.exerciseOverride,
      courseFirstMoveAuto: input.courseIndex.puzzleFirstMoveAuto,
      firstMoveAutoOverride: meta?.firstMoveAutoOverride,
      chapterColorOverride: meta?.colorOverride,
      isOpeningRepertoireCourse,
    });
    if (ex) {
      exercises.push(ex);
      if (ex.firstMoveAuto) {
        autoFirstMoveChapters.add(ch.idx);
      }
    }
  }

  const findPool = buildFindTheMovePool(
    input.courseId,
    editedChapters,
    colors,
    input.lapsesByCardKey,
    autoFirstMoveChapters,
  );

  return {
    courseId: input.courseId,
    exercises,
    findPool,
  };
}

export function runScanGamesRepertoire(
  input: ScanGamesRepertoireInput,
): ScanGamesRepertoireResult {
  const index = buildColorScopedRepertoireIndex(input.courses, input.chaptersByCourse);
  const cardsById = new Map<string, CardRecord>();
  for (const card of input.cards) {
    cardsById.set(card.id, card);
  }

  const events: GameRepertoireEventRecord[] = [];
  for (const game of input.games) {
    events.push(...scanGameAgainstRepertoire(game, index, cardsById));
  }

  const cardUpdates = computeGameEvidenceCardUpdates(events, cardsById, {
    fsrsCreditGoodEnabled: input.fsrsCreditGoodEnabled,
    cardFirstLearnedAtById: input.cardFirstLearnedAtEntries
      ? new Map(input.cardFirstLearnedAtEntries)
      : undefined,
    lastGoodCreditByCardId: input.lastGoodCreditEntries
      ? new Map(input.lastGoodCreditEntries)
      : undefined,
  });

  return { events, cardUpdates };
}

export function runBuildMergedCourse(
  input: BuildMergedCourseInput,
): BuildMergedCourseWireResult {
  const tree = buildMergedCourseTree(
    input.courseId,
    input.chapters,
    input.nodeEdits,
    input.chapterTitles,
  );
  return {
    root: tree.root,
    metaEntries: Array.from(tree.metaByNodeId.entries()),
    movesByFenEntries: Array.from(tree.movesByFenKey.entries()),
    includedChapterCount: tree.includedChapterCount,
    skippedExerciseCount: tree.skippedExerciseCount,
    skippedCustomFenCount: tree.skippedCustomFenCount,
    totalLines: tree.totalLines,
  };
}
