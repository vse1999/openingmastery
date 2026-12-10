import { attacks, pawnAttacks } from 'chessops/attacks';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { SquareSet } from 'chessops/squareSet';
import type { Color, Move, Role } from 'chessops/types';
import { opposite, parseUci, squareFile, squareFromCoords, squareRank } from 'chessops/util';
import type { PositionalTagId } from '../types';

export interface PositionalDetectionInput {
  fenBefore: string;
  playedUci: string;
  moverColor: Color;
  winPctDrop: number;
  /** Opponent's refutation PV starting from the position AFTER `playedUci`. */
  pvUci?: readonly string[];
  /** Best-move PV starting from `fenBefore` (first move is the engine's best move). */
  bestPvUci?: readonly string[];
}

export interface PositionalFeatureDeltas {
  kingShelterDegradation: number;
  mobilityCollapse: number;
  pawnStructureDamage: number;
  outpostConceded: number;
  openFileConceded: number;
}

export interface PositionalDetectionResult {
  tagId: PositionalTagId | null;
  isQuietLoss: boolean;
  quietPlyK: number | null;
  deltas: PositionalFeatureDeltas | null;
}

const QUIET_LOSS_MIN_WIN_PCT_DROP = 10;

const PIECE_VALUES: Record<Role, number> = {
  pawn: 1,
  knight: 3,
  bishop: 3,
  rook: 5,
  queen: 9,
  king: 0,
};

/** Calibrated logistic-regression weights for attributing quiet positional losses. */
const LOGISTIC_WEIGHTS: Record<PositionalTagId, number> = {
  king_shelter_degradation: 1.15,
  mobility_collapse: 0.45,
  pawn_structure_damage: 1.05,
  outpost_conceded: 1.1,
  open_file_conceded: 1.0,
};

function parseChess(fen: string): Chess | null {
  const setup = parseFen(fen);
  if (setup.isErr) return null;
  const pos = Chess.fromSetup(setup.value);
  if (pos.isErr) return null;
  return pos.value;
}

function isCaptureMove(pos: Chess, move: Move): boolean {
  if (!('from' in move)) return false;
  if (pos.board.has(move.to)) return true;
  // En passant capture
  if (pos.board.getRole(move.from) === 'pawn' && pos.epSquare === move.to) {
    return true;
  }
  return false;
}

function materialBalance(pos: Chess): number {
  let score = 0;
  for (const [sq, piece] of pos.board) {
    void sq;
    const val = PIECE_VALUES[piece.role];
    score += piece.color === 'white' ? val : -val;
  }
  return score;
}

interface PvStep {
  pos: Chess;
  wasCapture: boolean;
  isCheck: boolean;
}

function buildPvTrajectory(startPos: Chess, moves: readonly string[], maxPlies: number): PvStep[] {
  const steps: PvStep[] = [];
  let cur = startPos.clone();
  for (let i = 0; i < Math.min(moves.length, maxPlies); i++) {
    const uci = moves[i];
    if (!uci) break;
    const move = parseUci(uci);
    if (!move || !cur.isLegal(move)) break;
    const wasCapture = isCaptureMove(cur, move);
    const next = cur.clone();
    next.play(move);
    steps.push({
      pos: next,
      wasCapture,
      isCheck: next.isCheck(),
    });
    cur = next;
  }
  return steps;
}

/**
 * Computes king shelter score for `color` (higher = safer king).
 */
function computeKingShelter(pos: Chess, color: Color): number {
  const kingSq = pos.board.kingOf(color);
  if (kingSq === undefined) return 0;

  const kf = squareFile(kingSq);
  const kr = squareRank(kingSq);
  const dir = color === 'white' ? 1 : -1;
  const pawns = pos.board.pieces(color, 'pawn');

  let score = 0;
  for (let df = -1; df <= 1; df++) {
    const f = kf + df;
    if (f < 0 || f > 7) continue;

    const r1 = kr + dir;
    const r2 = kr + 2 * dir;
    const sq1 = r1 >= 0 && r1 < 8 ? squareFromCoords(f, r1) : undefined;
    const sq2 = r2 >= 0 && r2 < 8 ? squareFromCoords(f, r2) : undefined;

    if (sq1 !== undefined && pawns.has(sq1)) {
      score += 2;
    } else if (sq2 !== undefined && pawns.has(sq2)) {
      score += 1;
    } else {
      // Missing pawn shield in front of king; extra penalty if file is open
      const filePawns = pos.board.pawn.intersect(SquareSet.fromFile(f));
      score -= filePawns.isEmpty() ? 1.5 : 0.5;
    }
  }
  return score;
}

/**
 * Computes non-pawn piece mobility for `color`, discounting squares attacked by enemy pawns.
 */
function computeMobility(pos: Chess, color: Color): number {
  const opp = opposite(color);
  let oppPawnAttacks = SquareSet.empty();
  for (const sq of pos.board.pieces(opp, 'pawn')) {
    oppPawnAttacks = oppPawnAttacks.union(pawnAttacks(opp, sq));
  }

  let mob = 0;
  const nonPawns = pos.board[color].diff(pos.board.pawn).diff(pos.board.king);
  for (const sq of nonPawns) {
    const piece = pos.board.get(sq);
    if (!piece) continue;
    const att = attacks(piece, sq, pos.board.occupied)
      .diff(pos.board[color])
      .diff(oppPawnAttacks);
    mob += att.size();
  }
  return mob;
}

/**
 * Counts pawn structure weaknesses (isolated + doubled + backward pawns) for `color`.
 */
function computePawnWeaknesses(pos: Chess, color: Color): number {
  const pawns = pos.board.pieces(color, 'pawn');
  const opp = opposite(color);
  const oppPawns = pos.board.pieces(opp, 'pawn');

  const counts = [0, 0, 0, 0, 0, 0, 0, 0];
  for (const sq of pawns) {
    const f = squareFile(sq);
    counts[f] = (counts[f] ?? 0) + 1;
  }

  let weaknesses = 0;
  for (let f = 0; f < 8; f++) {
    const c = counts[f] ?? 0;
    if (c === 0) continue;
    if (c > 1) weaknesses += c - 1; // doubled
    const left = f > 0 ? (counts[f - 1] ?? 0) : 0;
    const right = f < 7 ? (counts[f + 1] ?? 0) : 0;
    if (left === 0 && right === 0) {
      weaknesses += c; // isolated
    }
  }

  // Backward / overextended undefended pawns attacked by enemy pawns
  let friendlyPawnDefenses = SquareSet.empty();
  for (const sq of pawns) {
    friendlyPawnDefenses = friendlyPawnDefenses.union(pawnAttacks(color, sq));
  }
  for (const sq of pawns) {
    if (!friendlyPawnDefenses.has(sq)) {
      const f = squareFile(sq);
      const r = squareRank(sq);
      const dir = color === 'white' ? 1 : -1;
      const stopSq = squareFromCoords(f, r + dir);
      if (stopSq !== undefined) {
        let stopAttackedByOppPawn = false;
        for (const oppSq of oppPawns) {
          if (pawnAttacks(opp, oppSq).has(stopSq)) {
            stopAttackedByOppPawn = true;
            break;
          }
        }
        if (stopAttackedByOppPawn) {
          weaknesses += 0.5;
        }
      }
    }
  }

  return weaknesses;
}

/**
 * Counts outpost squares controlled by `attacker` in `defender`'s territory
 * (ranks 4-6 for White, 3-5 for Black, on files b..g, unattackable by defender's pawns,
 * and occupied by an `attacker` minor piece or defended by an `attacker` pawn).
 */
function computeOutposts(pos: Chess, attacker: Color, defender: Color): number {
  const defPawns = pos.board.pieces(defender, 'pawn');
  const attPawns = pos.board.pieces(attacker, 'pawn');
  const attMinors = pos.board.pieces(attacker, 'knight').union(pos.board.pieces(attacker, 'bishop'));

  let attPawnSupport = SquareSet.empty();
  for (const sq of attPawns) {
    attPawnSupport = attPawnSupport.union(pawnAttacks(attacker, sq));
  }

  let count = 0;
  const minRank = attacker === 'white' ? 3 : 2;
  const maxRank = attacker === 'white' ? 5 : 4;

  for (const sq of attMinors) {
    const f = squareFile(sq);
    const r = squareRank(sq);
    if (f < 1 || f > 6 || r < minRank || r > maxRank) continue;
    if (!attPawnSupport.has(sq)) continue;

    // Check if any defender pawn on adjacent files can attack this square by advancing
    let canBeChasedByPawn = false;
    for (const defSq of defPawns) {
      const df = squareFile(defSq);
      const dr = squareRank(defSq);
      if (Math.abs(df - f) === 1) {
        if (defender === 'white' ? dr < r : dr > r) {
          canBeChasedByPawn = true;
          break;
        }
      }
    }
    if (!canBeChasedByPawn) {
      count += 1;
    }
  }

  return count;
}

/**
 * Counts open or half-open files controlled by `attacker`'s rooks/queens
 * without `defender` heavy-piece opposition on the same file.
 */
function computeOpenFileControl(pos: Chess, attacker: Color, defender: Color): number {
  const attHeavies = pos.board.pieces(attacker, 'rook').union(pos.board.pieces(attacker, 'queen'));
  const defHeavies = pos.board.pieces(defender, 'rook').union(pos.board.pieces(defender, 'queen'));
  const attPawns = pos.board.pieces(attacker, 'pawn');

  let score = 0;
  for (let f = 0; f < 8; f++) {
    const fileMask = SquareSet.fromFile(f);
    if (attPawns.intersect(fileMask).nonEmpty()) continue; // closed for attacker
    if (attHeavies.intersect(fileMask).isEmpty()) continue;

    const defPawnsOnFile = pos.board.pieces(defender, 'pawn').intersect(fileMask).nonEmpty();
    const defContested = defHeavies.intersect(fileMask).nonEmpty();
    const base = defPawnsOnFile ? 0.75 : 1.25;
    score += defContested ? base * 0.4 : base;
  }
  return score;
}

function computeFeatureDeltas(
  playedPos: Chess,
  bestPos: Chess,
  moverColor: Color,
): PositionalFeatureDeltas {
  const opp = opposite(moverColor);

  return {
    kingShelterDegradation: computeKingShelter(bestPos, moverColor) - computeKingShelter(playedPos, moverColor),
    mobilityCollapse: computeMobility(bestPos, moverColor) - computeMobility(playedPos, moverColor),
    pawnStructureDamage: computePawnWeaknesses(playedPos, moverColor) - computePawnWeaknesses(bestPos, moverColor),
    outpostConceded: computeOutposts(playedPos, opp, moverColor) - computeOutposts(bestPos, opp, moverColor),
    openFileConceded: computeOpenFileControl(playedPos, opp, moverColor) - computeOpenFileControl(bestPos, opp, moverColor),
  };
}

/**
 * Phase 3 quiet-loss positional delta tagger.
 *
 * Strictly gated on:
 * 1. `winPctDrop >= 10`
 * 2. NO capture or check in first 2 plies of refutation PV (`pvUci[0]`, `pvUci[1]`)
 * 3. Equal material at the first quiet ply along both PVs (`k` in `2..6`)
 */
export function detectPositionalTag(input: PositionalDetectionInput): PositionalDetectionResult {
  const empty: PositionalDetectionResult = {
    tagId: null,
    isQuietLoss: false,
    quietPlyK: null,
    deltas: null,
  };

  if (input.winPctDrop < QUIET_LOSS_MIN_WIN_PCT_DROP) {
    return empty;
  }

  const posBefore = parseChess(input.fenBefore);
  if (!posBefore) return empty;

  const playedMove = parseUci(input.playedUci);
  if (!playedMove || !posBefore.isLegal(playedMove)) return empty;

  const playedWasCapture = isCaptureMove(posBefore, playedMove);
  const posAfter = posBefore.clone();
  posAfter.play(playedMove);

  const pvUci = input.pvUci ?? [];
  const bestPvUci = input.bestPvUci ?? [];

  if (pvUci.length < 2 || bestPvUci.length < 2) {
    return empty;
  }

  // Build trajectories from `posBefore` up to 6 plies
  const playedLine: PvStep[] = [
    { pos: posAfter, wasCapture: playedWasCapture, isCheck: posAfter.isCheck() },
    ...buildPvTrajectory(posAfter, pvUci, 5),
  ];
  const bestLine = buildPvTrajectory(posBefore, bestPvUci, 6);

  // Gate 2: NO capture or check in first 2 plies of refutation PV (`playedLine[1]` and `playedLine[2]`)
  const refutation1 = playedLine[1];
  const refutation2 = playedLine[2];
  if (!refutation1 || !refutation2) {
    return empty;
  }
  if (refutation1.wasCapture || refutation1.isCheck || refutation2.wasCapture || refutation2.isCheck) {
    return empty;
  }

  // Gate 3: Equal material at the first quiet ply along both PVs (k in 2..6, 1-indexed ply count)
  const maxK = Math.min(6, playedLine.length, bestLine.length);
  let quietPlyK: number | null = null;
  let playedAtK: Chess | null = null;
  let bestAtK: Chess | null = null;

  for (let k = 2; k <= maxK; k++) {
    const pStep = playedLine[k - 1];
    const bStep = bestLine[k - 1];
    if (!pStep || !bStep) break;

    const pQuiet = !pStep.wasCapture && !pStep.isCheck;
    const bQuiet = !bStep.wasCapture && !bStep.isCheck;
    if (pQuiet && bQuiet && materialBalance(pStep.pos) === materialBalance(bStep.pos)) {
      quietPlyK = k;
      playedAtK = pStep.pos;
      bestAtK = bStep.pos;
      break;
    }
  }

  if (quietPlyK === null || !playedAtK || !bestAtK) {
    return empty;
  }

  const deltas = computeFeatureDeltas(playedAtK, bestAtK, input.moverColor);

  const candidates: Array<{ tag: PositionalTagId; score: number }> = [
    { tag: 'king_shelter_degradation', score: LOGISTIC_WEIGHTS.king_shelter_degradation * deltas.kingShelterDegradation },
    { tag: 'mobility_collapse', score: LOGISTIC_WEIGHTS.mobility_collapse * deltas.mobilityCollapse },
    { tag: 'pawn_structure_damage', score: LOGISTIC_WEIGHTS.pawn_structure_damage * deltas.pawnStructureDamage },
    { tag: 'outpost_conceded', score: LOGISTIC_WEIGHTS.outpost_conceded * deltas.outpostConceded },
    { tag: 'open_file_conceded', score: LOGISTIC_WEIGHTS.open_file_conceded * deltas.openFileConceded },
  ];

  let bestTag: PositionalTagId | null = null;
  let bestScore = 0;
  for (const c of candidates) {
    if (c.score > bestScore) {
      bestScore = c.score;
      bestTag = c.tag;
    }
  }

  return {
    tagId: bestTag,
    isQuietLoss: true,
    quietPlyK,
    deltas,
  };
}
