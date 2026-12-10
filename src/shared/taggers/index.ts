import { parseFen } from 'chessops/fen';
import type { Color, Role } from 'chessops/types';
import type { GamePhase, MistakeTagId, PawnStructureId } from '../types';
import { classifyPawnStructure } from './pawnStructure';
import { detectPositionalTag } from './positional';
import { detectStructuralTag } from './structural';
import { detectTacticalTag } from './tactical';

export { classifyPawnStructure } from './pawnStructure';
export { detectTacticalTag, type TacticalDetectionInput } from './tactical';
export { detectStructuralTag, type StructuralDetectionInput } from './structural';
export {
  detectPositionalTag,
  type PositionalDetectionInput,
  type PositionalDetectionResult,
  type PositionalFeatureDeltas,
} from './positional';
export {
  wilsonLowerBound,
  cohensKappa,
  gwetsAc1,
  evaluateTagGate,
  isTagAutoDisabled,
  GOLDEN_SET_MIN_SAMPLES,
  GOLDEN_SET_MIN_WILSON_LB,
  GOLDEN_SET_MIN_KAPPA,
  GOLDEN_SET_MIN_FIRING_RATE,
  AUTO_DISABLE_MIN_SHOWN,
  AUTO_DISABLE_MIN_PRECISION,
  type TagGateInput,
  type TagGateResult,
} from './goldenSet';

const NON_PAWN_VALUES: Record<Role, number> = {
  pawn: 0,
  knight: 3,
  bishop: 3,
  rook: 5,
  queen: 9,
  king: 0,
};

/**
 * Classifies the game phase (`'opening' | 'middlegame' | 'endgame'`) from FEN material and ply.
 */
export function detectGamePhase(fen: string, ply: number): GamePhase {
  const parsed = parseFen(fen);
  if (parsed.isErr) {
    return ply <= 20 ? 'opening' : 'middlegame';
  }
  const board = parsed.value.board;

  let whiteMat = 0;
  let blackMat = 0;
  let nonPawnPieces = 0;

  for (const [, piece] of board) {
    const val = NON_PAWN_VALUES[piece.role];
    if (val > 0) {
      nonPawnPieces++;
      if (piece.color === 'white') whiteMat += val;
      else blackMat += val;
    }
  }

  const noQueens = board.queen.isEmpty();
  if ((noQueens && whiteMat <= 13 && blackMat <= 13) || whiteMat + blackMat <= 18 || nonPawnPieces <= 4) {
    return 'endgame';
  }

  if (ply <= 20 && nonPawnPieces >= 10 && whiteMat >= 20 && blackMat >= 20) {
    return 'opening';
  }

  return 'middlegame';
}

export interface ClassifyMistakeInput {
  fenBefore: string;
  playedUci: string;
  moverColor: Color;
  ply: number;
  winPctDrop: number;
  pvUci?: readonly string[];
  bestPvUci?: readonly string[];
  scoreMateAfter?: number | null;
}

export interface ClassifyMistakeResult {
  tagId: MistakeTagId;
  isQuietLoss: boolean;
  phase: GamePhase;
  pawnStructure: PawnStructureId;
}

/**
 * Runs the full mistake classification pipeline:
 * 1. Tactical detectors (Phase 2)
 * 2. Structural detectors (Phase 2)
 * 3. Quiet-loss positional delta taggers (Phase 3)
 * 4. Fallback to `'unclassified'`
 */
export function classifyMistakePosition(input: ClassifyMistakeInput): ClassifyMistakeResult {
  const phase = detectGamePhase(input.fenBefore, input.ply);
  const pawnStructure = classifyPawnStructure(input.fenBefore);

  const tacticalTag = detectTacticalTag({
    fenBefore: input.fenBefore,
    playedUci: input.playedUci,
    moverColor: input.moverColor,
    pvUci: input.pvUci,
    scoreMateAfter: input.scoreMateAfter,
    winPctDrop: input.winPctDrop,
  });

  if (tacticalTag !== null) {
    return {
      tagId: tacticalTag,
      isQuietLoss: false,
      phase,
      pawnStructure,
    };
  }

  const structuralTag = detectStructuralTag({
    fenBefore: input.fenBefore,
    playedUci: input.playedUci,
    moverColor: input.moverColor,
    ply: input.ply,
  });

  if (structuralTag !== null) {
    return {
      tagId: structuralTag,
      isQuietLoss: false,
      phase,
      pawnStructure,
    };
  }

  const positionalResult = detectPositionalTag({
    fenBefore: input.fenBefore,
    playedUci: input.playedUci,
    moverColor: input.moverColor,
    winPctDrop: input.winPctDrop,
    pvUci: input.pvUci,
    bestPvUci: input.bestPvUci,
  });

  return {
    tagId: positionalResult.tagId ?? 'unclassified',
    isQuietLoss: positionalResult.isQuietLoss,
    phase,
    pawnStructure,
  };
}
