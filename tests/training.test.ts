import { describe, it, expect } from 'vitest';
import {
  findNearestCourseNodeId,
  isScratchNodeId,
  normalizeCastlingUci,
  playAnalysisMove,
} from '../src/shared/analysis';
import { makeCardId, normalizeFenKey, canonicalizeFenKey } from '../src/shared/hash';
import { parsePgnCourse } from '../src/shared/pgn';
import { Rating, rateCardAttempt, scheduleCardReview } from '../src/shared/fsrs';
import {
  applyNodeEditsToChapters,
  buildPositionRepertoireMap,
  checkUserMove,
  computeReviewStartIndex,
  enumerateChapterLines,
  extractUserMovesForLine,
  getNodeComment,
  pickBestOpponentBranch,
  selectDueLines,
  truncateLinesToDepth,
} from '../src/shared/training';
import type { CardRecord, ChapterData, CourseNode } from '../src/shared/types';

describe('Training & FSRS logic', () => {
  it('merges transpositions into identical card keys by normalizing FEN', () => {
    const pgn = `
[Event "Transposition"]
1. d4 Nf6 2. c4 e6 3. Nc3 (1. c4 e6 2. Nc3 Nf6 3. d4) *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c1' });
    const ch = res.chapters[0]!;
    // After 1. d4 Nf6 2. c4 e6 vs 1. c4 e6 2. Nc3 Nf6 3. d4, check normalized FEN keys
    const fenA = normalizeFenKey('rnbqkb1r/pppp1ppp/4pn2/8/2PP4/8/PP2PPPP/RNBQKBNR w KQkq - 0 3');
    const fenB = normalizeFenKey('rnbqkb1r/pppp1ppp/4pn2/8/2PP4/8/PP2PPPP/RNBQKBNR w KQkq - 2 5');
    expect(fenA).toBe(fenB);
    expect(makeCardId('c1', fenA, 'b1c3')).toBe(makeCardId('c1', fenB, 'b1c3'));
    expect(ch.lineCount).toBe(1);
  });

  it('enumerates all lines including sidelines', () => {
    const pgn = `
[Event "Lines"]
1. e4 e5 (1... c5 2. Nf3 d6 (2... Nc6 3. Bb5)) 2. Nf3 Nc6 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c1' });
    const lines = enumerateChapterLines(res.chapters[0]!);
    expect(lines.length).toBe(3);
    expect(lines.map((l) => l.nodes.map((n) => n.san).join(' '))).toEqual([
      'e4 e5 Nf3 Nc6',
      'e4 c5 Nf3 d6',
      'e4 c5 Nf3 Nc6 Bb5',
    ]);
  });

  it('selects due lines ordered by most overdue and picks opponent branch with most due cards', () => {
    const pgn = `
[Event "Branching"]
1. e4 e5 (1... c5 2. Nf3 d6 3. d4) 2. Nf3 Nc6 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c1' });
    const ch = res.chapters[0]!;
    const lines = enumerateChapterLines(ch);
    const c5Line = lines[1]!;
    const e5Line = lines[0]!;

    const c5Steps = extractUserMovesForLine('c1', c5Line, 'white');
    const e5Steps = extractUserMovesForLine('c1', e5Line, 'white');

    const now = 1_000_000_000;
    const cardsById = new Map<string, CardRecord>();

    // Make two cards due in c5Line, one more overdue than e5Line
    const d4Step = c5Steps[2]!; // 3. d4
    const nf3C5Step = c5Steps[1]!; // 2. Nf3
    const nf3E5Step = e5Steps[1]!; // 2. Nf3

    cardsById.set(d4Step.cardId, {
      id: d4Step.cardId,
      courseId: 'c1',
      fen: d4Step.fenKey,
      uci: d4Step.uci,
      san: d4Step.san,
      due: now - 5000,
      stability: 1,
      difficulty: 5,
      elapsedDays: 1,
      scheduledDays: 1,
      reps: 1,
      lapses: 0,
      state: 2,
      lastReview: now - 10000,
    });
    cardsById.set(nf3C5Step.cardId, {
      id: nf3C5Step.cardId,
      courseId: 'c1',
      fen: nf3C5Step.fenKey,
      uci: nf3C5Step.uci,
      san: nf3C5Step.san,
      due: now - 2000,
      stability: 1,
      difficulty: 5,
      elapsedDays: 1,
      scheduledDays: 1,
      reps: 1,
      lapses: 0,
      state: 2,
      lastReview: now - 10000,
    });
    cardsById.set(nf3E5Step.cardId, {
      id: nf3E5Step.cardId,
      courseId: 'c1',
      fen: nf3E5Step.fenKey,
      uci: nf3E5Step.uci,
      san: nf3E5Step.san,
      due: now - 1000,
      stability: 1,
      difficulty: 5,
      elapsedDays: 1,
      scheduledDays: 1,
      reps: 1,
      lapses: 0,
      state: 2,
      lastReview: now - 10000,
    });

    const queue = selectDueLines('c1', [ch], { 0: 'white' }, cardsById, 10, now, 'start');
    expect(queue.length).toBe(2);
    expect(queue[0]!.line.lineId).toBe(c5Line.lineId);

    // Opponent branch selection after 1. e4 should pick 1... c5 (2 due cards vs 1)
    const e4Node = ch.root.children[0]!;
    const dueIds = new Set(cardsById.keys());
    const chosen = pickBestOpponentBranch('c1', e4Node, 'white', dueIds);
    expect(chosen?.san).toBe('c5');

    // Near-due start index
    const startIdx = computeReviewStartIndex('c1', c5Line, 'white', new Set([d4Step.cardId]), 'near-due');
    expect(startIdx).toBe(0); // line is 5 plies long, 4 - 6 clamped to 0
  });

  it('detects alternative repertoire moves without penalty and computes FSRS ratings', () => {
    const pgn = `
[Event "Both Colors"]
1. e4 e5 2. Nf3 Nc6 (2... Nf6 3. Nxe5) *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c1' });
    const repMap = buildPositionRepertoireMap(res.chapters);
    const nf3Node = res.chapters[0]!.root.children[0]!.children[0]!.children[0]!;

    expect(checkUserMove(repMap, nf3Node.fen, 'b8c6', 'b8c6')).toBe('correct');
    expect(checkUserMove(repMap, nf3Node.fen, 'b8c6', 'g8f6')).toBe('alternative');
    expect(checkUserMove(repMap, nf3Node.fen, 'b8c6', 'a7a6')).toBe('wrong');

    expect(rateCardAttempt({ mistakes: 1, usedHint: false, elapsedMs: 1000, fastEasyEnabled: true })).toBe(
      Rating.Again,
    );
    expect(rateCardAttempt({ mistakes: 0, usedHint: true, elapsedMs: 1000, fastEasyEnabled: true })).toBe(
      Rating.Hard,
    );
    expect(rateCardAttempt({ mistakes: 0, usedHint: false, elapsedMs: 1200, fastEasyEnabled: true })).toBe(
      Rating.Easy,
    );
    expect(rateCardAttempt({ mistakes: 0, usedHint: false, elapsedMs: 5000, fastEasyEnabled: true })).toBe(
      Rating.Good,
    );

    const scheduled = scheduleCardReview(
      null,
      { id: 'c1:x', courseId: 'c1', fen: 'x', uci: 'e2e4', san: 'e4' },
      Rating.Good,
      new Date('2026-01-01T00:00:00Z'),
    );
    expect(scheduled.updatedCard.reps).toBe(1);
    expect(scheduled.updatedCard.due).toBeGreaterThan(new Date('2026-01-01T00:00:00Z').getTime());
  });

  it('overlays node_edits without mutating original chapters and handles comment deletion', () => {
    const pgn = `
[Event "Edits"]
1. e4 { Original note } e5 { Black reply } *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c1' });
    const e4Node = res.chapters[0]!.root.children[0]!;
    const e5Node = e4Node.children[0]!;

    const edits = {
      [e4Node.id]: 'Updated personal note',
      [e5Node.id]: '   ',
    };

    const overlaid = applyNodeEditsToChapters(res.chapters, edits);
    const overlaidE4 = overlaid[0]!.root.children[0]!;
    const overlaidE5 = overlaidE4.children[0]!;

    expect(overlaidE4.comments).toEqual(['Updated personal note']);
    expect(overlaidE5.comments).toEqual([]);
    expect(getNodeComment(overlaidE4)).toBe('Updated personal note');
    expect(getNodeComment(e4Node, edits)).toBe('Updated personal note');
    // Original chapter node must remain untouched
    expect(e4Node.comments).toEqual(['Original note']);
    expect(e5Node.comments).toEqual(['Black reply']);
  });

  it('deduplicates sibling lines sharing the same due root card in selectDueLines', () => {
    const pgn = `
[Event "Shared Prefix"]
1. e4 e5 (1... c5 2. Nf3) (1... e6 2. d4) (1... c6 2. d4) 2. Nf3 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c1' });
    const ch = res.chapters[0]!;
    const lines = enumerateChapterLines(ch);
    expect(lines.length).toBe(4);

    const e4Step = extractUserMovesForLine('c1', lines[0]!, 'white')[0]!;
    const now = 1_000_000_000;
    const cardsById = new Map<string, CardRecord>([
      [
        e4Step.cardId,
        {
          id: e4Step.cardId,
          courseId: 'c1',
          fen: e4Step.fenKey,
          uci: e4Step.uci,
          san: e4Step.san,
          due: now - 1000,
          stability: 1,
          difficulty: 5,
          elapsedDays: 1,
          scheduledDays: 1,
          reps: 1,
          lapses: 0,
          state: 2,
          lastReview: now - 5000,
        },
      ],
    ]);

    const queue = selectDueLines('c1', [ch], { 0: 'white' }, cardsById, 10, now, 'start');
    expect(queue.length).toBe(1);
    expect(queue[0]!.dueCardIds).toEqual([e4Step.cardId]);
  });

  it('supports exploratory scratch sub-variations without mutating the course tree', () => {
    const pgn = `
[Event "Analysis"]
1. e4 e5 2. Nf3 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c1' });
    const origRoot = res.chapters[0]!.root;
    const e4Node = origRoot.children[0]!;
    const e5Node = e4Node.children[0]!;

    // Playing existing repertoire move reuses existing node without cloning
    const existing = playAnalysisMove(origRoot, origRoot.id, 'e2e4');
    expect(existing).not.toBeNull();
    expect(existing!.created).toBe(false);
    expect(existing!.nextNodeId).toBe(e4Node.id);
    expect(existing!.root).toBe(origRoot);

    // Playing novel legal move after 1. e4 e5 creates a scratch variation
    const branch1 = playAnalysisMove(origRoot, e5Node.id, 'f1c4');
    expect(branch1).not.toBeNull();
    expect(branch1!.created).toBe(true);
    expect(branch1!.san).toBe('Bc4');
    expect(isScratchNodeId(branch1!.nextNodeId)).toBe(true);
    expect(origRoot.children[0]!.children[0]!.children.length).toBe(1); // original untouched

    // Playing a second nested scratch move
    const branch2 = playAnalysisMove(branch1!.root, branch1!.nextNodeId, 'g8f6');
    expect(branch2).not.toBeNull();
    expect(branch2!.created).toBe(true);
    expect(branch2!.san).toBe('Nf6');

    // Nearest course node from deep scratch variation is 1... e5
    expect(findNearestCourseNodeId(branch2!.root, branch2!.nextNodeId)).toBe(e5Node.id);

    // Illegal move returns null
    expect(playAnalysisMove(branch2!.root, branch2!.nextNodeId, 'e1e8')).toBeNull();
  });

  it('normalizes king-destination castling UCIs (e1g1 -> e1h1) in checkUserMove and playAnalysisMove', () => {
    const pgn = `
[Event "Castling"]
1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. O-O Nf6 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c1' });
    const root = res.chapters[0]!.root;
    const bc5Node =
      root.children[0]!.children[0]!.children[0]!.children[0]!.children[0]!.children[0]!;
    const ooNode = bc5Node.children[0]!;
    expect(ooNode.san).toBe('O-O');
    expect(ooNode.uci).toBe('e1h1');

    expect(normalizeCastlingUci(bc5Node.fen, 'e1g1')).toBe('e1h1');
    expect(normalizeCastlingUci(bc5Node.fen, 'e1h1')).toBe('e1h1');
    expect(normalizeCastlingUci(bc5Node.fen, 'e1e2')).toBe('e1e2');

    const repMap = buildPositionRepertoireMap(res.chapters);
    expect(checkUserMove(repMap, bc5Node.fen, ooNode.uci, 'e1g1')).toBe('correct');

    const played = playAnalysisMove(root, bc5Node.id, 'e1g1');
    expect(played).not.toBeNull();
    expect(played!.created).toBe(false);
    expect(played!.nextNodeId).toBe(ooNode.id);
    expect(played!.san).toBe('O-O');
  });

  it('never returns negative elapsedDays from scheduleCardReview when now < card.lastReview', () => {
    const later = new Date('2026-01-10T00:00:00Z');
    const earlier = new Date('2026-01-05T00:00:00Z');
    const first = scheduleCardReview(
      null,
      { id: 'c1:x', courseId: 'c1', fen: 'x', uci: 'e2e4', san: 'e4' },
      Rating.Good,
      later,
    );
    const second = scheduleCardReview(
      first.updatedCard,
      { id: 'c1:x', courseId: 'c1', fen: 'x', uci: 'e2e4', san: 'e4' },
      Rating.Good,
      earlier,
    );
    expect(second.updatedCard.elapsedDays).toBeGreaterThanOrEqual(0);
    expect(second.updatedCard.scheduledDays).toBeGreaterThanOrEqual(0);
  });

  it('selectDueLines handles a 500-line branching repertoire fast and deterministically', () => {
    const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const e4Fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const makeNode = (
      id: string,
      san: string,
      uci: string,
      fen: string,
      ply: number,
      turn: 'w' | 'b',
      children: CourseNode[] = [],
    ): CourseNode => ({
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
      children,
    });

    const cardsById = new Map<string, CardRecord>();
    const now = 100_000;
    const addCard = (parentFen: string, uci: string, san: string, due: number) => {
      const fenKey = normalizeFenKey(parentFen);
      const id = makeCardId('c1', fenKey, uci);
      cardsById.set(id, {
        id,
        courseId: 'c1',
        fen: fenKey,
        uci,
        san,
        due,
        stability: 1,
        difficulty: 5,
        elapsedDays: 0,
        scheduledDays: 1,
        reps: 1,
        lapses: 0,
        state: 2,
        lastReview: now - 86_400_000,
      });
    };

    const opp1Nodes: CourseNode[] = [];
    for (let a = 0; a < 10; a++) {
      const f1 = `rnbqkbnr/ppppppp1/8/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 ${a + 2}`;
      const user2Nodes: CourseNode[] = [];
      for (let b = 0; b < 5; b++) {
        const f2 = `rnbqkbnr/ppppppp1/8/8/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 0 ${a * 5 + b + 2}`;
        const uci2 = `g1f${b + 1}`;
        addCard(f1, uci2, `Nf${b + 1}`, now - 1000);
        const opp2Nodes: CourseNode[] = [];
        for (let c = 0; c < 10; c++) {
          // Encode unique 4-field FEN per (a, b, c) using en-passant / castling / rank8 piece layout
          const fileChar = String.fromCharCode(97 + (c % 8));
          const rankNum = 1 + ((a * 5 + b) % 7);
          const f3 = `rnbqkbnr/pppppp2/8/8/${rankNum}P${7 - rankNum}p/5N2/PPPP1PPP/RNBQKB1R w KQkq ${fileChar}6 ${a * 50 + b * 10 + c}`;
          const f4 = `rnbqkbnr/pppppp2/8/8/${rankNum}P${7 - rankNum}p/2B2N2/PPPP1PPP/RNBQK2R b KQkq - 0 3`;
          const uci4 = `f1c${(c % 4) + 2}`;
          addCard(f3, uci4, `Bc${(c % 4) + 2}`, now - 500);
          const leaf = makeNode(`n_${a}_${b}_${c}_leaf`, `Bc${(c % 4) + 2}`, uci4, f4, 5, 'b');
          opp2Nodes.push(makeNode(`n_${a}_${b}_${c}`, `d${c}`, `d7d${c}`, f3, 4, 'w', [leaf]));
        }
        user2Nodes.push(makeNode(`n_${a}_${b}`, `Nf${b + 1}`, uci2, f2, 3, 'b', opp2Nodes));
      }
      opp1Nodes.push(makeNode(`n_${a}`, `c${a}`, `c7c${a}`, f1, 2, 'w', user2Nodes));
    }
    addCard(startFen, 'e2e4', 'e4', now - 5000);
    const e4Node = makeNode('e4', 'e4', 'e2e4', e4Fen, 1, 'b', opp1Nodes);
    const root = makeNode('root', '', '', startFen, 0, 'w', [e4Node]);
    const chapter: ChapterData = {
      idx: 0,
      id: 'ch0',
      title: 'Test',
      headers: {},
      detectedColor: 'white',
      lineCount: 500,
      isExercise: false,
      startFen,
      root,
    };

    const t0 = performance.now();
    const res = selectDueLines('c1', [chapter], { 0: 'white' }, cardsById, 50, now, 'start');
    const elapsedMs = Math.round(performance.now() - t0);
    console.log(
      `[Benchmark] selectDueLines 500-line branching repertoire: ${elapsedMs} ms (selected ${res.length})`,
    );

    expect(res.length).toBe(50);
    expect(res[0]!.mostOverdueAt).toBe(now - 5000);
    expect(elapsedMs).toBeLessThan(2000);
  });

  it('canonicalizes castling card IDs (e1g1 == e1h1) and strips pseudo-en-passant targets', () => {
    const whiteCastleFen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
    expect(makeCardId('c1', whiteCastleFen, 'e1g1')).toBe(makeCardId('c1', whiteCastleFen, 'e1h1'));
    expect(makeCardId('c1', whiteCastleFen, 'e1c1')).toBe(makeCardId('c1', whiteCastleFen, 'e1a1'));

    const blackCastleFen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R b KQkq - 0 4';
    expect(makeCardId('c1', blackCastleFen, 'e8g8')).toBe(makeCardId('c1', blackCastleFen, 'e8h8'));

    // After 1. e4, no black pawn on d4/f4 -> pseudo-ep e3 is stripped
    const pseudoEpFen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
    const cleanE4Fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    expect(canonicalizeFenKey(pseudoEpFen)).toBe(normalizeFenKey(cleanE4Fen));

    // Legal en-passant (black pawn on d4, white played e2-e4 -> e3 is legal) is preserved
    const legalEpFen = 'rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 2';
    expect(canonicalizeFenKey(legalEpFen)).toBe(normalizeFenKey(legalEpFen));
  });

  it('skips null-move-only (1. --) chapters in enumerateChapterLines and cleans [%mdl] / @@...@@ in getNodeComment', () => {
    const pgn = `
[Event "Null Move Intro"]
1. -- *

[Event "Real Line"]
1. e4 { @@StartBlockQuote@@[%mdl 32768] Play central control.@@EndBlockQuote@@ } e5 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c-null' });
    expect(enumerateChapterLines(res.chapters[0]!)).toEqual([]);
    const realLines = enumerateChapterLines(res.chapters[1]!);
    expect(realLines.length).toBe(1);
    expect(getNodeComment(realLines[0]!.nodes[0]!)).toBe('Play central control.');
  });

  it('truncates lines to maxFullMoves and deduplicates collapsed prefixes in truncateLinesToDepth', () => {
    const pgn = `
[Event "Depth Cap"]
1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 (3... Nf6 4. O-O) 4. Ba4 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c-depth' });
    const lines = enumerateChapterLines(res.chapters[0]!);
    expect(lines.length).toBe(2);

    const capped = truncateLinesToDepth(lines, 2);
    expect(capped.length).toBe(1);
    expect(capped[0]!.nodes.length).toBe(4);
    expect(truncateLinesToDepth(lines, 0).length).toBe(2);
  });
});
