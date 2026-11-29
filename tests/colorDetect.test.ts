import { describe, it, expect } from 'vitest';
import { parsePgnCourse } from '../src/shared/pgn';

describe('Course & chapter color auto-detection', () => {
  it('detects color from explicit headers', () => {
    const pgn = `
[Event "Sicilian Najdorf for Black"]
1. e4 c5 2. Nf3 d6 *
`;
    const res = parsePgnCourse(pgn);
    expect(res.chapters[0]!.detectedColor).toBe('black');
    expect(res.courseIndex.color).toBe('black');
  });

  it('detects color from branching asymmetry when headers are neutral', () => {
    // White has 1 move per node; Black branches at move 1 (e5, c5, e6) -> White repertoire
    const whiteRep = `
[Event "Chapter 1"]
1. e4 e5 (1... c5 2. Nf3) (1... e6 2. d4) 2. Nf3 Nc6 *
`;
    const resW = parsePgnCourse(whiteRep);
    expect(resW.chapters[0]!.detectedColor).toBe('white');

    // Black has 1 move per node; White branches at move 2 (Nf3, Nc3, f4) -> Black repertoire
    const blackRep = `
[Event "Chapter 2"]
1. e4 c5 2. Nf3 (2. Nc3 Nc6) (2. f4 d5) 2... d6 *
`;
    const resB = parsePgnCourse(blackRep);
    expect(resB.chapters[0]!.detectedColor).toBe('black');
  });

  it('marks course as both if chapters have mixed colors', () => {
    const mixed = `
[Event "White Prep"]
1. e4 e5 (1... c5 2. Nf3) 2. Nf3 *

[Event "Black Prep"]
1. d4 Nf6 2. c4 (2. Nf3 g6) 2... g6 *
`;
    const res = parsePgnCourse(mixed);
    expect(res.courseIndex.color).toBe('both');
  });

  it('keeps majority course color when a single stray opposite-color chapter is present (5 chapters)', () => {
    const whiteChapter = (n: number) => `
[Event "White Chapter ${n}"]
1. e4 e5 (1... c5 2. Nf3) (1... e6 2. d4) 2. Nf3 Nc6 *
`;
    const strayBlackChapter = `
[Event "Stray Black Exercise"]
1. d4 Nf6 2. c4 (2. Nf3 g6) (2. Bf4 d5) 2... g6 *
`;
    const pgn = [
      whiteChapter(1),
      whiteChapter(2),
      whiteChapter(3),
      whiteChapter(4),
      strayBlackChapter,
    ].join('\n');

    const res = parsePgnCourse(pgn);
    expect(res.chapters.length).toBe(5);
    expect(res.chapters[4]!.detectedColor).toBe('black');
    expect(res.courseIndex.color).toBe('white');
  });
});
