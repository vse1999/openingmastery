import { describe, expect, it } from 'vitest';
import { injectCommentVariation, isScratchNodeId } from '@shared/analysis';
import { parseCommentWithLines, type CommentLineSegment } from '@shared/commentLines';
import { parsePgnCourse } from '@shared/pgn';
import type { CourseNode } from '@shared/types';

function findNodeBySanPath(root: CourseNode, path: string[]): CourseNode {
  let curr = root;
  for (const san of path) {
    const next = curr.children.find((c) => c.san === san);
    if (!next) {
      throw new Error(`Could not find move ${san} under ${curr.san || 'root'} in [${path.join(' ')}]`);
    }
    curr = next;
  }
  return curr;
}

function getLineSegments(segments: ReturnType<typeof parseCommentWithLines>): CommentLineSegment[] {
  return segments.filter((s): s is CommentLineSegment => s.type === 'line');
}

describe('parseCommentWithLines', () => {
  it('parses sibling alternative lines from the parent position and preserves exact prose', () => {
    const pgn = `
[Event "Endgame alternatives"]
[SetUp "1"]
[FEN "r3k3/8/8/8/8/8/4PPPP/3RK2R w K - 0 29"]
29. Rd7 Ke7 *
`;
    // Better realistic position matching screenshot structure: White Queen/Knight/Rook vs Black Rook/Bishop
    const realPgn = `
[Event "Screenshot pattern"]
[SetUp "1"]
[FEN "1r4k1/p4ppp/8/2bp4/8/2N2Q2/PP3PPP/3R2K1 b - - 0 29"]
29... Rd8 30. Nxd5 *
`;
    void pgn;
    const parsed = parsePgnCourse(realPgn, { courseId: 'c-alt' });
    const root = parsed.chapters[0]!.root;
    const move29b = findNodeBySanPath(root, ['Rd8']);

    const text = 'The alternatives were hardly better; e.g. 29...f5 30.Nxd5 Kf7. Or 29...Rxb2 30.Na4 Bxf2+ 31.Kf1.';
    const segs = parseCommentWithLines(text, {
      anchorNodeId: move29b.id,
      anchorFen: move29b.fen,
      anchorSan: move29b.san,
      parentNodeId: root.id,
      parentFen: root.fen,
    });
    const lines = getLineSegments(segs);
    expect(lines.length).toBe(2);
    expect(lines[0]!.anchorKind).toBe('parent');
    expect(lines[0]!.steps.map((s) => s.san)).toEqual(['f5', 'Nxd5', 'Kf7']);
    expect(lines[1]!.anchorKind).toBe('parent');
    expect(lines[1]!.steps.map((s) => s.san)).toEqual(['Rxb2', 'Na4', 'Bxf2+', 'Kf1']);

    // Reconstructing full text matches input text exactly (minus chip formatting)
    const reconstructed = segs
      .map((s) => (s.type === 'text' ? s.text : s.chips.map((c) => c.label).join(' ')))
      .join('');
    expect(reconstructed).toContain('The alternatives were hardly better; e.g. ');
    expect(reconstructed).toContain('. Or ');
  });

  it('parses continuations from the current node (e.g. Grunfeld 3.f3)', () => {
    const parsed = parsePgnCourse('[Event "Grunfeld"]\n1. d4 Nf6 2. c4 g6 3. f3 *\n', {
      courseId: 'c-grunfeld',
    });
    const root = parsed.chapters[0]!.root;
    const parent = findNodeBySanPath(root, ['d4', 'Nf6', 'c4', 'g6']);
    const cur = findNodeBySanPath(parent, ['f3']);

    const segs = parseCommentWithLines(
      "Black can switch to King's Indian with 3...Bg7 4.e4 d6 , or Benoni-type play with 3...c5 4.d5 d6 .",
      {
        anchorNodeId: cur.id,
        anchorFen: cur.fen,
        anchorSan: cur.san,
        parentNodeId: parent.id,
        parentFen: parent.fen,
      },
    );
    const lines = getLineSegments(segs);
    expect(lines.length).toBe(2);
    expect(lines[0]!.anchorKind).toBe('current');
    expect(lines[0]!.steps.map((s) => s.san)).toEqual(['Bg7', 'e4', 'd6']);
    expect(lines[1]!.anchorKind).toBe('current');
    expect(lines[1]!.steps.map((s) => s.san)).toEqual(['c5', 'd5', 'd6']);
  });

  it('chains prose-interrupted continuations onto a shared steps array', () => {
    const parsed = parsePgnCourse('[Event "Dutch"]\n1. d3 f5 2. e3 *\n', {
      courseId: 'c-dutch',
    });
    const root = parsed.chapters[0]!.root;
    const parent = findNodeBySanPath(root, ['d3', 'f5']);
    const cur = findNodeBySanPath(parent, ['e3']);

    const segs = parseCommentWithLines(
      'The natural 2...Nf6 can be met by 3.e4 fxe4 4.dxe4 Nxe4 with attacking prospects.',
      {
        anchorNodeId: cur.id,
        anchorFen: cur.fen,
        anchorSan: cur.san,
        parentNodeId: parent.id,
        parentFen: parent.fen,
      },
    );
    const lines = getLineSegments(segs);
    expect(lines.length).toBe(2);
    expect(lines[0]!.steps).toBe(lines[1]!.steps);
    expect(lines[0]!.steps.map((s) => s.san)).toEqual(['Nf6', 'e4', 'fxe4', 'dxe4', 'Nxe4']);
    expect(lines[1]!.chips[0]!.stepIndex).toBe(1);
  });

  it('supports null-move threat lines like 13...-- 14.Bxf6 gxf6 15.Qxf6', () => {
    const pgn = `
[Event "Threat line"]
[SetUp "1"]
[FEN "r1bqkb1r/ppp2ppp/2n2n2/3p4/3P4/3B1Q2/PPP2PPP/RNB1K2R w KQkq - 0 13"]
13. Bg5 *
`;
    const parsed = parsePgnCourse(pgn, { courseId: 'c-null' });
    const root = parsed.chapters[0]!.root;
    const cur = findNodeBySanPath(root, ['Bg5']);

    const segs = parseCommentWithLines(
      'Creates the concrete threat of 13...-- 14.Bxf6 gxf6 15.Qxf6 .',
      {
        anchorNodeId: cur.id,
        anchorFen: cur.fen,
        anchorSan: cur.san,
        parentNodeId: root.id,
        parentFen: root.fen,
      },
    );
    const lines = getLineSegments(segs);
    expect(lines.length).toBe(1);
    expect(lines[0]!.steps.map((s) => s.san)).toEqual(['--', 'Bxf6', 'gxf6', 'Qxf6']);
    expect(lines[0]!.steps[0]!.isNullMove).toBe(true);
  });

  it('handles zero castling (0-0), spaced NAGs (!? / ?), and multi-move lines starting with anchor move', () => {
    const pgn = `
[Event "Castling and NAGs"]
[SetUp "1"]
[FEN "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4"]
4. d3 *
`;
    const parsed = parsePgnCourse(pgn, { courseId: 'c-castle' });
    const root = parsed.chapters[0]!.root;
    const cur = findNodeBySanPath(root, ['d3']);

    const segs = parseCommentWithLines('In view of 4.d3 d6 5.0-0 0-0 !? White is fine.', {
      anchorNodeId: cur.id,
      anchorFen: cur.fen,
      anchorSan: cur.san,
      parentNodeId: root.id,
      parentFen: root.fen,
    });
    const lines = getLineSegments(segs);
    expect(lines.length).toBe(1);
    expect(lines[0]!.anchorKind).toBe('parent');
    expect(lines[0]!.steps.map((s) => s.san)).toEqual(['d3', 'd6', 'O-O', 'O-O']);
    expect(lines[0]!.steps[3]!.nags).toEqual([5]);
  });

  it('suppresses single-move self-references and avoids prose false positives', () => {
    const parsed = parsePgnCourse('[Event "No FP"]\n1. e4 e5 2. Nf3 *\n', {
      courseId: 'c-fp',
    });
    const root = parsed.chapters[0]!.root;
    const parent = findNodeBySanPath(root, ['e4', 'e5']);
    const cur = findNodeBySanPath(parent, ['Nf3']);

    // Single-move self-reference stays plain text
    const selfRef = parseCommentWithLines('And 2.Nf3 now develops a piece.', {
      anchorNodeId: cur.id,
      anchorFen: cur.fen,
      anchorSan: cur.san,
      parentNodeId: parent.id,
      parentFen: parent.fen,
    });
    expect(getLineSegments(selfRef).length).toBe(0);

    // Square references, hyphenated coordinates, numbered prose, illegal moves stay plain text
    const prose = parseCommentWithLines(
      '1. Control the pawn on c4 from a2 to e5, preparing e2-e4. Not 2...Qh9 3.Ke9.',
      {
        anchorNodeId: cur.id,
        anchorFen: cur.fen,
        anchorSan: cur.san,
        parentNodeId: parent.id,
        parentFen: parent.fen,
      },
    );
    expect(getLineSegments(prose).length).toBe(0);
  });
});

describe('injectCommentVariation', () => {
  it('creates linked scratch nodes, jumps to target step, reuses existing nodes, and supports null moves', () => {
    const parsed = parsePgnCourse('[Event "Inject"]\n1. d4 Nf6 2. c4 g6 3. f3 *\n', {
      courseId: 'c-inject',
    });
    const root = parsed.chapters[0]!.root;
    const cur = findNodeBySanPath(root, ['d4', 'Nf6', 'c4', 'g6', 'f3']);

    const segs = parseCommentWithLines('Try 3...Bg7 4.e4 d6 .', {
      anchorNodeId: cur.id,
      anchorFen: cur.fen,
      anchorSan: cur.san,
      parentNodeId: null,
      parentFen: null,
    });
    const line = getLineSegments(segs)[0]!;

    // First click jumps to step 1 (4.e4)
    const first = injectCommentVariation(root, line.anchorNodeId, line.steps, 1);
    expect(first).not.toBeNull();
    expect(first!.created).toBe(true);
    expect(first!.san).toBe('e4');
    expect(isScratchNodeId(first!.targetNodeId)).toBe(true);

    // Second click jumps to step 2 (d6) and reuses existing scratch nodes without cloning
    const second = injectCommentVariation(first!.root, line.anchorNodeId, line.steps, 2);
    expect(second).not.toBeNull();
    expect(second!.created).toBe(false);
    expect(second!.san).toBe('d6');
    expect(second!.root).toBe(first!.root);
  });
});
