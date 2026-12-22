import { describe, expect, it } from 'vitest';
import { parseKeyboardMove, stepBoardSquare } from '@shared/boardA11y';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

describe('ChessBoard keyboard accessibility helpers', () => {
  it('steps squares respecting white and black board orientations', () => {
    expect(stepBoardSquare('e2', 'ArrowUp', 'white')).toBe('e3');
    expect(stepBoardSquare('e2', 'ArrowRight', 'white')).toBe('f2');
    expect(stepBoardSquare('e2', 'ArrowUp', 'black')).toBe('e1');
    expect(stepBoardSquare('e2', 'ArrowRight', 'black')).toBe('d2');
    expect(stepBoardSquare('a1', 'ArrowLeft', 'white')).toBe('a1');
    expect(stepBoardSquare('h8', 'ArrowUp', 'white')).toBe('h8');
  });

  it('parses legal SAN and UCI keyboard moves and rejects illegal moves', () => {
    expect(parseKeyboardMove(START_FEN, 'e4')).toBe('e2e4');
    expect(parseKeyboardMove(START_FEN, 'Nf3')).toBe('g1f3');
    expect(parseKeyboardMove(START_FEN, 'e2e4')).toBe('e2e4');
    expect(parseKeyboardMove(START_FEN, 'e5')).toBeNull();
    expect(parseKeyboardMove(START_FEN, 'nonsense')).toBeNull();

    // Castling normalization (White can castle kingside; chessops canonical UCI is king-captures-rook)
    const castleFen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
    expect(parseKeyboardMove(castleFen, 'O-O')).toBe('e1h1');
    expect(parseKeyboardMove(castleFen, '0-0')).toBe('e1h1');
    expect(parseKeyboardMove(castleFen, 'e1g1')).toBe('e1h1');
  });
});
