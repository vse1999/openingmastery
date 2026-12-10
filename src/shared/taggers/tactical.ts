import {
  attacks,
  between,
  bishopAttacks,
  kingAttacks,
  queenAttacks,
  rookAttacks,
} from 'chessops/attacks';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { SquareSet } from 'chessops/squareSet';
import type { Color, Piece, Role, Square } from 'chessops/types';
import { opposite, parseUci, squareRank } from 'chessops/util';
import type { TacticalTagId } from '../types';

export interface TacticalDetectionInput {
  fenBefore: string;
  playedUci: string;
  moverColor: Color;
  pvUci?: readonly string[];
  scoreMateAfter?: number | null;
  winPctDrop?: number;
}

const PIECE_VALUES: Record<Role, number> = {
  pawn: 1,
  knight: 3,
  bishop: 3,
  rook: 5,
  queen: 9,
  king: 100,
};

function parseChess(fen: string): Chess | null {
  const setup = parseFen(fen);
  if (setup.isErr) return null;
  const pos = Chess.fromSetup(setup.value);
  if (pos.isErr) return null;
  return pos.value;
}

function cloneAndPlayUci(pos: Chess, uci: string): Chess | null {
  const move = parseUci(uci);
  if (!move || !pos.isLegal(move)) return null;
  const next = pos.clone();
  next.play(move);
  return next;
}

/**
 * Returns all squares of `attackerColor` pieces that attack `sq` given `occupied`.
 */
function attackersTo(pos: Chess, sq: Square, attackerColor: Color, occupied = pos.board.occupied): SquareSet {
  return pos
    .kingAttackers(sq, attackerColor, occupied)
    .union(kingAttacks(sq).intersect(pos.board.pieces(attackerColor, 'king')));
}

/**
 * Returns the minimum piece value among `squares` on `pos.board`, or `Infinity` if empty.
 */
function minPieceValue(pos: Chess, squares: SquareSet): number {
  let min = Infinity;
  for (const sq of squares) {
    const role = pos.board.getRole(sq);
    if (role) {
      const val = PIECE_VALUES[role];
      if (val < min) min = val;
    }
  }
  return min;
}

/**
 * Checks if `sq` is safe for a piece of `pieceColor` and `pieceRole` to stand on in `pos`.
 * A square is unsafe if an opponent piece of lower value attacks it, or any opponent attacks it while undefended.
 */
function isSquareSafeFor(
  pos: Chess,
  sq: Square,
  pieceColor: Color,
  pieceRole: Role,
  selfSq: Square,
  occupiedWithoutSelf: SquareSet,
): boolean {
  const opp = opposite(pieceColor);
  const oppAttackers = attackersTo(pos, sq, opp, occupiedWithoutSelf);
  if (oppAttackers.isEmpty()) return true;

  const pieceVal = PIECE_VALUES[pieceRole];
  const minAttVal = minPieceValue(pos, oppAttackers);
  if (minAttVal < pieceVal) return false;

  const friendlyDefenders = attackersTo(pos, sq, pieceColor, occupiedWithoutSelf).without(selfSq);
  return friendlyDefenders.nonEmpty();
}

/**
 * 1. Back-rank mate:
 * Opponent's refutation PV (within 1-3 moves) delivers checkmate on `moverColor`'s back rank
 * with a rook/queen while `moverColor`'s king is trapped behind its own pawns/pieces.
 */
function isBackRankMatePosition(pos: Chess, matedColor: Color): boolean {
  if (!pos.isCheckmate()) return false;
  const kingSq = pos.board.kingOf(matedColor);
  if (kingSq === undefined) return false;

  const backRank = matedColor === 'white' ? 0 : 7;
  if (squareRank(kingSq) !== backRank) return false;

  const escapeRank = matedColor === 'white' ? 1 : 6;
  const opp = opposite(matedColor);
  const checkers = pos.kingAttackers(kingSq, opp, pos.board.occupied);
  if (checkers.isEmpty()) return false;

  // At least one checker must be a rook or queen on the back rank
  let hasBackRankSlider = false;
  for (const chkSq of checkers) {
    const role = pos.board.getRole(chkSq);
    if ((role === 'rook' || role === 'queen') && squareRank(chkSq) === backRank) {
      hasBackRankSlider = true;
      break;
    }
  }
  if (!hasBackRankSlider) return false;

  // Count friendly pieces (especially pawns) blocking the escape rank in front of the king
  const kingFile = kingSq & 7;
  let blockedFrontSquares = 0;
  let totalFrontSquares = 0;
  for (let df = -1; df <= 1; df++) {
    const f = kingFile + df;
    if (f < 0 || f > 7) continue;
    totalFrontSquares++;
    const frontSq = (escapeRank << 3) | f;
    if (pos.board[matedColor].has(frontSq)) {
      blockedFrontSquares++;
    }
  }
  return totalFrontSquares >= 2 && blockedFrontSquares >= 2;
}

function detectBackRankMate(posAfter: Chess, moverColor: Color, pvUci: readonly string[]): boolean {
  let cur = posAfter.clone();
  const maxPlies = Math.min(pvUci.length, 5);
  for (let i = 0; i < maxPlies; i++) {
    const uci = pvUci[i];
    if (!uci) break;
    const next = cloneAndPlayUci(cur, uci);
    if (!next) break;
    cur = next;
    if (isBackRankMatePosition(cur, moverColor)) {
      return true;
    }
  }
  return false;
}

/**
 * 2. Mate in <= 3:
 * Engine reports mate in <= 3 against `moverColor`, or PV reaches checkmate within 5 plies.
 */
function detectMateInLe3(
  posAfter: Chess,
  moverColor: Color,
  pvUci: readonly string[],
  scoreMateAfter: number | null | undefined,
): boolean {
  if (scoreMateAfter !== null && scoreMateAfter !== undefined && scoreMateAfter !== 0) {
    const mateAgainstMover = moverColor === 'white' ? scoreMateAfter < 0 : scoreMateAfter > 0;
    if (mateAgainstMover && Math.abs(scoreMateAfter) <= 3) {
      return true;
    }
  }

  let cur = posAfter.clone();
  const maxPlies = Math.min(pvUci.length, 5);
  for (let i = 0; i < maxPlies; i++) {
    const uci = pvUci[i];
    if (!uci) break;
    const next = cloneAndPlayUci(cur, uci);
    if (!next) break;
    cur = next;
    if (cur.isCheckmate() && cur.turn === moverColor) {
      return true;
    }
  }
  return false;
}

/**
 * 3. Discovered attack:
 * Opponent's refutation `pvUci[0]` moves a piece from `from`, unblocking a ray of a friendly
 * sliding piece behind `from` onto a valuable `moverColor` target.
 */
function detectDiscoveredAttack(
  posAfter: Chess,
  moverColor: Color,
  pvUci: readonly string[],
): boolean {
  const firstUci = pvUci[0];
  if (!firstUci) return false;
  const move = parseUci(firstUci);
  if (!move || !('from' in move) || !posAfter.isLegal(move)) return false;

  const opp = opposite(moverColor);
  const from = move.from;
  const to = move.to;

  const posNext = posAfter.clone();
  posNext.play(move);

  // Check if any opponent slider (not the moved piece on `to`) now attacks a valuable moverColor piece
  // through `from` (i.e. `from` was blocking the ray in `posAfter`).
  const oppSliders = posNext.board
    .pieces(opp, 'bishop')
    .union(posNext.board.pieces(opp, 'rook'))
    .union(posNext.board.pieces(opp, 'queen'))
    .without(to);

  for (const sliderSq of oppSliders) {
    const sliderPiece = posNext.board.get(sliderSq);
    if (!sliderPiece) continue;

    const newAttacks = attacks(sliderPiece, sliderSq, posNext.board.occupied);
    const oldAttacks = attacks(sliderPiece, sliderSq, posAfter.board.occupied);
    const newlyExposed = newAttacks.diff(oldAttacks);

    for (const targetSq of newlyExposed) {
      if (!posNext.board[moverColor].has(targetSq)) continue;
      if (!between(sliderSq, targetSq).has(from)) continue;
      const targetRole = posNext.board.getRole(targetSq);
      if (!targetRole || targetRole === 'pawn') continue;
      if (targetRole === 'king' || targetRole === 'queen' || targetRole === 'rook') {
        return true;
      }
      // Minor piece: count if undefended or if moved piece also threatens something
      const defenders = attackersTo(posNext, targetSq, moverColor);
      if (defenders.isEmpty()) return true;
    }
  }

  return false;
}

/**
 * 4. Fork:
 * Opponent's move `pvUci[0]` (or `pvUci[2]`) places a piece on `to` attacking >= 2
 * valuable `moverColor` targets simultaneously.
 */
function isForkingMove(posBeforeMove: Chess, moveUci: string, moverColor: Color): boolean {
  const move = parseUci(moveUci);
  if (!move || !('from' in move) || !posBeforeMove.isLegal(move)) return false;

  const opp = opposite(moverColor);
  const posAfterMove = posBeforeMove.clone();
  posAfterMove.play(move);

  const piece: Piece | undefined = posAfterMove.board.get(move.to);
  if (!piece || piece.color !== opp) return false;

  const att = attacks(piece, move.to, posAfterMove.board.occupied);
  const attackerVal = PIECE_VALUES[piece.role];

  // Check if the forking piece itself is immediately capturable for a loss
  const oppDefenders = attackersTo(posAfterMove, move.to, opp);
  const moverAttackers = attackersTo(posAfterMove, move.to, moverColor);
  const isSafeOrProtected =
    moverAttackers.isEmpty() ||
    (oppDefenders.nonEmpty() && minPieceValue(posAfterMove, moverAttackers) >= attackerVal);

  let valuableTargets = 0;
  let hasRoyalTarget = false;

  for (const targetSq of att) {
    if (!posAfterMove.board[moverColor].has(targetSq)) continue;
    const targetRole = posAfterMove.board.getRole(targetSq);
    if (!targetRole || targetRole === 'pawn') continue;

    if (targetRole === 'king') {
      hasRoyalTarget = true;
      valuableTargets++;
      continue;
    }

    const targetVal = PIECE_VALUES[targetRole];
    const targetDefenders = attackersTo(posAfterMove, targetSq, moverColor);
    if (targetVal > attackerVal || targetDefenders.isEmpty()) {
      valuableTargets++;
    } else if (targetVal === attackerVal && piece.role === 'knight') {
      valuableTargets++;
    }
  }

  if (valuableTargets < 2) return false;
  if (hasRoyalTarget) return true;
  return isSafeOrProtected;
}

function detectFork(posAfter: Chess, moverColor: Color, pvUci: readonly string[]): boolean {
  if (pvUci[0] && isForkingMove(posAfter, pvUci[0], moverColor)) {
    return true;
  }
  return false;
}

/**
 * 5. Skewer:
 * After `pvUci[0]`, an `opponent` slider attacks a high-value `moverColor` piece (`frontSq`)
 * behind which lies another `moverColor` piece (`behindSq`) on the same ray.
 */
function detectSkewer(posAfter: Chess, moverColor: Color, pvUci: readonly string[]): boolean {
  const firstUci = pvUci[0];
  if (!firstUci) return false;
  const posNext = cloneAndPlayUci(posAfter, firstUci);
  if (!posNext) return false;

  const opp = opposite(moverColor);
  const oppSliders = posNext.board
    .pieces(opp, 'bishop')
    .union(posNext.board.pieces(opp, 'rook'))
    .union(posNext.board.pieces(opp, 'queen'));

  for (const sliderSq of oppSliders) {
    const sliderPiece = posNext.board.get(sliderSq);
    if (!sliderPiece) continue;

    const directAttacks = attacks(sliderPiece, sliderSq, posNext.board.occupied);
    for (const frontSq of directAttacks) {
      if (!posNext.board[moverColor].has(frontSq)) continue;
      const frontRole = posNext.board.getRole(frontSq);
      if (!frontRole || (frontRole !== 'king' && frontRole !== 'queen' && frontRole !== 'rook')) {
        continue;
      }

      // Remove frontSq from occupied to see what lies behind it along the same ray
      const xrayOccupied = posNext.board.occupied.without(frontSq);
      const xrayAttacks =
        sliderPiece.role === 'bishop'
          ? bishopAttacks(sliderSq, xrayOccupied)
          : sliderPiece.role === 'rook'
            ? rookAttacks(sliderSq, xrayOccupied)
            : queenAttacks(sliderSq, xrayOccupied);

      const behindCandidates = xrayAttacks.diff(directAttacks);
      for (const behindSq of behindCandidates) {
        if (!posNext.board[moverColor].has(behindSq)) continue;
        if (!between(sliderSq, behindSq).has(frontSq)) continue;
        const behindRole = posNext.board.getRole(behindSq);
        if (!behindRole || behindRole === 'pawn') continue;
        if (PIECE_VALUES[frontRole] > PIECE_VALUES[behindRole]) {
          return true;
        }
        // Equal value skewer (e.g. R skewers R -> R? Rare, but Q -> Q/R, K -> anything)
        if (frontRole === 'king') return true;
      }
    }
  }
  return false;
}

/**
 * 6. Pin:
 * In `posAfter` or after `pvUci[0]`, an `opponent` slider pins a `moverColor` piece
 * against a higher-value `moverColor` piece (king, queen, or rook).
 */
function hasPinAgainst(pos: Chess, victimColor: Color): boolean {
  const opp = opposite(victimColor);
  const oppSliders = pos.board
    .pieces(opp, 'bishop')
    .union(pos.board.pieces(opp, 'rook'))
    .union(pos.board.pieces(opp, 'queen'));

  for (const sliderSq of oppSliders) {
    const sliderPiece = pos.board.get(sliderSq);
    if (!sliderPiece) continue;

    const directAttacks = attacks(sliderPiece, sliderSq, pos.board.occupied);
    for (const pinnedSq of directAttacks) {
      if (!pos.board[victimColor].has(pinnedSq)) continue;
      const pinnedRole = pos.board.getRole(pinnedSq);
      if (!pinnedRole || pinnedRole === 'king') continue;

      const xrayOccupied = pos.board.occupied.without(pinnedSq);
      const xrayAttacks =
        sliderPiece.role === 'bishop'
          ? bishopAttacks(sliderSq, xrayOccupied)
          : sliderPiece.role === 'rook'
            ? rookAttacks(sliderSq, xrayOccupied)
            : queenAttacks(sliderSq, xrayOccupied);

      const behindCandidates = xrayAttacks.diff(directAttacks);
      for (const behindSq of behindCandidates) {
        if (!pos.board[victimColor].has(behindSq)) continue;
        if (!between(sliderSq, behindSq).has(pinnedSq)) continue;
        const behindRole = pos.board.getRole(behindSq);
        if (!behindRole) continue;
        if (behindRole === 'king' || PIECE_VALUES[behindRole] > PIECE_VALUES[pinnedRole]) {
          // Absolute pin or relative pin to a higher-value piece
          if (behindRole === 'king' || behindRole === 'queen' || behindRole === 'rook') {
            return true;
          }
        }
      }
    }
  }
  return false;
}

function detectPin(posAfter: Chess, moverColor: Color, pvUci: readonly string[]): boolean {
  if (pvUci[0]) {
    const posNext = cloneAndPlayUci(posAfter, pvUci[0]);
    if (posNext && hasPinAgainst(posNext, moverColor)) {
      return true;
    }
  }
  // Also check if `playedUci` walked into a pin that already exists in `posAfter`
  if (hasPinAgainst(posAfter, moverColor)) {
    return true;
  }
  return false;
}

/**
 * 7. Trapped piece:
 * A `moverColor` non-pawn piece (N, B, R, Q) is attacked in `posAfter` (or after `pvUci[0]`)
 * and has zero safe legal squares to move to.
 */
function hasTrappedPiece(pos: Chess, victimColor: Color): boolean {
  const opp = opposite(victimColor);
  const pieces = pos.board[victimColor].diff(pos.board.pawn).diff(pos.board.king);

  // Build a virtual position with victimColor to move so we can compute legal dests
  const victimTurnPos = pos.clone();
  victimTurnPos.turn = victimColor;

  for (const sq of pieces) {
    const role = pos.board.getRole(sq);
    if (!role || role === 'pawn' || role === 'king') continue;

    // Must be currently attacked by an opponent piece (or threatened by a lower-value piece / undefended)
    const oppAttackers = attackersTo(pos, sq, opp);
    if (oppAttackers.isEmpty()) continue;

    const minAtt = minPieceValue(pos, oppAttackers);
    const defenders = attackersTo(pos, sq, victimColor);
    const isInDanger = minAtt < PIECE_VALUES[role] || defenders.isEmpty();
    if (!isInDanger) continue;

    // Check if the piece has any safe destination square
    const dests = victimTurnPos.dests(sq);
    let hasSafeEscape = false;
    const occWithoutSelf = pos.board.occupied.without(sq);

    for (const destSq of dests) {
      // If capturing an opponent piece of >= equal value, or moving to a safe square
      const capturedRole = pos.board.getRole(destSq);
      if (capturedRole && PIECE_VALUES[capturedRole] >= PIECE_VALUES[role]) {
        hasSafeEscape = true;
        break;
      }
      if (isSquareSafeFor(pos, destSq, victimColor, role, sq, occWithoutSelf)) {
        hasSafeEscape = true;
        break;
      }
    }

    if (!hasSafeEscape && dests.size() <= 2) {
      // Additional check: if it had 0 dests or all dests are unsafe, it's trapped!
      return true;
    }
    if (!hasSafeEscape) {
      return true;
    }
  }
  return false;
}

function detectTrappedPiece(posAfter: Chess, moverColor: Color, pvUci: readonly string[]): boolean {
  if (pvUci[0]) {
    const posNext = cloneAndPlayUci(posAfter, pvUci[0]);
    if (posNext && hasTrappedPiece(posNext, moverColor)) {
      return true;
    }
  }
  return false;
}

/**
 * 8. Hanging piece:
 * In `posAfter`, `moverColor` has a non-pawn piece (N, B, R, Q) that is attacked by `opponent`
 * and either completely undefended OR attacked by a strictly lower-value piece.
 */
function detectHangingPiece(posAfter: Chess, moverColor: Color, pvUci: readonly string[]): boolean {
  const opp = opposite(moverColor);
  const candidates = posAfter.board[moverColor].diff(posAfter.board.pawn).diff(posAfter.board.king);

  // Fast path: if pvUci[0] captures a non-pawn piece that is undefended or worth more than the capturer
  if (pvUci[0]) {
    const move = parseUci(pvUci[0]);
    if (move && 'from' in move) {
      const targetRole = posAfter.board.getRole(move.to);
      const capturerRole = posAfter.board.getRole(move.from);
      if (targetRole && targetRole !== 'pawn' && capturerRole && posAfter.board[moverColor].has(move.to)) {
        const defenders = attackersTo(posAfter, move.to, moverColor);
        if (defenders.isEmpty() || PIECE_VALUES[capturerRole] < PIECE_VALUES[targetRole]) {
          return true;
        }
      }
    }
  }

  for (const sq of candidates) {
    const role = posAfter.board.getRole(sq);
    if (!role || role === 'pawn' || role === 'king') continue;
    const oppAttackers = attackersTo(posAfter, sq, opp);
    if (oppAttackers.isEmpty()) continue;
    const defenders = attackersTo(posAfter, sq, moverColor);
    if (defenders.isEmpty()) return true;
    if (minPieceValue(posAfter, oppAttackers) < PIECE_VALUES[role]) return true;
  }

  return false;
}

/**
 * Runs clean-room tactical detectors on a mistake position and returns the highest-priority
 * matching `TacticalTagId`, or `null` if no tactical motif is detected.
 */
export function detectTacticalTag(input: TacticalDetectionInput): TacticalTagId | null {
  const posBefore = parseChess(input.fenBefore);
  if (!posBefore) return null;

  const posAfter = cloneAndPlayUci(posBefore, input.playedUci);
  if (!posAfter) return null;

  const pvUci = input.pvUci ?? [];

  if (detectBackRankMate(posAfter, input.moverColor, pvUci)) {
    return 'back_rank_mate';
  }
  if (detectMateInLe3(posAfter, input.moverColor, pvUci, input.scoreMateAfter)) {
    return 'mate_in_le_3';
  }
  if (detectDiscoveredAttack(posAfter, input.moverColor, pvUci)) {
    return 'discovered_attack';
  }
  if (detectFork(posAfter, input.moverColor, pvUci)) {
    return 'fork';
  }
  if (detectSkewer(posAfter, input.moverColor, pvUci)) {
    return 'skewer';
  }
  if (detectPin(posAfter, input.moverColor, pvUci)) {
    return 'pin';
  }
  if (detectTrappedPiece(posAfter, input.moverColor, pvUci)) {
    return 'trapped_piece';
  }
  if (detectHangingPiece(posAfter, input.moverColor, pvUci)) {
    return 'hanging_piece';
  }

  return null;
}
