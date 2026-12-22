import { Chess, normalizeMove } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { parseSan } from 'chessops/san';
import { makeUci, parseUci } from 'chessops/util';
import { normalizeCastlingUci } from './analysis';

const FILES = 'abcdefgh';

/**
 * Steps a chess square cursor (`a1`-`h8`) by one step in arrow-key direction,
 * accounting for board orientation (`white` or `black` at bottom).
 */
export function stepBoardSquare(
  square: string,
  key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight',
  orientation: 'white' | 'black' = 'white',
): string {
  const fileIdx = FILES.indexOf(square[0] ?? 'e');
  const rankNum = Number(square[1] ?? '4');
  const safeFile = fileIdx >= 0 && fileIdx < 8 ? fileIdx : 4;
  const safeRank = Number.isInteger(rankNum) && rankNum >= 1 && rankNum <= 8 ? rankNum : 4;

  const sign = orientation === 'white' ? 1 : -1;
  let nextFile = safeFile;
  let nextRank = safeRank;

  if (key === 'ArrowRight') nextFile += sign;
  else if (key === 'ArrowLeft') nextFile -= sign;
  else if (key === 'ArrowUp') nextRank += sign;
  else if (key === 'ArrowDown') nextRank -= sign;

  nextFile = Math.max(0, Math.min(7, nextFile));
  nextRank = Math.max(1, Math.min(8, nextRank));

  return `${FILES[nextFile]}${nextRank}`;
}

/**
 * Parses a legal move typed in SAN (e.g. `Nf3`, `O-O`, `e4`) or UCI (e.g. `e2e4`, `e7e8q`)
 * against the given FEN position and returns normalized UCI or `null` if illegal/invalid.
 */
export function parseKeyboardMove(fen: string, rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const setupRes = parseFen(fen);
  if (setupRes.isErr) return null;
  const posRes = Chess.fromSetup(setupRes.value);
  if (posRes.isErr) return null;
  const pos = posRes.value;

  // Normalize castling notation zeros -> O
  const sanCandidate = trimmed.replace(/^0-0-0([+#!?]*)$/, 'O-O-O$1').replace(/^0-0([+#!?]*)$/, 'O-O$1');
  const sanMove = parseSan(pos, sanCandidate);
  if (sanMove && pos.isLegal(sanMove)) {
    return normalizeCastlingUci(fen, makeUci(sanMove));
  }

  const uciCandidate = trimmed.toLowerCase();
  if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uciCandidate)) {
    const uciMove = parseUci(uciCandidate);
    if (uciMove) {
      const normMove = normalizeMove(pos, uciMove);
      if (pos.isLegal(normMove)) {
        return normalizeCastlingUci(fen, makeUci(normMove));
      }
    }
  }

  return null;
}
