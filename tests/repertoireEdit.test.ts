import { describe, expect, it } from 'vitest';
import { playAnalysisMove } from '../src/shared/analysis';
import { normalizeFenKey } from '../src/shared/hash';
import {
  addMovesAtFen,
  deleteSubtree,
  promoteScratchToRepertoire,
  promoteVariation,
  recomputeChapterMetrics,
  updateNodeAnnotations,
} from '../src/shared/repertoireEdit';
import type { CourseNode } from '../src/shared/types';

const INITIAL_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

function makeRoot(): CourseNode {
  return {
    id: 'root',
    ply: 0,
    san: '',
    uci: '',
    fen: INITIAL_FEN,
    turn: 'w',
    nags: [],
    comments: [],
    preComments: [],
    arrows: [],
    highlights: [],
    tquTags: [],
    isNullMove: false,
    children: [],
  };
}

describe('repertoireEdit', () => {
  it('promotes a scratch path into a chapter tree', () => {
    const root = makeRoot();
    const s1 = playAnalysisMove(root, 'root', 'e2e4');
    expect(s1).not.toBeNull();
    const s2 = playAnalysisMove(s1!.root, s1!.nextNodeId, 'e7e5');
    expect(s2).not.toBeNull();

    const promoted = promoteScratchToRepertoire(s2!.root, s2!.nextNodeId);
    expect(promoted).not.toBeNull();
    expect(promoted!.addedCount).toBe(2);
    expect(promoted!.root.children[0]?.san).toBe('e4');
    expect(promoted!.root.children[0]?.children[0]?.san).toBe('e5');

    // Promoting an already permanent node returns null
    expect(promoteScratchToRepertoire(promoted!.root, promoted!.newNodeId)).toBeNull();
  });

  it('adds moves at a matching FEN key and supports promoteVariation & deleteSubtree', () => {
    const root = makeRoot();
    const res1 = addMovesAtFen(root, normalizeFenKey(INITIAL_FEN), ['e2e4', 'e7e5']);
    expect(res1?.addedCount).toBe(2);
    const res2 = addMovesAtFen(res1!.root, normalizeFenKey(INITIAL_FEN), ['d2d4', 'd7d5']);
    expect(res2?.addedCount).toBe(2);
    expect(res2!.root.children.map((c) => c.san)).toEqual(['e4', 'd4']);

    const d4Id = res2!.root.children[1]!.id;
    const promoted = promoteVariation(res2!.root, d4Id);
    expect(promoted).not.toBeNull();
    expect(promoted!.children.map((c) => c.san)).toEqual(['d4', 'e4']);

    const deleted = deleteSubtree(promoted!, d4Id);
    expect(deleted).not.toBeNull();
    expect(deleted!.root.children.map((c) => c.san)).toEqual(['e4']);

    const metrics = recomputeChapterMetrics(res2!.root);
    expect(metrics.lineCount).toBe(2);
  });

  it('updates node NAGs and arrows immutably', () => {
    const root = makeRoot();
    const res = addMovesAtFen(root, normalizeFenKey(INITIAL_FEN), ['e2e4']);
    const e4Id = res!.lastNodeId;
    const updated = updateNodeAnnotations(res!.root, e4Id, {
      nags: [1],
      arrows: [{ orig: 'e2', dest: 'e4', brush: 'green' }],
    });
    expect(updated).not.toBeNull();
    expect(updated!.children[0]?.nags).toEqual([1]);
    expect(updated!.children[0]?.arrows).toHaveLength(1);
    expect(res!.root.children[0]?.nags).toEqual([]);
  });
});
