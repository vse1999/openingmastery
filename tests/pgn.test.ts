import { describe, it, expect } from 'vitest';
import {
  cleanCommentPreservingLineMarkup,
  cleanCommentText,
  decodePgnBytes,
  exportChapterToPgn,
  fixMojibake,
  isChapterEffectivelyExercise,
  parsePgnCourse,
  sanitizeFen,
  stripPgnCommandTags,
  MAX_PGN_BYTES,
} from '../src/shared/pgn';
import {
  finalizeStableHash,
  initStableHash,
  makeNodeId,
  stepNodeIdHash,
} from '../src/shared/hash';
import type { CourseNode } from '../src/shared/types';

describe('PGN decoding & parsing', () => {
  it('decodes UTF-8 with BOM, plain UTF-8, and Windows-1252 bytes', () => {
    const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf, 0x48, 0x65, 0x6c, 0x6c, 0x6f]);
    expect(decodePgnBytes(utf8Bom)).toEqual({ text: 'Hello', encoding: 'utf-8-bom' });

    const utf8 = new TextEncoder().encode('Café Répertoire');
    expect(decodePgnBytes(utf8)).toEqual({ text: 'Café Répertoire', encoding: 'utf-8' });

    // Windows-1252: 0xE9 = é, 0xFC = ü — invalid UTF-8 sequence
    const win1252 = new Uint8Array([
      0x5b, 0x45, 0x76, 0x65, 0x6e, 0x74, 0x20, 0x22, 0x43, 0x61, 0x66, 0xe9, 0x20, 0x2d, 0x20,
      0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72, 0x22, 0x5d,
    ]);
    const decoded = decodePgnBytes(win1252);
    expect(decoded.encoding).toBe('windows-1252');
    expect(decoded.text).toBe('[Event "Café - Müller"]');
  });

  it('parses nested variations, pre/post comments, NAGs, %cal/%csl, null moves, FEN-start, text-only, and skips broken games', () => {
    const multiPgn = `
[Event "Italian Game Main"]
[White "Student"]
[Black "Opponent"]

{ Intro comment }
1. e4! e5 (1... c5?! { Sicilian sideline } 2. Nf3 -- 3. d4) 2. Nf3 Nc6 3. Bc4 { [%cal Gg1f3,Rf1c4] [%csl Ye4,Bd5] Develop actively! } Bc5 1/2-1/2

[Event "Custom FEN Exercise"]
[SetUp "1"]
[FEN "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1"]

1. Re8# { Back rank mate [%tqu "Mate"] } 1-0

[Event "Text Only Chapter"]

{ Study the pawn structure before moving any pieces. } *

[Event "Broken Game"]

1. e4 e5 2. Qh5 INVALIDMOVE 3. Bc4 *
`;

    const result = parsePgnCourse(multiPgn, { courseName: 'Test Course' });
    expect(result.chapters.length).toBe(4);
    // Broken game had an illegal move after 2. Qh5, so warning is emitted
    expect(result.warnings.length).toBeGreaterThan(0);

    const ch0 = result.chapters[0]!;
    expect(ch0.title).toBe('Italian Game Main');
    expect(ch0.root.comments).toEqual(['Intro comment']);
    expect(result.courseIndex.chapters[0]!.avgDepth).toBeGreaterThan(0);
    const e4 = ch0.root.children[0]!;
    expect(e4.san).toBe('e4');
    expect(e4.nags).toEqual([1]);

    const e5 = e4.children[0]!;
    const c5 = e4.children[1]!;
    expect(e5.san).toBe('e5');
    expect(c5.san).toBe('c5');
    expect(c5.nags).toEqual([6]);
    expect(c5.comments).toEqual(['Sicilian sideline']);

    // Null move inside c5 sideline
    const nf3InC5 = c5.children[0]!;
    const nullNode = nf3InC5.children[0]!;
    expect(nullNode.isNullMove).toBe(true);
    expect(nullNode.uci).toBe('--');
    const d4AfterNull = nullNode.children[0]!;
    expect(d4AfterNull.san).toBe('d4');

    // Arrows & highlights stripped from displayed comment
    const bc4 = e5.children[0]!.children[0]!.children[0]!;
    expect(bc4.san).toBe('Bc4');
    expect(bc4.comments).toEqual(['Develop actively!']);
    expect(bc4.arrows).toEqual([
      { orig: 'g1', dest: 'f3', brush: 'green' },
      { orig: 'f1', dest: 'c4', brush: 'red' },
    ]);
    expect(bc4.highlights).toEqual([
      { square: 'e4', brush: 'yellow' },
      { square: 'd5', brush: 'blue' },
    ]);

    // Custom FEN exercise
    const ch1 = result.chapters[1]!;
    expect(ch1.isExercise).toBe(true);
    expect(ch1.root.children[0]!.san).toBe('Re8#');

    // Text-only chapter
    const ch2 = result.chapters[2]!;
    expect(ch2.root.children.length).toBe(0);
    expect(ch2.root.comments).toEqual(['Study the pawn structure before moving any pieces.']);
  });

  it('round-trips export -> re-import preserving moves, arrows, and merged comment edits', () => {
    const pgn = `
[Event "Ruy Lopez"]
1. e4 e5 (1... e6 2. d4 d5) 2. Nf3 Nc6 3. Bb5 { [%cal Gb5c6] Mainline } a6 *
`;
    const first = parsePgnCourse(pgn, { courseId: 'c1' });
    const ch = first.chapters[0]!;
    const bb5 = ch.root.children[0]!.children[0]!.children[0]!.children[0]!.children[0]!;
    expect(bb5.san).toBe('Bb5');

    const edits: Record<string, string> = {
      [bb5.id]: 'Updated personal note on Bb5!',
    };
    const exported = exportChapterToPgn(ch, edits);
    const second = parsePgnCourse(exported, { courseId: 'c1' });
    const ch2 = second.chapters[0]!;
    const bb5After = ch2.root.children[0]!.children[0]!.children[0]!.children[0]!.children[0]!;

    expect(bb5After.san).toBe('Bb5');
    expect(bb5After.comments).toEqual(['Updated personal note on Bb5!']);
    expect(bb5After.arrows).toEqual([{ orig: 'b5', dest: 'c6', brush: 'green' }]);
    // Sideline preserved
    expect(ch2.root.children[0]!.children.length).toBe(2);
    expect(ch2.root.children[0]!.children[1]!.san).toBe('e6');
  });

  it('parses a ~8 MB synthetic PGN within reasonable time and logs parse time', () => {
    const singleGame = `[Event "Synthetic Benchmark"]\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Na5 10. Bc2 c5 11. d4 Qc7 { Standard Chigorin tabiya } *\n\n`;
    const repeatCount = Math.floor((MAX_PGN_BYTES * 0.95) / singleGame.length);
    const bigPgn = singleGame.repeat(repeatCount);

    expect(bigPgn.length).toBeGreaterThan(7.5 * 1024 * 1024);
    expect(bigPgn.length).toBeLessThanOrEqual(MAX_PGN_BYTES);

    const t0 = performance.now();
    const res = parsePgnCourse(bigPgn);
    const elapsedMs = Math.round(performance.now() - t0);
    console.log(`[Benchmark] Parsed ${(bigPgn.length / (1024 * 1024)).toFixed(2)} MB (${res.chapters.length} chapters) in ${elapsedMs} ms`);

    expect(res.chapters.length).toBe(repeatCount);
    expect(elapsedMs).toBeLessThan(15000);
  });

  it('exports custom-FEN chapter starting at Black move 15 with 15... prefix and truncates long headers', () => {
    const longChapterName = 'A'.repeat(350);
    const longCourseName = 'B'.repeat(250);
    const pgn = `
[ChapterName "${longChapterName}"]
[SetUp "1"]
[FEN "r1bq1rk1/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQ1RK1 b - - 0 15"]
15... d6 16. Nc3 a6 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c1', courseName: longCourseName });
    expect(res.courseIndex.name.length).toBe(180);
    expect(res.chapters[0]!.title.length).toBe(280);

    const exported = exportChapterToPgn(res.chapters[0]!);
    expect(exported).toContain('15... d6 16. Nc3 a6');
  });

  it('produces bit-for-bit identical node IDs via streaming hash vs makeNodeId', () => {
    const pgn = `
[Event "Hash Parity"]
1. e4 e5 (1... c5 2. Nf3 -- 3. d4) 2. Nf3 (2. Bc4 Nc6) 2... Nc6 3. Bb5 a6 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c-hash' });
    const ch = res.chapters[0]!;
    const verifyNode = (node: CourseNode, path: string[]) => {
      expect(node.id).toBe(makeNodeId(ch.id, path));
      for (const child of node.children) {
        verifyNode(child, [...path, child.uci]);
      }
    };
    verifyNode(ch.root, []);

    const hRoot = initStableHash(`${ch.id}::`);
    const h1 = stepNodeIdHash(hRoot, 'e2e4', true);
    const h2 = stepNodeIdHash(h1, 'e7e5', false);
    expect(finalizeStableHash(h2)).toBe(makeNodeId(ch.id, ['e2e4', 'e7e5']));
  });

  it('sanitizes quirky FENs, handles case-insensitive headers, zero-based castling, kingless diagrams, and [%mdl] tags', () => {
    expect(sanitizeFen('  6k1/5ppp/8/8/8/8/5PPP/4R1K1 W 0 ? - - bm Re8#;  ')).toBe(
      '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1',
    );
    expect(stripPgnCommandTags('{ [%mdl 32768] What do you do? }')).toBe('{ What do you do? }');

    const pgn = `
[Event "Trailing space and missing clocks"]
[Setup "1"]
[Fen "  6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - -  "]
1. Re8# 1-0

[Event "Zero castling and [%mdl] tag"]
[SetUp "1"]
[FEN "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"]
1. 0-0 { [%mdl 32768] Castle! } *

[Event "Kingless pawn structure diagram"]
[SetUp "1"]
[FEN "8/pp3ppp/4p3/8/2PP4/8/P4PPP/8 w - - 0 1"]
*

[Event "Normal Opening Chapter"]
{ This is a test of your opening knowledge, not a tactic. }
1. d4 d5 2. c4 *
`;
    const res = parsePgnCourse(pgn, { courseId: 'c-quirky' });
    expect(res.skippedGames).toBe(0);
    expect(res.chapters.length).toBe(4);
    expect(res.chapters[0]!.root.children[0]!.san).toBe('Re8#');
    expect(res.chapters[1]!.root.children[0]!.san).toBe('O-O');
    expect(res.chapters[1]!.root.children[0]!.comments).toEqual(['Castle!']);
    expect(res.chapters[2]!.isExercise).toBe(true);
    expect(res.chapters[3]!.isExercise).toBe(false);
  });

  it('repairs mojibake, decodes mixed-encoding PGNs line-by-line, strips Forward Chess markup, and re-evaluates legacy exercise flags', () => {
    expect(fixMojibake('Quickstarter Guide vs GrÃ¼nfeld 4.Nf3')).toBe(
      'Quickstarter Guide vs Grünfeld 4.Nf3',
    );
    expect(fixMojibake('âˆ’ 13.Bg5 #10')).toBe('− 13.Bg5 #10');

    expect(
      cleanCommentText(
        '@@StartBlockQuote@@[%mdl 32768] Think about squares.@@EndBlockQuote@@ @@CustomMarker@@ @@StartFEN@@8/8/8/8/8/8/8/8 w - - 0 1@@EndFEN@@',
      ),
    ).toBe('Think about squares.');

    expect(
      cleanCommentPreservingLineMarkup(
        '@@StartBlockQuote@@[%mdl 32768] See @@StartFEN@@8/8/8/8/8/8/8/8 w - - 0 1@@EndFEN@@ @@StartBracket@@or 14...Bg6@@EndBracket@@',
      ),
    ).toBe('See @@StartFEN@@8/8/8/8/8/8/8/8 w - - 0 1@@EndFEN@@ @@StartBracket@@or 14...Bg6@@EndBracket@@');

    // Mixed encoding: line 1 has Windows-1252 0xE9 (é), line 2 has valid UTF-8 ü
    const line1 = new Uint8Array([0x5b, 0x45, 0x76, 0x65, 0x6e, 0x74, 0x20, 0x22, 0x43, 0x61, 0x66, 0xe9, 0x22, 0x5d, 0x0a]);
    const line2 = new TextEncoder().encode('[White "Grünfeld"]\n1. d4 Nf6 *\n');
    const mixed = new Uint8Array(line1.length + line2.length);
    mixed.set(line1, 0);
    mixed.set(line2, line1.length);
    const decoded = decodePgnBytes(mixed);
    expect(decoded.text).toContain('[Event "Café"]');
    expect(decoded.text).toContain('[White "Grünfeld"]');

    // Legacy standard-FEN chapter with stale isExercise: true is re-evaluated as false
    const parsed = parsePgnCourse('[Event "Jobava Line"]\n[Black "1.d4 Nf6 #2"]\n1. d4 Nf6 2. Nc3 *\n', {
      courseId: 'c-legacy',
    });
    const staleChapter = { ...parsed.chapters[0]!, isExercise: true };
    expect(isChapterEffectivelyExercise(staleChapter)).toBe(false);
  });
});
