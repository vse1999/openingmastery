import { describe, expect, it } from 'vitest';
import { findNextVariationNodeId, SCRATCH_PREFIX } from '@shared/analysis';
import type { CourseNode } from '@shared/types';

function makeNode(id: string, children: CourseNode[] = []): CourseNode {
  return {
    id,
    san: id,
    uci: '',
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    ply: 0,
    turn: 'w',
    nags: [],
    preComments: [],
    comments: [],
    arrows: [],
    highlights: [],
    tquTags: [],
    isNullMove: false,
    children,
  };
}

describe('findNextVariationNodeId', () => {
  it('returns null for an empty chapter or a single linear line', () => {
    const empty = makeNode('root');
    expect(findNextVariationNodeId(empty, 'root')).toBeNull();

    const linear = makeNode('root', [makeNode('n1', [makeNode('n2')])]);
    expect(findNextVariationNodeId(linear, 'root')).toBeNull();
    expect(findNextVariationNodeId(linear, 'n1')).toBeNull();
    expect(findNextVariationNodeId(linear, 'n2')).toBeNull();
  });

  it('walks variations in DFS order from root, mid-line, and leaves', () => {
    // root -> n1 -> [a -> [a1, a2], b, c]
    const tree = makeNode('root', [
      makeNode('n1', [
        makeNode('a', [makeNode('a1'), makeNode('a2')]),
        makeNode('b'),
        makeNode('c'),
      ]),
    ]);

    expect(findNextVariationNodeId(tree, 'root')).toBe('a2');
    expect(findNextVariationNodeId(tree, 'n1')).toBe('a2');
    expect(findNextVariationNodeId(tree, 'a')).toBe('a2');
    expect(findNextVariationNodeId(tree, 'a1')).toBe('a2');
    expect(findNextVariationNodeId(tree, 'a2')).toBe('b');
    expect(findNextVariationNodeId(tree, 'b')).toBe('c');
    expect(findNextVariationNodeId(tree, 'c')).toBeNull();
  });

  it('ignores scratch analysis nodes and finds the next real course variation', () => {
    const scratchId = `${SCRATCH_PREFIX}n1:h2h3`;
    const scratchLeaf = makeNode(`${SCRATCH_PREFIX}n1:h2h3:a7a6`);
    const tree = makeNode('root', [
      makeNode('n1', [
        makeNode('a'),
        makeNode(scratchId, [scratchLeaf]),
        makeNode('b'),
      ]),
    ]);

    expect(findNextVariationNodeId(tree, scratchId)).toBe('b');
    expect(findNextVariationNodeId(tree, scratchLeaf.id)).toBe('b');
    expect(findNextVariationNodeId(tree, 'a')).toBe('b');
  });
});
