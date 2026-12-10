import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { SquareSet } from 'chessops/squareSet';
import type { Color } from 'chessops/types';
import { opposite, parseUci, squareFile, squareRank } from 'chessops/util';
import type { StructuralTagId } from '../types';

export interface StructuralDetectionInput {
  fenBefore: string;
  playedUci: string;
  moverColor: Color;
  ply: number;
}

function parseChess(fen: string): Chess | null {
  const setup = parseFen(fen);
  if (setup.isErr) return null;
  const pos = Chess.fromSetup(setup.value);
  if (pos.isErr) return null;
  return pos.value;
}

function pawnCountsByFile(pawns: SquareSet): number[] {
  const counts = [0, 0, 0, 0, 0, 0, 0, 0];
  for (const sq of pawns) {
    const f = squareFile(sq);
    counts[f] = (counts[f] ?? 0) + 1;
  }
  return counts;
}

function countIsolatedPawns(pawns: SquareSet): number {
  const counts = pawnCountsByFile(pawns);
  let isolated = 0;
  for (let f = 0; f < 8; f++) {
    const c = counts[f] ?? 0;
    if (c === 0) continue;
    const left = f > 0 ? (counts[f - 1] ?? 0) : 0;
    const right = f < 7 ? (counts[f + 1] ?? 0) : 0;
    if (left === 0 && right === 0) {
      isolated += c;
    }
  }
  return isolated;
}

function countDoubledPawns(pawns: SquareSet): number {
  const counts = pawnCountsByFile(pawns);
  let doubled = 0;
  for (let f = 0; f < 8; f++) {
    const c = counts[f] ?? 0;
    if (c > 1) {
      doubled += c - 1;
    }
  }
  return doubled;
}

function countPassedPawns(pawns: SquareSet, oppPawns: SquareSet, color: Color): number {
  let passed = 0;
  for (const sq of pawns) {
    const f = squareFile(sq);
    const r = squareRank(sq);
    let blocked = false;
    for (const oppSq of oppPawns) {
      const of = squareFile(oppSq);
      const or = squareRank(oppSq);
      if (Math.abs(of - f) <= 1) {
        if (color === 'white' ? or > r : or < r) {
          blocked = true;
          break;
        }
      }
    }
    if (!blocked) {
      passed++;
    }
  }
  return passed;
}

/**
 * Checks whether `moverColor` has an uncastled king in the center after move 10 (`ply >= 20`)
 * with an open center (at least one of d/e files has no pawns, or d+e have no friendly pawns).
 */
function isUncastledKingOpenCenterAfter10(pos: Chess, moverColor: Color, ply: number): boolean {
  if (ply < 20) return false;
  const kingSq = pos.board.kingOf(moverColor);
  if (kingSq === undefined) return false;

  const backRank = moverColor === 'white' ? 0 : 7;
  const kf = squareFile(kingSq);
  const kr = squareRank(kingSq);

  // King still in central files (d or e) on back rank, or still holding castling rights
  const inCenterOnBackRank = kr === backRank && (kf === 3 || kf === 4);
  const hasCastlingRights = (pos.castles.castlingRights.intersect(SquareSet.backrank(moverColor))).nonEmpty();
  if (!inCenterOnBackRank && !hasCastlingRights) {
    return false;
  }

  const allPawns = pos.board.pawn;
  const dFilePawns = allPawns.intersect(SquareSet.fromFile(3));
  const eFilePawns = allPawns.intersect(SquareSet.fromFile(4));

  // Center is open if either d-file or e-file is completely open of pawns,
  // or moverColor has no pawns on both d and e files.
  if (dFilePawns.isEmpty() || eFilePawns.isEmpty()) {
    return true;
  }
  const friendlyPawns = pos.board.pieces(moverColor, 'pawn');
  const friendlyCentral = friendlyPawns.intersect(SquareSet.fromFile(3).union(SquareSet.fromFile(4)));
  return friendlyCentral.isEmpty();
}

/**
 * Clean-room detector for the 4 Phase 2 structural mistake tags:
 * - `uncastled_king_open_center_after_10`
 * - `isolated_pawn_created`
 * - `doubled_pawns_created`
 * - `passed_pawn_allowed`
 */
export function detectStructuralTag(input: StructuralDetectionInput): StructuralTagId | null {
  const posBefore = parseChess(input.fenBefore);
  if (!posBefore) return null;

  const move = parseUci(input.playedUci);
  if (!move || !posBefore.isLegal(move)) return null;

  const posAfter = posBefore.clone();
  posAfter.play(move);

  const mover = input.moverColor;
  const opp = opposite(mover);

  const moverPawnsBefore = posBefore.board.pieces(mover, 'pawn');
  const moverPawnsAfter = posAfter.board.pieces(mover, 'pawn');
  const oppPawnsBefore = posBefore.board.pieces(opp, 'pawn');
  const oppPawnsAfter = posAfter.board.pieces(opp, 'pawn');

  // 1. Passed pawn allowed
  if (countPassedPawns(oppPawnsAfter, moverPawnsAfter, opp) > countPassedPawns(oppPawnsBefore, moverPawnsBefore, opp)) {
    return 'passed_pawn_allowed';
  }

  // 2. Isolated pawn created
  if (countIsolatedPawns(moverPawnsAfter) > countIsolatedPawns(moverPawnsBefore)) {
    return 'isolated_pawn_created';
  }

  // 3. Doubled pawns created
  if (countDoubledPawns(moverPawnsAfter) > countDoubledPawns(moverPawnsBefore)) {
    return 'doubled_pawns_created';
  }

  // 4. Uncastled king with open center after move 10
  if (isUncastledKingOpenCenterAfter10(posAfter, mover, input.ply)) {
    return 'uncastled_king_open_center_after_10';
  }

  return null;
}
