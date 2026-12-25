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
      '1. Control the pawn on c4 from a2 to e5, preparing e2-e4. The e4-square and the f7 pawn matter. Not 2...Qh9 3.Ke9.',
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

  it('handles Hellsten 13...Kd8 @@StartBracket@@ subvariation forking and resumes outer branch cleanly', () => {
    const pgn = `
[Event "Hellsten Ch10"]
[SetUp "1"]
[FEN "r2k3r/p2qb1pp/2pp1n2/1p3bB1/3Q4/1BN5/PPP2PPP/2KRR3 w - - 6 14"]
14. Re2 *
`;
    // Parent before 13...Kd8 is black to move at move 13
    const parentFen = 'r3kb1r/p2qb1pp/2pp1n2/1p3bB1/3Q4/1BN5/PPP2PPP/2KRR3 b kq - 5 13';
    const curFen = 'r2k3r/p2qb1pp/2pp1n2/1p3bB1/3Q4/1BN5/PPP2PPP/2KRR3 w - - 6 14';
    void pgn;

    const text =
      'An awkward place for the king. But 13...O-O-O was impossible due to 14.g4 Bxg4 @@StartBracket@@or 14...Bg6 15.Be6 @@EndBracket@@ 15.Rxe7 Qxe7 16.Qxg4+ with material gains.';
    const segs = parseCommentWithLines(text, {
      anchorNodeId: 'cur-13b',
      anchorFen: curFen,
      anchorSan: 'Kd8',
      parentNodeId: 'par-13w',
      parentFen,
    });
    const lines = getLineSegments(segs);
    const allChipLabels = lines.flatMap((l) => l.chips.map((c) => c.label));
    expect(allChipLabels).toContain('13...O-O-O');
    expect(allChipLabels).toContain('14.g4');
    expect(allChipLabels).toContain('Bxg4');
    expect(allChipLabels).toContain('14...Bg6');
    expect(allChipLabels).toContain('15.Be6');
    expect(allChipLabels).toContain('15.Rxe7');
    expect(allChipLabels).toContain('Qxe7');
    expect(allChipLabels).toContain('16.Qxg4+');

    // Forked branch has [O-O-O, g4, Bg6, Be6]
    const bg6Line = lines.find((l) => l.chips.some((c) => c.san === 'Bg6'))!;
    expect(bg6Line.steps.map((s) => s.san)).toEqual(['O-O-O', 'g4', 'Bg6', 'Be6']);

    // Resumed outer branch has [O-O-O, g4, Bxg4, Rxe7, Qxe7, Qxg4+]
    const rxe7Line = lines.find((l) => l.chips.some((c) => c.san === 'Rxe7'))!;
    expect(rxe7Line.steps.map((s) => s.san)).toEqual(['O-O-O', 'g4', 'Bxg4', 'Rxe7', 'Qxe7', 'Qxg4+']);

    // Raw bracket markers are converted to clean parentheses
    const fullText = segs.map((s) => (s.type === 'text' ? s.text : s.chips.map((c) => c.label).join(' '))).join('');
    expect(fullText).not.toContain('@@StartBracket@@');
    expect(fullText).not.toContain('@@EndBracket@@');
    expect(fullText).toContain('(or 14...Bg6 15.Be6)');
  });

  it('handles Hellsten 10...b5 intermediate-ply fork and missing space dxc412.Qe5+', () => {
    const curFen = 'r2qkb1r/p5pp/2pp1n2/1p3bB1/2BQ4/2N5/PPP2PPP/R3K2R w KQkq - 0 11';
    const parentFen = 'r2qkb1r/pp4pp/2pp1n2/5bB1/2BQ4/2N5/PPP2PPP/R3K2R b KQkq - 0 10';
    const text =
      'Thanks to White\'s previous move, he can now meet the logical 10...d5 by 11.O-O-O intending 11...dxc412.Qe5+ Black is also in trouble after 11...Be7 12.Rhe1 O-O 13.Qe5';
    const segs = parseCommentWithLines(text, {
      anchorNodeId: 'cur-10b',
      anchorFen: curFen,
      anchorSan: 'b5',
      parentNodeId: 'par-10w',
      parentFen,
    });
    const lines = getLineSegments(segs);
    const allSans = lines.flatMap((l) => l.chips.map((c) => c.san));
    expect(allSans).toEqual(['d5', 'O-O-O', 'dxc4', 'Qe5+', 'Be7', 'Rhe1', 'O-O', 'Qe5']);

    const be7Line = lines.find((l) => l.chips.some((c) => c.san === 'Be7'))!;
    expect(be7Line.steps.map((s) => s.san)).toEqual(['d5', 'O-O-O', 'Be7', 'Rhe1', 'O-O', 'Qe5']);
  });

  it('handles Ganguly 5...Nc6 @@StartFEN@@ markers, lookahead for 6.a3 with 6...Nd4, and square-noun guard', () => {
    const parsed = parsePgnCourse(
      '[Event "Ganguly"]\n1. d4 Nf6 2. c4 e6 3. Nc3 Bb4 4. Qb3 c5 5. dxc5 Nc6 *\n',
      { courseId: 'c-ganguly' },
    );
    const root = parsed.chapters[0]!.root;
    const d4 = findNodeBySanPath(root, ['d4']);
    const c5 = findNodeBySanPath(root, ['d4', 'Nf6', 'c4', 'e6', 'Nc3', 'Bb4', 'Qb3', 'c5']);
    const dxc5 = findNodeBySanPath(c5, ['dxc5']);
    const nc6 = findNodeBySanPath(dxc5, ['Nc6']);

    const ancestors = [
      { nodeId: dxc5.id, fen: dxc5.fen, san: dxc5.san },
      { nodeId: c5.id, fen: c5.fen, san: c5.san },
      { nodeId: d4.id, fen: d4.fen, san: d4.san },
    ];

    const text =
      'If you compare this to @@StartFEN@@rnbqk2r/pp1p1ppp/4pn2/2p5/1bPP4/1QN5/PP2PPPP/R1B1KBNR w KQkq - 0 5@@EndFEN@@ 5.Nf3 O-O 6.dxc5 lines where we play 5... Na6, it doesn\'t work as well here since after @@StartFEN@@rnbqk2r/pp1p1ppp/4pn2/2P5/1bP5/1QN5/PP2PPPP/R1B1KBNR b KQkq - 0 5@@EndFEN@@ 5...Na6 6.a3 Bxc3+ 7.Qxc3 Nxc5 White keeps the option of playing f3, controlling the e4-square. On the other hand, in this position Black can answer: @@StartFEN@@r1bqk2r/pp1p1ppp/2n1pn2/2P5/1bP5/1QN5/PP2PPPP/R1B1KBNR w KQkq - 1 6@@EndFEN@@ 6.a3 with 6...Nd4 , taking advantage of the fork on c2.';

    const segs = parseCommentWithLines(text, {
      anchorNodeId: nc6.id,
      anchorFen: nc6.fen,
      anchorSan: nc6.san,
      parentNodeId: dxc5.id,
      parentFen: dxc5.fen,
      ancestors,
    });
    const lines = getLineSegments(segs);
    const a3WithNd4 = lines.find((l) => l.chips.some((c) => c.san === 'Nd4'));
    expect(a3WithNd4).toBeDefined();
    expect(a3WithNd4!.anchorKind).toBe('current');
    expect(a3WithNd4!.steps.map((s) => s.san)).toEqual(['a3', 'Nd4']);

    // e4-square stays plain text
    const fullPlain = segs.filter((s) => s.type === 'text').map((s) => s.text).join(' ');
    expect(fullPlain).toContain('e4-square');
    expect(fullPlain).not.toContain('@@StartFEN@@');
    expect(lines.some((l) => l.chips.some((c) => c.san === 'e4'))).toBe(false);
  });

  it('handles Svidler 13.Nh3 @@StartFEN@@ fork (14.Kb1 Rc8) and single move list (e4, Na4 and even Rxc3)', () => {
    const curFen = 'r1bq1rk1/pp3pbp/1n3np1/3Pp3/7P/2N1BP1N/PP1Q2P1/2KR1B1R b - - 4 13';
    const parentFen = 'r1bq1rk1/pp3pbp/1n3np1/3Pp3/7P/2N1BP2/PP1Q2P1/2KR1BNR w - - 3 13';
    const text =
      '13.g4 is too slow now. After 13...Bd7 14.h5 Rc8 or @@StartFEN@@r2q1rk1/pp1b1pbp/1n3np1/3Pp3/6PP/2N1BP2/PP1Q4/2KR1BNR w - - 1 14@@EndFEN@@ 14.Kb1 Rc8 , the extra move we get far outweighs White\'s achievements. e4, Na4 and even Rxc3 are all going to be threats.';

    const segs = parseCommentWithLines(text, {
      anchorNodeId: 'cur-13w',
      anchorFen: curFen,
      anchorSan: 'Nh3',
      parentNodeId: 'par-12b',
      parentFen,
    });
    const lines = getLineSegments(segs);
    const kb1Line = lines.find((l) => l.chips.some((c) => c.san === 'Kb1'));
    expect(kb1Line).toBeDefined();
    expect(kb1Line!.steps.map((s) => s.san)).toEqual(['g4', 'Bd7', 'Kb1', 'Rc8', '--', 'Rxc3']);

    const allSans = lines.flatMap((l) => l.chips.map((c) => c.san));
    expect(allSans).toContain('e4');
    expect(allSans).toContain('Na4');
    expect(allSans).toContain('Rxc3');
  });

  it('handles leading-ellipsis moves, threat null moves, and single unambiguous piece moves', () => {
    const parsed = parsePgnCourse(
      '[Event "Jobava"]\n1. d4 d5 2. Nc3 Nf6 3. Bf4 e6 *\n',
      { courseId: 'c-jobava' },
    );
    const root = parsed.chapters[0]!.root;
    const bf4 = findNodeBySanPath(root, ['d4', 'd5', 'Nc3', 'Nf6', 'Bf4']);
    const e6 = findNodeBySanPath(bf4, ['e6']);

    const segs = parseCommentWithLines('Black prepares ...Bd6 and ...c5 next.', {
      anchorNodeId: e6.id,
      anchorFen: e6.fen,
      anchorSan: e6.san,
      parentNodeId: bf4.id,
      parentFen: bf4.fen,
    });
    const lines = getLineSegments(segs);
    const allSans = lines.flatMap((l) => l.chips.map((c) => c.san));
    expect(allSans).toContain('Bd6');
    expect(allSans).toContain('c5');
  });

  it('handles standalone external @@StartFEN@@ diagram as anchorKind fen', () => {
    const text =
      'Compare with @@StartFEN@@6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1@@EndFEN@@ 1.Re8# mate!';
    const segs = parseCommentWithLines(text, {
      anchorNodeId: 'some-node',
      anchorFen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
    });
    const lines = getLineSegments(segs);
    expect(lines.length).toBe(1);
    expect(lines[0]!.anchorKind).toBe('fen');
    expect(lines[0]!.anchorFen).toBe('6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1');
    expect(lines[0]!.steps.map((s) => s.san)).toEqual(['Re8#']);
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
