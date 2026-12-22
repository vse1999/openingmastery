import { describe, expect, it } from 'vitest';
import { Rating } from '@shared/fsrs';
import { makeCardId, normalizeFenKey } from '@shared/hash';
import type { EnumeratedLine } from '@shared/training';
import type { CardRecord, CourseNode } from '@shared/types';
import {
  clearLastTrainingSession,
  clearPersistedSession,
  computeLineCompletion,
  evaluateWrongMove,
  loadLastTrainingSession,
  loadPersistedSession,
  parsePersistedSession,
  resolvePostLineTransition,
  resolveSessionPosition,
  saveLastTrainingSession,
  savePersistedSession,
  SESSION_TTL_MS,
  type StorageLike,
  type TrainingQueueItem,
} from '@client/hooks/useTrainingSession';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function makeNode(overrides: Partial<CourseNode> & { id: string; fen: string; turn: 'w' | 'b' }): CourseNode {
  return {
    san: '',
    uci: '',
    ply: 0,
    nags: [],
    preComments: [],
    comments: [],
    arrows: [],
    highlights: [],
    tquTags: [],
    isNullMove: false,
    children: [],
    ...overrides,
  };
}

function makeSampleLine(lineId: string): EnumeratedLine {
  const root = makeNode({
    id: `${lineId}-root`,
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    turn: 'w',
    ply: 0,
  });
  const n1 = makeNode({
    id: `${lineId}-n1`,
    san: 'e4',
    uci: 'e2e4',
    fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
    turn: 'b',
    ply: 1,
    comments: ['Controls the center'],
  });
  const n2 = makeNode({
    id: `${lineId}-n2`,
    san: 'e5',
    uci: 'e7e5',
    fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 1 2',
    turn: 'w',
    ply: 2,
  });
  const n3 = makeNode({
    id: `${lineId}-n3`,
    san: 'Nf3',
    uci: 'g1f3',
    fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
    turn: 'b',
    ply: 3,
    comments: ['Attacks e5'],
  });

  return {
    lineId,
    chapterIdx: 0,
    chapterTitle: 'Open Games',
    startFen: root.fen,
    rootNode: root,
    nodes: [n1, n2, n3],
  };
}

function makeQueueItem(
  courseId: string,
  lineId: string,
  startIndex = 0,
): TrainingQueueItem {
  return {
    courseId,
    line: makeSampleLine(lineId),
    effectiveColor: 'white',
    startIndex,
  };
}

describe('evaluateWrongMove (try again once before revealing)', () => {
  const nodeWithComment = {
    uci: 'g1f3',
    san: 'Nf3',
    comments: ['Develops the knight with tempo'],
  };

  it('on 1st mistake (prevMistakes === 0), does not reveal arrow and asks user to try again', () => {
    const res = evaluateWrongMove(0, nodeWithComment);
    expect(res.isFirstMistake).toBe(true);
    expect(res.nextMistakes).toBe(1);
    expect(res.revealArrow).toBeNull();
    expect(res.shouldRecordMissed).toBe(true);
    expect(res.feedback).toEqual({
      kind: 'error',
      text: 'Not quite — try again, or use Hint.',
    });
  });

  it('on 2nd mistake (prevMistakes === 1), reveals green expected arrow and comment', () => {
    const res = evaluateWrongMove(1, nodeWithComment);
    expect(res.isFirstMistake).toBe(false);
    expect(res.nextMistakes).toBe(2);
    expect(res.shouldRecordMissed).toBe(false);
    expect(res.revealArrow).toEqual({
      orig: 'g1',
      dest: 'f3',
      brush: 'green',
    });
    expect(res.feedback).toEqual({
      kind: 'error',
      text: 'Expected Nf3 — Develops the knight with tempo',
    });
  });

  it('on 3rd+ mistake without comments, reveals arrow and expected SAN only', () => {
    const res = evaluateWrongMove(2, { uci: 'e2e4', san: 'e4', comments: [] });
    expect(res.isFirstMistake).toBe(false);
    expect(res.nextMistakes).toBe(3);
    expect(res.shouldRecordMissed).toBe(false);
    expect(res.revealArrow).toEqual({ orig: 'e2', dest: 'e4', brush: 'green' });
    expect(res.feedback).toEqual({ kind: 'error', text: 'Expected e4' });
  });
});

describe('sessionStorage persistence & resume by lineId', () => {
  it('saves, loads, and clears persisted session state', () => {
    const storage = createMemoryStorage();
    const key = 'openingmastery:learn-session';

    savePersistedSession(
      key,
      { courseId: 'c1', lineId: 'line-2', phase: 'recall', stepIdx: 2 },
      storage,
    );

    expect(loadPersistedSession(key, storage)).toEqual({
      courseId: 'c1',
      lineId: 'line-2',
      phase: 'recall',
      stepIdx: 2,
    });

    clearPersistedSession(key, storage);
    expect(loadPersistedSession(key, storage)).toBeNull();
  });

  it('returns null for malformed or invalid persisted payloads', () => {
    expect(parsePersistedSession(null)).toBeNull();
    expect(parsePersistedSession('{not valid json')).toBeNull();
    expect(parsePersistedSession(JSON.stringify({ courseId: 'c1', lineId: 'l1', phase: 'done', stepIdx: 0 }))).toBeNull();
    expect(parsePersistedSession(JSON.stringify({ courseId: 'c1', lineId: 'l1', phase: 'recall', stepIdx: -1 }))).toBeNull();
  });

  it('expires persisted sessions older than 24h TTL and tracks last training session metadata', () => {
    const storage = createMemoryStorage();
    const now = 1_700_000_000_000;
    const stale = JSON.stringify({
      courseId: 'c1',
      lineId: 'l1',
      phase: 'recall',
      stepIdx: 2,
      updatedAt: now - SESSION_TTL_MS - 1000,
    });
    expect(parsePersistedSession(stale, now)).toBeNull();

    const fresh = JSON.stringify({
      courseId: 'c1',
      lineId: 'l1',
      phase: 'recall',
      stepIdx: 2,
      updatedAt: now - 60_000,
    });
    expect(parsePersistedSession(fresh, now)?.updatedAt).toBe(now - 60_000);

    saveLastTrainingSession(
      { mode: 'learn', courseId: 'c2', chapterIdx: 1, queueIdx: 2, queueLength: 5, updatedAt: now },
      storage,
    );
    expect(loadLastTrainingSession(storage, now + 1000)).toEqual({
      mode: 'learn',
      courseId: 'c2',
      chapterIdx: 1,
      queueIdx: 2,
      queueLength: 5,
      updatedAt: now,
    });
    expect(loadLastTrainingSession(storage, now + SESSION_TTL_MS + 1000)).toBeNull();
    clearLastTrainingSession(storage);
    expect(loadLastTrainingSession(storage, now)).toBeNull();
  });

  it('resumes by lineId even when queue shifted after an earlier line was learned', () => {
    const storage = createMemoryStorage();
    const key = 'openingmastery:learn-session';

    // Originally queue was [line-1, line-2, line-3] and user was on line-2 (index 1), recall step 2
    savePersistedSession(
      key,
      { courseId: 'course-1', lineId: 'line-2', phase: 'recall', stepIdx: 2 },
      storage,
    );

    // On reload, line-1 was learned so queue shifted to [line-2, line-3]
    const shiftedQueue = [
      makeQueueItem('course-1', 'line-2'),
      makeQueueItem('course-1', 'line-3'),
    ];

    const persisted = loadPersistedSession(key, storage);
    const resolved = resolveSessionPosition(shiftedQueue, 'learn', persisted);

    expect(resolved).toEqual({
      queueIdx: 0,
      phase: 'recall',
      stepIdx: 2,
      restored: true,
    });
  });

  it('falls back to queue index 0 when persisted lineId is no longer in the queue', () => {
    const queue = [
      makeQueueItem('course-1', 'line-2', 1),
      makeQueueItem('course-1', 'line-3', 0),
    ];

    const resolvedReview = resolveSessionPosition(queue, 'review', {
      courseId: 'course-1',
      lineId: 'line-1',
      phase: 'recall',
      stepIdx: 2,
    });
    expect(resolvedReview).toEqual({
      queueIdx: 0,
      phase: 'recall',
      stepIdx: 1,
      restored: false,
    });

    const resolvedLearn = resolveSessionPosition(queue, 'learn', {
      courseId: 'other-course',
      lineId: 'line-2',
      phase: 'recall',
      stepIdx: 2,
    });
    expect(resolvedLearn).toEqual({
      queueIdx: 0,
      phase: 'show',
      stepIdx: 0,
      restored: false,
    });
  });

  it('forces recall phase in review mode and clamps stepIdx within valid bounds', () => {
    const queue = [makeQueueItem('course-1', 'line-1', 1)];
    const resolved = resolveSessionPosition(queue, 'review', {
      courseId: 'course-1',
      lineId: 'line-1',
      phase: 'show',
      stepIdx: 99,
    });
    // line has 3 nodes, so max valid in-progress recall stepIdx is 2
    expect(resolved).toEqual({
      queueIdx: 0,
      phase: 'recall',
      stepIdx: 2,
      restored: true,
    });
  });

  it('returns done phase for empty queue', () => {
    const resolved = resolveSessionPosition([], 'learn', {
      courseId: 'course-1',
      lineId: 'line-1',
      phase: 'recall',
      stepIdx: 1,
    });
    expect(resolved).toEqual({
      queueIdx: 0,
      phase: 'done',
      stepIdx: 0,
      restored: false,
    });
  });
});

describe('computeLineCompletion (usedHint rating & mode semantics)', () => {
  const now = new Date('2026-01-15T12:00:00.000Z');
  const nowMs = now.getTime();

  it('rates moves with usedHint: true as Hard and usedHint: false as Good in learn mode', () => {
    const item = makeQueueItem('course-1', 'line-1');
    const n1 = item.line.nodes[0]!; // White's 1st move: e4
    const n3 = item.line.nodes[2]!; // White's 2nd move: Nf3

    const result = computeLineCompletion({
      mode: 'learn',
      item,
      cardsMap: new Map(),
      mistakesByNodeId: {},
      elapsedByNodeId: { [n1.id]: 4000, [n3.id]: 4000 },
      usedHintForNode: new Set([n3.id]),
      fastEasyEnabled: false,
      now,
    });

    expect(result.reviewedCount).toBe(2);
    expect(result.firstTryCount).toBe(1);
    expect(result.updatedCards).toHaveLength(2);

    const e4Card = result.updatedCards.find((c) => c.san === 'e4');
    const nf3Card = result.updatedCards.find((c) => c.san === 'Nf3');
    expect(e4Card?.rating).toBe(Rating.Good);
    expect(nf3Card?.rating).toBe(Rating.Hard);
  });

  it('rates mistakes as Again even when usedHint is true', () => {
    const item = makeQueueItem('course-1', 'line-1');
    const n1 = item.line.nodes[0]!;

    const result = computeLineCompletion({
      mode: 'learn',
      item,
      cardsMap: new Map(),
      mistakesByNodeId: { [n1.id]: 1 },
      elapsedByNodeId: { [n1.id]: 1200 },
      usedHintForNode: new Set([n1.id]),
      fastEasyEnabled: true,
      now,
    });

    const e4Card = result.updatedCards.find((c) => c.san === 'e4');
    expect(e4Card?.rating).toBe(Rating.Again);
    expect(result.firstTryCount).toBe(1); // n3 had 0 mistakes and no hint
  });

  it('in review mode, skips non-due cards unless they had mistakes or usedHint, and deduplicates session-reviewed cards', () => {
    const item = makeQueueItem('course-1', 'line-1');
    const root = item.line.rootNode;
    const n1 = item.line.nodes[0]!; // e4
    const n2 = item.line.nodes[1]!; // e5 (opponent)
    const n3 = item.line.nodes[2]!; // Nf3

    const cid1 = makeCardId('course-1', normalizeFenKey(root.fen), n1.uci);
    const cid3 = makeCardId('course-1', normalizeFenKey(n2.fen), n3.uci);

    const futureCard = (id: string, fen: string, uci: string, san: string): CardRecord => ({
      id,
      courseId: 'course-1',
      fen: normalizeFenKey(fen),
      uci,
      san,
      due: nowMs + 86_400_000, // due tomorrow (not due yet)
      stability: 5,
      difficulty: 5,
      elapsedDays: 1,
      scheduledDays: 1,
      reps: 1,
      lapses: 0,
      state: 2,
      lastReview: nowMs - 86_400_000,
    });

    const cardsMap = new Map<string, CardRecord>([
      [cid1, futureCard(cid1, root.fen, n1.uci, n1.san)],
      [cid3, futureCard(cid3, n2.fen, n3.uci, n3.san)],
    ]);

    // Neither card is due, but user used Hint on n3 -> only n3 should be updated as Hard
    const resHintOnly = computeLineCompletion({
      mode: 'review',
      item,
      cardsMap,
      mistakesByNodeId: {},
      elapsedByNodeId: { [n1.id]: 3000, [n3.id]: 3000 },
      usedHintForNode: new Set([n3.id]),
      sessionReviewedCardIds: new Set(),
      fastEasyEnabled: false,
      now,
    });

    expect(resHintOnly.updatedCards).toHaveLength(1);
    expect(resHintOnly.updatedCards[0]!.san).toBe('Nf3');
    expect(resHintOnly.updatedCards[0]!.rating).toBe(Rating.Hard);
    expect(resHintOnly.reviewedCount).toBe(1);
    expect(resHintOnly.firstTryCount).toBe(0);

    // If cid1 IS due, but already in sessionReviewedCardIds, it should be skipped when clean
    cardsMap.set(cid1, { ...cardsMap.get(cid1)!, due: nowMs - 1000 });
    const resDeduped = computeLineCompletion({
      mode: 'review',
      item,
      cardsMap,
      mistakesByNodeId: {},
      elapsedByNodeId: { [n1.id]: 3000, [n3.id]: 3000 },
      usedHintForNode: new Set(),
      sessionReviewedCardIds: new Set([cid1]),
      fastEasyEnabled: false,
      now,
    });

    expect(resDeduped.updatedCards).toHaveLength(0);
    expect(resDeduped.reviewedCount).toBe(0);
  });

  it('in drill mode, tracks stats without producing FSRS card updates', () => {
    const item = makeQueueItem('course-1', 'line-1');
    const n3 = item.line.nodes[2]!;

    const res = computeLineCompletion({
      mode: 'drill',
      item,
      cardsMap: new Map(),
      mistakesByNodeId: {},
      elapsedByNodeId: {},
      usedHintForNode: new Set([n3.id]),
      fastEasyEnabled: false,
      now,
    });

    expect(res.updatedCards).toEqual([]);
    expect(res.reviewedCardIds).toEqual([]);
    expect(res.reviewedCount).toBe(2);
    expect(res.firstTryCount).toBe(1);
  });
});

describe('resolvePostLineTransition (drill replay vs auto-advance)', () => {
  it('pauses on line_complete in drill mode when autoAdvanceDrill is false (default)', () => {
    expect(resolvePostLineTransition('drill', 0, 5)).toBe('line_complete');
    expect(resolvePostLineTransition('drill', 4, 5)).toBe('line_complete');
    expect(resolvePostLineTransition('drill', 0, 1)).toBe('line_complete');
    expect(resolvePostLineTransition('drill', 0, 5, false)).toBe('line_complete');
  });

  it('auto-advances to next or done in drill mode when autoAdvanceDrill is true', () => {
    expect(resolvePostLineTransition('drill', 0, 3, true)).toBe('next');
    expect(resolvePostLineTransition('drill', 2, 3, true)).toBe('done');
  });

  it('auto-advances to next or done in learn and review modes', () => {
    expect(resolvePostLineTransition('learn', 0, 3)).toBe('next');
    expect(resolvePostLineTransition('learn', 2, 3)).toBe('done');
    expect(resolvePostLineTransition('review', 0, 2)).toBe('next');
    expect(resolvePostLineTransition('review', 1, 2)).toBe('done');
  });
});
