import { Chess, normalizeMove } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { makeUci, parseUci } from 'chessops/util';
import { normalizeCastlingUci } from './analysis';
import { resolveChapterColor } from './colorDetect';
import { Rating, scheduleCardReview, State } from './fsrs';
import { makeCardId, normalizeFenKey, stableHash } from './hash';
import { checkUserMove, isUserTurn } from './training';
import type {
  CardRecord,
  ChapterData,
  CourseIndex,
  CourseNode,
  GameRepertoireEventRecord,
} from './types';

export const GOOD_CREDIT_COOLDOWN_MS = 86_400_000;

export interface RepertoireEdge {
  courseId: string;
  courseName: string;
  chapterIdx: number;
  chapterTitle: string;
  nodeId: string;
  fenKey: string;
  uci: string;
  rawUci: string;
  san: string;
  cardId: string;
}

export interface ScopedColorRepertoire {
  repertoireMap: Map<string, Set<string>>;
  userEdges: Map<string, RepertoireEdge[]>;
  opponentEdges: Map<string, Set<string>>;
  opponentMeta: Map<string, RepertoireEdge[]>;
}

export interface ColorScopedRepertoireIndex {
  whiteIndex: ScopedColorRepertoire;
  blackIndex: ScopedColorRepertoire;
}

export interface ScanGameInput {
  id: string;
  endTime: number;
  playerColor: 'white' | 'black';
  movesUci: string[];
}

export interface ComputeGameEvidenceOptions {
  fsrsCreditGoodEnabled?: boolean;
  cardFirstLearnedAtById?: Map<string, number>;
  lastGoodCreditByCardId?: Map<string, number>;
}

export interface GameEvidenceCardUpdate {
  cardUpdate: CardRecord & { rating: number; logId: string };
  baseLastReview: number | null;
  event: GameRepertoireEventRecord;
}

function createEmptyScopedRepertoire(): ScopedColorRepertoire {
  return {
    repertoireMap: new Map<string, Set<string>>(),
    userEdges: new Map<string, RepertoireEdge[]>(),
    opponentEdges: new Map<string, Set<string>>(),
    opponentMeta: new Map<string, RepertoireEdge[]>(),
  };
}

function addEdgeToScopedRepertoire(
  target: ScopedColorRepertoire,
  isUserSide: boolean,
  edge: RepertoireEdge,
): void {
  if (isUserSide) {
    let moveSet = target.repertoireMap.get(edge.fenKey);
    if (!moveSet) {
      moveSet = new Set<string>();
      target.repertoireMap.set(edge.fenKey, moveSet);
    }
    moveSet.add(edge.uci);

    let list = target.userEdges.get(edge.fenKey);
    if (!list) {
      list = [];
      target.userEdges.set(edge.fenKey, list);
    }
    if (!list.some((e) => e.courseId === edge.courseId && e.chapterIdx === edge.chapterIdx && e.uci === edge.uci)) {
      list.push(edge);
    }
  } else {
    let oppSet = target.opponentEdges.get(edge.fenKey);
    if (!oppSet) {
      oppSet = new Set<string>();
      target.opponentEdges.set(edge.fenKey, oppSet);
    }
    oppSet.add(edge.uci);

    let metaList = target.opponentMeta.get(edge.fenKey);
    if (!metaList) {
      metaList = [];
      target.opponentMeta.set(edge.fenKey, metaList);
    }
    if (!metaList.some((e) => e.courseId === edge.courseId && e.chapterIdx === edge.chapterIdx && e.uci === edge.uci)) {
      metaList.push(edge);
    }
  }
}

export function buildColorScopedRepertoireIndex(
  courses: CourseIndex[],
  chaptersByCourse: Record<string, ChapterData[]>,
): ColorScopedRepertoireIndex {
  const whiteIndex = createEmptyScopedRepertoire();
  const blackIndex = createEmptyScopedRepertoire();

  for (const course of courses) {
    if (course.kind === 'system') continue;
    const chapters = chaptersByCourse[course.id];
    if (!chapters || chapters.length === 0) continue;

    for (const ch of chapters) {
      if (ch.isExercise) continue;
      const meta = course.chapters.find((m) => m.idx === ch.idx);
      if (meta?.isExercise) continue;

      const effectiveColor = resolveChapterColor(
        course.color,
        meta?.colorOverride,
        meta?.detectedColor ?? ch.detectedColor,
      );

      const walk = (parent: CourseNode) => {
        const fenKey = normalizeFenKey(parent.fen);
        for (const child of parent.children) {
          if (!child.isNullMove) {
            const normUci = normalizeCastlingUci(parent.fen, child.uci);
            const edge: RepertoireEdge = {
              courseId: course.id,
              courseName: course.name,
              chapterIdx: ch.idx,
              chapterTitle: ch.title,
              nodeId: child.id,
              fenKey,
              uci: normUci,
              rawUci: child.uci,
              san: child.san,
              cardId: makeCardId(course.id, fenKey, normUci),
            };

            if (effectiveColor === 'white' || effectiveColor === 'both') {
              addEdgeToScopedRepertoire(
                whiteIndex,
                isUserTurn(parent.turn, 'white'),
                edge,
              );
            }
            if (effectiveColor === 'black' || effectiveColor === 'both') {
              addEdgeToScopedRepertoire(
                blackIndex,
                isUserTurn(parent.turn, 'black'),
                edge,
              );
            }
          }
          walk(child);
        }
      };

      walk(ch.root);
    }
  }

  return { whiteIndex, blackIndex };
}

function findCardForEdge(
  edge: RepertoireEdge,
  cardsById: Map<string, CardRecord>,
): CardRecord | undefined {
  const direct = cardsById.get(edge.cardId);
  if (direct) return direct;
  if (edge.rawUci !== edge.uci) {
    return cardsById.get(makeCardId(edge.courseId, edge.fenKey, edge.rawUci));
  }
  return undefined;
}

export function scanGameAgainstRepertoire(
  game: ScanGameInput,
  index: ColorScopedRepertoireIndex,
  cardsById: Map<string, CardRecord>,
): GameRepertoireEventRecord[] {
  const events: GameRepertoireEventRecord[] = [];
  const colorIndex = game.playerColor === 'white' ? index.whiteIndex : index.blackIndex;

  const pos = Chess.default();

  for (let i = 0; i < game.movesUci.length; i++) {
    const rawUci = game.movesUci[i]!;
    const fen = makeFen(pos.toSetup());
    const fenKey = normalizeFenKey(fen);
    const turn: 'w' | 'b' = pos.turn === 'white' ? 'w' : 'b';
    const userTurn = isUserTurn(turn, game.playerColor);

    const parsed = parseUci(rawUci);
    if (!parsed) break;
    const normalizedMove = normalizeMove(pos, parsed);
    if (!pos.isLegal(normalizedMove)) break;

    const playedUci = normalizeCastlingUci(fen, makeUci(normalizedMove));
    const playedSan = makeSan(pos, normalizedMove);
    const ply = i + 1;

    if (userTurn) {
      const edges = colorIndex.userEdges.get(fenKey);
      if (!edges || edges.length === 0) {
        break;
      }

      const learnedEdges = edges.filter((e) => findCardForEdge(e, cardsById) !== undefined);
      const primaryEdge = learnedEdges[0] ?? edges[0]!;
      const primaryCard = findCardForEdge(primaryEdge, cardsById);
      const moveResult = checkUserMove(
        colorIndex.repertoireMap,
        fen,
        primaryEdge.uci,
        playedUci,
      );

      if (moveResult === 'correct') {
        events.push({
          id: stableHash(`rep-evt:${game.id}:${ply}`),
          gameId: game.id,
          ply,
          courseId: primaryEdge.courseId,
          chapterIdx: primaryEdge.chapterIdx,
          cardId: primaryCard ? primaryCard.id : null,
          fenKey,
          playedUci,
          expectedUci: primaryEdge.uci,
          outcome: primaryCard ? 'correct' : 'unstudied',
          fsrsApplied: false,
          gameEndTime: game.endTime,
          courseName: primaryEdge.courseName,
          chapterTitle: primaryEdge.chapterTitle,
          expectedSan: primaryEdge.san,
          playedSan,
          nodeId: primaryEdge.nodeId,
        });
      } else if (moveResult === 'alternative') {
        const matchedEdge =
          edges.find((e) => e.uci === playedUci && findCardForEdge(e, cardsById) !== undefined) ??
          edges.find((e) => e.uci === playedUci) ??
          primaryEdge;
        const matchedCard = findCardForEdge(matchedEdge, cardsById);
        const hasAnyLearned = learnedEdges.length > 0 || matchedCard !== undefined;

        events.push({
          id: stableHash(`rep-evt:${game.id}:${ply}`),
          gameId: game.id,
          ply,
          courseId: matchedEdge.courseId,
          chapterIdx: matchedEdge.chapterIdx,
          cardId: matchedCard ? matchedCard.id : null,
          fenKey,
          playedUci,
          expectedUci: primaryEdge.uci,
          outcome: hasAnyLearned ? 'alternative' : 'unstudied',
          fsrsApplied: false,
          gameEndTime: game.endTime,
          courseName: matchedEdge.courseName,
          chapterTitle: matchedEdge.chapterTitle,
          expectedSan: primaryEdge.san,
          playedSan,
          nodeId: matchedEdge.nodeId,
        });
      } else {
        // moveResult === 'wrong': first deviation by user
        events.push({
          id: stableHash(`rep-evt:${game.id}:${ply}`),
          gameId: game.id,
          ply,
          courseId: primaryEdge.courseId,
          chapterIdx: primaryEdge.chapterIdx,
          cardId: primaryCard ? primaryCard.id : null,
          fenKey,
          playedUci,
          expectedUci: primaryEdge.uci,
          outcome: primaryCard ? 'wrong' : 'unstudied',
          fsrsApplied: false,
          gameEndTime: game.endTime,
          courseName: primaryEdge.courseName,
          chapterTitle: primaryEdge.chapterTitle,
          expectedSan: primaryEdge.san,
          playedSan,
          nodeId: primaryEdge.nodeId,
        });
        break;
      }
    } else {
      const oppSet = colorIndex.opponentEdges.get(fenKey);
      if (!oppSet || oppSet.size === 0) {
        break;
      }

      if (!oppSet.has(playedUci)) {
        const oppMeta = colorIndex.opponentMeta.get(fenKey)?.[0];
        events.push({
          id: stableHash(`rep-evt:${game.id}:${ply}`),
          gameId: game.id,
          ply,
          courseId: oppMeta?.courseId ?? null,
          chapterIdx: oppMeta?.chapterIdx ?? null,
          cardId: null,
          fenKey,
          playedUci,
          expectedUci: oppMeta?.uci ?? null,
          outcome: 'hole',
          fsrsApplied: false,
          gameEndTime: game.endTime,
          courseName: oppMeta?.courseName,
          chapterTitle: oppMeta?.chapterTitle,
          expectedSan: oppMeta?.san,
          playedSan,
          nodeId: oppMeta?.nodeId ?? null,
        });
        break;
      }
    }

    pos.play(normalizedMove);
  }

  return events;
}

export function computeGameEvidenceCardUpdates(
  events: GameRepertoireEventRecord[],
  cardsById: Map<string, CardRecord>,
  options?: ComputeGameEvidenceOptions,
): GameEvidenceCardUpdate[] {
  const fsrsCreditGoodEnabled = options?.fsrsCreditGoodEnabled === true;
  const cardFirstLearnedAtById = options?.cardFirstLearnedAtById;
  const workingCards = new Map<string, CardRecord>(cardsById);
  const workingLastGood = new Map<string, number>(options?.lastGoodCreditByCardId ?? []);

  const sortedEvents = [...events].sort((a, b) => a.gameEndTime - b.gameEndTime);
  const updates: GameEvidenceCardUpdate[] = [];

  for (const event of sortedEvents) {
    if (!event.cardId) continue;
    const card = workingCards.get(event.cardId);
    if (!card) continue;

    const firstLearnedAt = cardFirstLearnedAtById?.get(card.id) ?? 0;
    const watermark = Math.max(card.lastReview ?? 0, firstLearnedAt);
    if (event.gameEndTime <= watermark) {
      continue;
    }

    let grade: typeof Rating.Again | typeof Rating.Good | null = null;

    if (event.outcome === 'wrong') {
      grade = Rating.Again;
    } else if (event.outcome === 'correct' && fsrsCreditGoodEnabled) {
      if (card.state === State.Review) {
        const elapsedDays =
          card.lastReview !== null
            ? (event.gameEndTime - card.lastReview) / GOOD_CREDIT_COOLDOWN_MS
            : 0;
        const lastGoodAt = workingLastGood.get(card.id);
        const withinCooldown =
          lastGoodAt !== undefined &&
          event.gameEndTime - lastGoodAt < GOOD_CREDIT_COOLDOWN_MS;

        if (elapsedDays >= 0.5 * card.scheduledDays && !withinCooldown) {
          grade = Rating.Good;
        }
      }
    }

    if (grade === null) continue;

    const baseLastReview = card.lastReview;
    const { updatedCard, rating } = scheduleCardReview(
      card,
      {
        id: card.id,
        courseId: card.courseId,
        fen: card.fen,
        uci: card.uci,
        san: card.san,
      },
      grade,
      new Date(event.gameEndTime),
    );

    workingCards.set(card.id, updatedCard);
    if (grade === Rating.Good) {
      workingLastGood.set(card.id, event.gameEndTime);
    }

    updates.push({
      cardUpdate: {
        ...updatedCard,
        rating,
        logId: stableHash(`ge:${event.id}:${card.id}`),
      },
      baseLastReview,
      event: {
        ...event,
        fsrsApplied: true,
      },
    });
  }

  return updates;
}
