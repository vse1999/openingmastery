import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeCardId, normalizeFenKey } from '@shared/hash';
import { parsePgnCourse } from '@shared/pgn';
import type { CardRecord } from '@shared/types';
import {
  deserializeRepertoireMap,
  runPrepareLearnCourse,
  runPreparePuzzlesCourse,
  runPrepareReviewCourse,
  serializeRepertoireMap,
  type TrainingWorkerRequest,
  type TrainingWorkerResponse,
} from '../src/client/workers/trainingTasks';
import { trainingWorkerClient } from '../src/client/workers/trainingWorkerClient';

const SAMPLE_PGN = `[Event "Opening Course"]
[White "Mainline"]
[Black "Response"]

1. e4 {Main opening move} e5 (1... c5 2. Nf3 d6) 2. Nf3 Nc6 3. Bb5 *

[Event "Exercise: Find the tactic"]
[SetUp "1"]
[FEN "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 2 3"]

3. Ng5 d5 4. exd5 *
`;

describe('Training Web Worker & worker client', () => {
  afterEach(() => {
    trainingWorkerClient.dispose();
    vi.unstubAllGlobals();
  });

  it('prepareLearnCourse applies node edits, enumerates lines, and builds repertoire map', async () => {
    const parsed = parsePgnCourse(SAMPLE_PGN, { courseId: 'c-learn', courseName: 'Learn Test' });
    const firstMoveNode = parsed.chapters[0]!.root.children[0]!;

    const prepared = await trainingWorkerClient.prepareLearnCourse({
      chapters: parsed.chapters,
      nodeEdits: { [firstMoveNode.id]: 'Custom edited comment' },
    });

    const ch0Lines = prepared.chapterLines.get(0) ?? [];
    expect(ch0Lines.length).toBe(2);
    expect(ch0Lines[0]!.nodes[0]!.comments).toEqual(['Custom edited comment']);

    const startFenKey = normalizeFenKey(parsed.chapters[0]!.startFen);
    expect(prepared.repertoireMap.get(startFenKey)?.has('e2e4')).toBe(true);
  });

  it('prepareReviewCourse selects due lines and supports drill mode', async () => {
    const parsed = parsePgnCourse(SAMPLE_PGN, { courseId: 'c-rev', courseName: 'Review Test' });
    const root = parsed.chapters[0]!.root;
    const e4Node = root.children[0]!;
    const fenKey = normalizeFenKey(root.fen);
    const cardId = makeCardId('c-rev', fenKey, e4Node.uci);
    const nowMs = Date.now();

    const dueCard: CardRecord = {
      id: cardId,
      courseId: 'c-rev',
      fen: fenKey,
      uci: e4Node.uci,
      san: e4Node.san,
      due: nowMs - 60_000,
      stability: 2,
      difficulty: 5,
      elapsedDays: 1,
      scheduledDays: 1,
      reps: 1,
      lapses: 0,
      state: 2,
      lastReview: nowMs - 86_400_000,
    };

    const reviewRes = await trainingWorkerClient.prepareReviewCourse({
      courseId: 'c-rev',
      courseIndex: parsed.courseIndex,
      chapters: parsed.chapters,
      nodeEdits: { [e4Node.id]: 'Remember e4!' },
      cards: [dueCard],
      dailyReviewLimit: 10,
      nowMs,
      reviewStartMode: 'start',
    });

    expect(reviewRes.courseId).toBe('c-rev');
    expect(reviewRes.items.length).toBeGreaterThanOrEqual(1);
    expect(reviewRes.items[0]!.dueCardIds).toContain(cardId);
    expect(reviewRes.items[0]!.line.nodes[0]!.comments).toEqual(['Remember e4!']);
    expect(reviewRes.repertoireMap.get(fenKey)?.has('e2e4')).toBe(true);

    // Drill mode targets a specific chapter even without due cards
    const drillRes = await trainingWorkerClient.prepareReviewCourse({
      courseId: 'c-rev',
      courseIndex: parsed.courseIndex,
      chapters: parsed.chapters,
      nodeEdits: {},
      cards: [],
      dailyReviewLimit: 10,
      nowMs,
      reviewStartMode: 'start',
      drill: { chapterIdx: 0 },
    });

    expect(drillRes.items.length).toBe(2);
    expect(drillRes.items[0]!.dueCardIds).toEqual([]);
  });

  it('preparePuzzlesCourse extracts exercises and builds weighted find-the-move pool with lapses', async () => {
    const parsed = parsePgnCourse(SAMPLE_PGN, { courseId: 'c-puz', courseName: 'Puzzles Test' });
    const root = parsed.chapters[0]!.root;
    const e4Node = root.children[0]!;
    const e4CardId = makeCardId('c-puz', normalizeFenKey(root.fen), e4Node.uci);

    const prepared = await trainingWorkerClient.preparePuzzlesCourse({
      courseId: 'c-puz',
      courseIndex: parsed.courseIndex,
      chapters: parsed.chapters,
      nodeEdits: { [e4Node.id]: 'Edited puzzle note' },
      lapsesByCardKey: { [e4CardId]: 3 },
    });

    expect(prepared.courseId).toBe('c-puz');
    expect(prepared.exercises).toHaveLength(1);
    expect(prepared.exercises[0]!.chapterIdx).toBe(1);
    expect(prepared.exercises[0]!.solutionPath[0]!.san).toBe('Ng5');

    const e4Puzzle = prepared.findPool.find((p) => p.cardId === e4CardId);
    expect(e4Puzzle).toBeDefined();
    expect(e4Puzzle!.comment).toBe('Edited puzzle note');
    expect(e4Puzzle!.lapses).toBe(3);
    expect(e4Puzzle!.weight).toBeGreaterThan(1);
  });

  it('serializes and reconstructs Map<string, Set<string>> across a Worker boundary', async () => {
    const original = new Map<string, Set<string>>([
      ['fen-a', new Set(['e2e4', 'd2d4'])],
      ['fen-b', new Set(['g1f3'])],
    ]);
    const serialized = serializeRepertoireMap(original);
    const restored = deserializeRepertoireMap(serialized);
    expect(restored.get('fen-a')).toEqual(new Set(['e2e4', 'd2d4']));
    expect(restored.get('fen-b')).toEqual(new Set(['g1f3']));

    // Verify TrainingWorkerClient round-trips through Worker.postMessage / onmessage
    let postedMessages = 0;
    class MockWorker {
      onmessage: ((ev: MessageEvent<TrainingWorkerResponse>) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;

      postMessage(req: TrainingWorkerRequest) {
        postedMessages++;
        queueMicrotask(() => {
          let resp: TrainingWorkerResponse;
          if (req.type === 'prepareLearnCourse') {
            resp = {
              id: req.id,
              type: 'prepareLearnCourse',
              ok: true,
              result: runPrepareLearnCourse(req.payload),
            };
          } else if (req.type === 'prepareReviewCourse') {
            resp = {
              id: req.id,
              type: 'prepareReviewCourse',
              ok: true,
              result: runPrepareReviewCourse(req.payload),
            };
          } else if (req.type === 'preparePuzzlesCourse') {
            resp = {
              id: req.id,
              type: 'preparePuzzlesCourse',
              ok: true,
              result: runPreparePuzzlesCourse(req.payload),
            };
          } else {
            resp = {
              id: req.id,
              ok: false,
              error: 'Unsupported in mock',
            };
          }
          this.onmessage?.({ data: resp } as MessageEvent<TrainingWorkerResponse>);
        });
      }

      terminate() {
        // no-op
      }
    }

    vi.stubGlobal('Worker', MockWorker);
    const parsed = parsePgnCourse(SAMPLE_PGN, { courseId: 'c-w', courseName: 'Worker Test' });

    const learnRes = await trainingWorkerClient.prepareLearnCourse({
      chapters: parsed.chapters,
      nodeEdits: {},
    });
    expect(postedMessages).toBe(1);
    expect(learnRes.repertoireMap).toBeInstanceOf(Map);
    const startFenKey = normalizeFenKey(parsed.chapters[0]!.startFen);
    expect(learnRes.repertoireMap.get(startFenKey)).toBeInstanceOf(Set);
    expect(learnRes.repertoireMap.get(startFenKey)?.has('e2e4')).toBe(true);
  });
});
