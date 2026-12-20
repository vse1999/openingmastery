import { Chess, normalizeMove } from 'chessops/chess';
import { INITIAL_FEN, makeFen, parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { makeUci, parseUci } from 'chessops/util';
import { normalizeCastlingUci } from './analysis';
import { MISTAKE_UNIQUENESS_GAP_WIN_PCT } from './eval';
import { makeCardId, makeNodeId, normalizeFenKey, stableHash } from './hash';
import { cleanCommentText, fixMojibake, isChapterEffectivelyExercise } from './pgn';
import { buildPositionRepertoireMap } from './training';
import {
  SYSTEM_MISTAKES_COURSE_ID,
  type ChapterData,
  type CourseColor,
  type CourseNode,
  type MistakeEventRecord,
  type MistakeTagId,
} from './types';

export interface ExercisePuzzle {
  id: string;
  courseId: string;
  chapterIdx: number;
  chapterTitle: string;
  startFen: string;
  userColor: 'white' | 'black';
  firstMoveAuto: boolean;
  firstMoveAutoSource: 'override' | 'course' | 'inferred' | 'none';
  rootComment: string;
  setupComment: string;
  solutionPath: CourseNode[]; // sequence of nodes starting from root's mainline
  cardId: string;
  alternativeUcisByStep: Record<number, string[]>;
  recurrenceWeight: number;
  tagId?: MistakeTagId;
  mistakeEventId?: string;
}

export interface ExtractExerciseOptions {
  treatAsExercises?: boolean;
  includeAllChapters?: boolean;
  exerciseOverride?: boolean | null;
  courseFirstMoveAuto?: boolean;
  firstMoveAutoOverride?: boolean | null;
  chapterColorOverride?: CourseColor | null;
  isOpeningRepertoireCourse?: boolean;
}

export interface FindTheMovePuzzle {
  id: string;
  courseId: string;
  chapterIdx: number;
  chapterTitle: string;
  nodeId: string;
  positionFen: string;
  expectedUci: string;
  expectedSan: string;
  lastMoveUci: string | null;
  lastMoveSan: string | null;
  alternativeUcis: string[];
  userColor: 'white' | 'black';
  comment: string;
  nags: number[];
  lapses: number;
  weight: number;
  cardId: string;
}

const PLY1_PROMPT_RE =
  /\b(what\s+(do|would|should)\s+you\s+(do|play)|your\s+move|find\s+the\s+(best|winning)|how\s+(do|would|should)\s+(white|black|you)|common\s+mistake|blunder|can\s+(?:his|her|white|black|you)\s+(?:find|avoid|spot|punish|refute))\b/i;
const SIDE_TO_MOVE_RE = /\b(white|black)\s+to\s+(move|play|win|draw)\b/i;

function getOrientationHeader(headers: Record<string, string>): 'white' | 'black' | null {
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === 'orientation') {
      const lower = v.trim().toLowerCase();
      if (lower === 'white' || lower === 'black') return lower;
    }
  }
  return null;
}

function resolveInferredFirstMoveAuto(
  chapter: ChapterData,
  solutionPath: CourseNode[],
  startTurn: 'white' | 'black',
  isCustomFen: boolean,
  effectiveColor: CourseColor,
  chapterColorOverride?: CourseColor | null,
  isOpeningRepertoireCourse?: boolean,
): boolean {
  const ply0 = solutionPath[0];
  const ply1 = solutionPath[1];
  if (!ply0 || !ply1) return false;

  const rawPly0Text = [...ply0.preComments, ...ply0.comments].join(' ');
  if (ply0.tquTags.length > 0) {
    return true;
  }

  const cleanPly0Text = cleanCommentText(rawPly0Text);
  if (cleanPly0Text) {
    if (PLY1_PROMPT_RE.test(cleanPly0Text)) {
      return true;
    }
    const sideMatch = SIDE_TO_MOVE_RE.exec(cleanPly0Text);
    if (sideMatch) {
      const promptedColor = sideMatch[1]!.toLowerCase();
      const ply1TurnColor = ply0.turn === 'w' ? 'white' : 'black';
      if (promptedColor === ply1TurnColor) {
        return true;
      }
    }
  }

  const ply0HasBlunderNag = ply0.nags.includes(2) || ply0.nags.includes(4);
  const ply1HasBlunderNag = ply1.nags.includes(2) || ply1.nags.includes(4);
  if (ply0HasBlunderNag && !ply1HasBlunderNag) {
    return true;
  }

  if (isCustomFen) {
    const orientation = getOrientationHeader(chapter.headers);
    if (orientation && orientation !== startTurn) {
      return true;
    }

    const rootClean = cleanCommentText(
      [...chapter.root.preComments, ...chapter.root.comments].join(' '),
    );
    const rootSideMatch = SIDE_TO_MOVE_RE.exec(rootClean);
    if (rootSideMatch && rootSideMatch[1]!.toLowerCase() !== startTurn) {
      return true;
    }

    if (
      (chapterColorOverride === 'white' || chapterColorOverride === 'black') &&
      chapterColorOverride !== startTurn
    ) {
      return true;
    }

    if (
      isOpeningRepertoireCourse &&
      (effectiveColor === 'white' || effectiveColor === 'black') &&
      effectiveColor !== startTurn
    ) {
      return true;
    }
  }

  return false;
}

const BLUNDER_NAGS = new Set([2, 4, 6]); // ?, ??, ?!

function hasBlunderNag(nags: readonly number[]): boolean {
  return nags.some((n) => BLUNDER_NAGS.has(n));
}

export function extractExercisePuzzle(
  courseId: string,
  chapter: ChapterData,
  effectiveColor: CourseColor,
  options?: ExtractExerciseOptions,
): ExercisePuzzle | null {
  const effectiveIsExercise = options?.includeAllChapters
    ? true
    : (options?.exerciseOverride ??
      (Boolean(options?.treatAsExercises) || isChapterEffectivelyExercise(chapter)));

  if (!effectiveIsExercise || chapter.root.children.length === 0) return null;

  const solutionPath: CourseNode[] = [];
  let curr: CourseNode | undefined = chapter.root.children[0];
  while (curr && !curr.isNullMove) {
    solutionPath.push(curr);
    curr = curr.children[0];
  }
  if (solutionPath.length === 0) return null;

  const startTurn: 'white' | 'black' = chapter.root.turn === 'w' ? 'white' : 'black';
  const isCustomFen =
    chapter.startFen.split(' ').slice(0, 4).join(' ') !==
    INITIAL_FEN.split(' ').slice(0, 4).join(' ');

  let firstMoveAuto = false;
  let firstMoveAutoSource: ExercisePuzzle['firstMoveAutoSource'] = 'none';

  if (solutionPath.length >= 2) {
    if (typeof options?.firstMoveAutoOverride === 'boolean') {
      firstMoveAuto = options.firstMoveAutoOverride;
      firstMoveAutoSource = 'override';
    } else if (options?.courseFirstMoveAuto) {
      firstMoveAuto = true;
      firstMoveAutoSource = 'course';
    } else if (
      resolveInferredFirstMoveAuto(
        chapter,
        solutionPath,
        startTurn,
        isCustomFen,
        effectiveColor,
        options?.chapterColorOverride,
        options?.isOpeningRepertoireCourse,
      )
    ) {
      firstMoveAuto = true;
      firstMoveAutoSource = 'inferred';
    }
  }

  const userColor: 'white' | 'black' = firstMoveAuto
    ? startTurn === 'white'
      ? 'black'
      : 'white'
    : isCustomFen
      ? startTurn
      : effectiveColor === 'both'
        ? startTurn
        : effectiveColor;

  const alternativeUcisByStep: Record<number, string[]> = {};
  for (let i = 0; i < solutionPath.length; i++) {
    const stepNode = solutionPath[i]!;
    const parent = i === 0 ? chapter.root : solutionPath[i - 1]!;
    const expectedNorm = normalizeCastlingUci(parent.fen, stepNode.uci);
    const alts: string[] = [];
    for (const child of parent.children) {
      if (child.isNullMove || !child.uci) continue;
      if (hasBlunderNag(child.nags)) continue;
      const childNorm = normalizeCastlingUci(parent.fen, child.uci);
      if (childNorm !== expectedNorm && !alts.includes(childNorm)) {
        alts.push(childNorm);
      }
    }
    if (alts.length > 0) {
      alternativeUcisByStep[i] = alts;
    }
  }

  const firstUserStep = firstMoveAuto ? solutionPath[1]! : solutionPath[0]!;
  const firstUserParentFen = firstMoveAuto ? solutionPath[0]!.fen : chapter.startFen;
  const cardId =
    chapter.headers.CardId ||
    makeCardId(courseId, normalizeFenKey(firstUserParentFen), firstUserStep.uci);

  const rootComment = cleanCommentText(chapter.root.comments.join(' '));
  const setupComment = firstMoveAuto
    ? cleanCommentText(solutionPath[0]!.comments.join(' '))
    : '';

  const rawRecurrence = chapter.headers.Recurrence
    ? Number(chapter.headers.Recurrence)
    : NaN;
  const recurrenceWeight =
    Number.isFinite(rawRecurrence) && rawRecurrence > 0 ? rawRecurrence : 1;

  const tagId = chapter.headers.MistakeTag
    ? (chapter.headers.MistakeTag as MistakeTagId)
    : undefined;
  const mistakeEventId = chapter.headers.MistakeEventId || undefined;

  return {
    id: `${courseId}:ex:${chapter.idx}`,
    courseId,
    chapterIdx: chapter.idx,
    chapterTitle: fixMojibake(chapter.title),
    startFen: chapter.startFen,
    userColor,
    firstMoveAuto,
    firstMoveAutoSource,
    rootComment,
    setupComment,
    solutionPath,
    cardId,
    alternativeUcisByStep,
    recurrenceWeight,
    ...(tagId !== undefined ? { tagId } : {}),
    ...(mistakeEventId !== undefined ? { mistakeEventId } : {}),
  };
}

const MAX_MISTAKE_PV_PLIES = 6;

function createEmptyCourseNode(
  id: string,
  san: string,
  uci: string,
  fen: string,
  ply: number,
  turn: 'w' | 'b',
): CourseNode {
  return {
    id,
    san,
    uci,
    fen,
    ply,
    turn,
    nags: [],
    preComments: [],
    comments: [],
    arrows: [],
    highlights: [],
    tquTags: [],
    isNullMove: false,
    children: [],
  };
}

/**
 * Builds an exercise `ChapterData` from a classified game mistake.
 * Enforces the F2 uniqueness filter (`pvGapWinPct >= MISTAKE_UNIQUENESS_GAP_WIN_PCT`),
 * validates FEN and PV moves with `chessops`, truncates the forcing line to at most
 * 6 plies, and attaches MultiPV alternatives as sibling variations on `root`.
 */
export function buildMistakePuzzleChapter(
  mistake: MistakeEventRecord,
  chapterIdx: number,
  recurrenceCount = 1,
): ChapterData | null {
  if (
    mistake.pvGapWinPct === null ||
    mistake.pvGapWinPct < MISTAKE_UNIQUENESS_GAP_WIN_PCT ||
    !mistake.isPuzzleEligible ||
    !mistake.fen
  ) {
    return null;
  }

  const setupRes = parseFen(mistake.fen);
  if (setupRes.isErr) return null;
  const posRes = Chess.fromSetup(setupRes.value);
  if (posRes.isErr) return null;

  const rootPos = posRes.value;
  const chapterId = stableHash(
    `${SYSTEM_MISTAKES_COURSE_ID}:ch:${chapterIdx}:${mistake.id}`,
  );
  const rootFen = makeFen(rootPos.toSetup());
  const rootTurn: 'w' | 'b' = rootPos.turn === 'white' ? 'w' : 'b';
  const root = createEmptyCourseNode(
    makeNodeId(chapterId, []),
    '',
    '',
    rootFen,
    0,
    rootTurn,
  );

  const rawPv =
    mistake.pvUci && mistake.pvUci.length > 0
      ? mistake.pvUci.slice(0, MAX_MISTAKE_PV_PLIES)
      : [mistake.bestUci];

  let currPos = rootPos.clone();
  let parentNode = root;
  const mainUciPath: string[] = [];

  for (const rawUci of rawPv) {
    const parsed = parseUci(rawUci);
    if (!parsed) break;
    const normalized = normalizeMove(currPos, parsed);
    if (!currPos.isLegal(normalized)) break;

    const currFen = makeFen(currPos.toSetup());
    const san = makeSan(currPos, normalized);
    const normUci = normalizeCastlingUci(currFen, makeUci(normalized));
    const nextPos = currPos.clone();
    nextPos.play(normalized);

    mainUciPath.push(normUci);
    const nextNode = createEmptyCourseNode(
      makeNodeId(chapterId, mainUciPath),
      san,
      normUci,
      makeFen(nextPos.toSetup()),
      mainUciPath.length,
      nextPos.turn === 'white' ? 'w' : 'b',
    );
    parentNode.children.push(nextNode);
    parentNode = nextNode;
    currPos = nextPos;
  }

  // Ensure at least mistake.bestUci is present if pvUci was empty or invalid
  if (root.children.length === 0) {
    const fallbackParsed = parseUci(mistake.bestUci);
    if (!fallbackParsed) return null;
    const normalized = normalizeMove(rootPos, fallbackParsed);
    if (!rootPos.isLegal(normalized)) return null;

    const san = makeSan(rootPos, normalized);
    const normUci = normalizeCastlingUci(rootFen, makeUci(normalized));
    const nextPos = rootPos.clone();
    nextPos.play(normalized);
    root.children.push(
      createEmptyCourseNode(
        makeNodeId(chapterId, [normUci]),
        san,
        normUci,
        makeFen(nextPos.toSetup()),
        1,
        nextPos.turn === 'white' ? 'w' : 'b',
      ),
    );
  }

  const mainFirstUci = root.children[0]!.uci;
  const seenAlts = new Set<string>([mainFirstUci]);
  for (const altRawUci of mistake.alternativeUcis ?? []) {
    const parsed = parseUci(altRawUci);
    if (!parsed) continue;
    const normalized = normalizeMove(rootPos, parsed);
    if (!rootPos.isLegal(normalized)) continue;

    const normUci = normalizeCastlingUci(rootFen, makeUci(normalized));
    if (seenAlts.has(normUci)) continue;
    seenAlts.add(normUci);

    const san = makeSan(rootPos, normalized);
    const nextPos = rootPos.clone();
    nextPos.play(normalized);
    root.children.push(
      createEmptyCourseNode(
        makeNodeId(chapterId, [normUci]),
        san,
        normUci,
        makeFen(nextPos.toSetup()),
        1,
        nextPos.turn === 'white' ? 'w' : 'b',
      ),
    );
  }

  const cardId =
    mistake.mistakeCardId ??
    makeCardId(SYSTEM_MISTAKES_COURSE_ID, mistake.fenKey, mistake.bestUci);

  return {
    idx: chapterIdx,
    id: chapterId,
    title: `Mistake #${chapterIdx + 1}: ${mistake.tagId.replace(/_/g, ' ')}`,
    headers: {
      SetUp: '1',
      FEN: mistake.fen,
      Recurrence: String(recurrenceCount),
      MistakeTag: mistake.tagId,
      MistakeEventId: mistake.id,
      CardId: cardId,
    },
    detectedColor: rootTurn === 'w' ? 'white' : 'black',
    lineCount: root.children.length,
    isExercise: true,
    startFen: mistake.fen,
    root,
  };
}

/**
 * Selects the next exercise index weighted by `recurrenceWeight + lapses`.
 * Excludes `currentIdx` when more than one exercise is available.
 */
export function pickNextWeightedExerciseIdx(
  exercises: readonly ExercisePuzzle[],
  currentIdx: number,
  lapsesByCardKey: Readonly<Record<string, number>>,
  rng: () => number = Math.random,
): number {
  if (exercises.length <= 1) return 0;

  const currentEx = exercises[currentIdx];
  const excludeIds = currentEx ? new Set([currentEx.id]) : undefined;
  const weightedPool = exercises.map((ex, idx) => ({
    id: ex.id,
    idx,
    weight: ex.recurrenceWeight + (lapsesByCardKey[ex.cardId] ?? 0),
  }));

  const picked = sampleWeightedPuzzle(weightedPool, rng, excludeIds);
  if (!picked) return (currentIdx + 1) % exercises.length;
  return picked.idx;
}

export function computeFindMoveWeight(nags: number[], lapses: number): number {
  let weight = 1.0;
  if (nags.includes(1)) weight += 1.5; // !
  if (nags.includes(3)) weight += 2.5; // !!
  if (nags.includes(5)) weight += 1.0; // !?
  if (lapses > 0) weight += lapses * 1.5;
  return weight;
}

export function buildFindTheMovePool(
  courseId: string,
  chapters: ChapterData[],
  chapterColors: Record<number, CourseColor>,
  lapsesByCardId: Record<string, number>,
  skipRootFirstMoveChapterIdxs?: ReadonlySet<number>,
): FindTheMovePuzzle[] {
  const seenCardIds = new Set<string>();
  const pool: FindTheMovePuzzle[] = [];
  const repertoireMap = buildPositionRepertoireMap(chapters);

  for (const ch of chapters) {
    const color = chapterColors[ch.idx] ?? ch.detectedColor;
    const skipFirstMove = skipRootFirstMoveChapterIdxs?.has(ch.idx) ?? false;

    const walk = (parent: CourseNode) => {
      for (const child of parent.children) {
        if (!child.isNullMove) {
          const isSkippedSetupMove =
            skipFirstMove && parent === ch.root && child === ch.root.children[0];
          const moveTurn: 'white' | 'black' = parent.turn === 'w' ? 'white' : 'black';
          const isUserMove =
            !isSkippedSetupMove &&
            !hasBlunderNag(child.nags) &&
            (color === 'both' || color === moveTurn);

          if (isUserMove) {
            const fenKey = normalizeFenKey(parent.fen);
            const cardId = makeCardId(courseId, fenKey, child.uci);
            if (!seenCardIds.has(cardId)) {
              seenCardIds.add(cardId);
              const lapses = lapsesByCardId[cardId] ?? 0;
              const alternativeUcis = Array.from(repertoireMap.get(fenKey) ?? []).filter(
                (u) => u !== child.uci,
              );
              pool.push({
                id: `${courseId}:ftm:${child.id}`,
                courseId,
                chapterIdx: ch.idx,
                chapterTitle: fixMojibake(ch.title),
                nodeId: child.id,
                positionFen: parent.fen,
                expectedUci: child.uci,
                expectedSan: child.san,
                lastMoveUci: parent.uci.length >= 4 && !parent.isNullMove ? parent.uci : null,
                lastMoveSan: parent.san && !parent.isNullMove ? parent.san : null,
                alternativeUcis,
                userColor: moveTurn,
                comment: cleanCommentText(child.comments.join(' ')),
                nags: child.nags,
                lapses,
                weight: computeFindMoveWeight(child.nags, lapses),
                cardId,
              });
            }
          }
        }
        walk(child);
      }
    };

    walk(ch.root);
  }

  return pool;
}

export function sampleWeightedPuzzle<T extends { id: string; weight: number }>(
  pool: T[],
  rng: () => number = Math.random,
  excludeIds?: Set<string>,
): T | null {
  const candidates =
    excludeIds && excludeIds.size < pool.length
      ? pool.filter((p) => !excludeIds.has(p.id))
      : pool;

  if (candidates.length === 0) return null;

  let totalWeight = 0;
  for (const c of candidates) {
    totalWeight += Math.max(0.01, c.weight);
  }

  let threshold = rng() * totalWeight;
  for (const c of candidates) {
    threshold -= Math.max(0.01, c.weight);
    if (threshold <= 0) return c;
  }

  return candidates[candidates.length - 1] ?? null;
}
