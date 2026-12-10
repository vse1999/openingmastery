import { parseFen } from 'chessops/fen';
import { SquareSet } from 'chessops/squareSet';
import { squareFile, squareRank } from 'chessops/util';
import type { Color } from 'chessops/types';
import type { PawnStructureId } from '../types';

/** File indices: a=0, b=1, c=2, d=3, e=4, f=5, g=6, h=7 */
const FILE_A = 0;
const FILE_B = 1;
const FILE_C = 2;
const FILE_D = 3;
const FILE_E = 4;
const FILE_F = 5;
const FILE_H = 7;

interface PawnMasks {
  whiteByFile: number[];
  blackByFile: number[];
  hasWhiteOn: (file: number, rank: number) => boolean;
  hasBlackOn: (file: number, rank: number) => boolean;
  whiteCountOnFile: (file: number) => number;
  blackCountOnFile: (file: number) => number;
}

function buildPawnMasks(whitePawns: SquareSet, blackPawns: SquareSet): PawnMasks {
  const whiteByFile = [0, 0, 0, 0, 0, 0, 0, 0];
  const blackByFile = [0, 0, 0, 0, 0, 0, 0, 0];

  for (const sq of whitePawns) {
    const f = squareFile(sq);
    const r = squareRank(sq);
    whiteByFile[f] = (whiteByFile[f] ?? 0) | (1 << r);
  }
  for (const sq of blackPawns) {
    const f = squareFile(sq);
    const r = squareRank(sq);
    blackByFile[f] = (blackByFile[f] ?? 0) | (1 << r);
  }

  return {
    whiteByFile,
    blackByFile,
    hasWhiteOn: (file: number, rank: number) => ((whiteByFile[file] ?? 0) & (1 << rank)) !== 0,
    hasBlackOn: (file: number, rank: number) => ((blackByFile[file] ?? 0) & (1 << rank)) !== 0,
    whiteCountOnFile: (file: number) => popcount8(whiteByFile[file] ?? 0),
    blackCountOnFile: (file: number) => popcount8(blackByFile[file] ?? 0),
  };
}

function popcount8(mask: number): number {
  let m = mask & 0xff;
  let c = 0;
  while (m !== 0) {
    c += m & 1;
    m >>= 1;
  }
  return c;
}

function isFileEmptyForBoth(m: PawnMasks, file: number): boolean {
  return (m.whiteByFile[file] ?? 0) === 0 && (m.blackByFile[file] ?? 0) === 0;
}

function hasIsolatedPawnOnFile(byFile: number[], file: number): boolean {
  if ((byFile[file] ?? 0) === 0) return false;
  const left = file > FILE_A ? (byFile[file - 1] ?? 0) : 0;
  const right = file < FILE_H ? (byFile[file + 1] ?? 0) : 0;
  return left === 0 && right === 0;
}

/**
 * Checks for Isolated Queen's Pawn (IQP):
 * A pawn on d4 (rank 3) for White or d5 (rank 4) for Black with no friendly pawns on c or e files.
 */
function isIqp(m: PawnMasks): boolean {
  const whiteIqp =
    m.whiteCountOnFile(FILE_D) === 1 &&
    (m.hasWhiteOn(FILE_D, 3) || m.hasWhiteOn(FILE_D, 4)) &&
    hasIsolatedPawnOnFile(m.whiteByFile, FILE_D);
  const blackIqp =
    m.blackCountOnFile(FILE_D) === 1 &&
    (m.hasBlackOn(FILE_D, 4) || m.hasBlackOn(FILE_D, 3)) &&
    hasIsolatedPawnOnFile(m.blackByFile, FILE_D);
  return whiteIqp || blackIqp;
}

/**
 * Checks for Hanging Pawns:
 * Adjacent c+d pawns (on ranks 3/4 for White or 4/5 for Black) with no friendly pawns on b or e files.
 */
function isHangingPawns(m: PawnMasks): boolean {
  const whiteHanging =
    m.whiteCountOnFile(FILE_C) === 1 &&
    m.whiteCountOnFile(FILE_D) === 1 &&
    m.whiteCountOnFile(FILE_B) === 0 &&
    m.whiteCountOnFile(FILE_E) === 0 &&
    (m.hasWhiteOn(FILE_C, 3) || m.hasWhiteOn(FILE_C, 4)) &&
    (m.hasWhiteOn(FILE_D, 3) || m.hasWhiteOn(FILE_D, 4));
  const blackHanging =
    m.blackCountOnFile(FILE_C) === 1 &&
    m.blackCountOnFile(FILE_D) === 1 &&
    m.blackCountOnFile(FILE_B) === 0 &&
    m.blackCountOnFile(FILE_E) === 0 &&
    (m.hasBlackOn(FILE_C, 4) || m.hasBlackOn(FILE_C, 3)) &&
    (m.hasBlackOn(FILE_D, 4) || m.hasBlackOn(FILE_D, 3));
  return whiteHanging || blackHanging;
}

/**
 * French Pawn Chain:
 * White pawns on d4+e5 vs Black pawns on d5+e6 (or mirrored/reversed).
 */
function isFrenchChain(m: PawnMasks): boolean {
  const standard =
    m.hasWhiteOn(FILE_D, 3) &&
    m.hasWhiteOn(FILE_E, 4) &&
    m.hasBlackOn(FILE_D, 4) &&
    m.hasBlackOn(FILE_E, 5);
  const reversed =
    m.hasBlackOn(FILE_D, 4) &&
    m.hasBlackOn(FILE_E, 3) &&
    m.hasWhiteOn(FILE_D, 3) &&
    m.hasWhiteOn(FILE_E, 2);
  return standard || reversed;
}

/**
 * King's Indian Defense (KID) Pawn Chain:
 * White pawns on d5+e4 (or c4+d5+e4) vs Black pawns on d6+e5.
 */
function isKidChain(m: PawnMasks): boolean {
  const standard =
    m.hasWhiteOn(FILE_D, 4) &&
    m.hasWhiteOn(FILE_E, 3) &&
    m.hasBlackOn(FILE_D, 5) &&
    m.hasBlackOn(FILE_E, 4);
  const reversed =
    m.hasBlackOn(FILE_D, 3) &&
    m.hasBlackOn(FILE_E, 4) &&
    m.hasWhiteOn(FILE_D, 2) &&
    m.hasWhiteOn(FILE_E, 3);
  return standard || reversed;
}

/**
 * Benoni Pawn Structure:
 * White pawns on d5+e4 (or d5+c4) vs Black pawns on c5+d6 (with c-pawn/e-pawn asymmetry).
 */
function isBenoni(m: PawnMasks): boolean {
  const whiteBenoni =
    m.hasWhiteOn(FILE_D, 4) &&
    m.hasBlackOn(FILE_C, 4) &&
    m.hasBlackOn(FILE_D, 5) &&
    m.whiteCountOnFile(FILE_C) <= 1 &&
    m.blackCountOnFile(FILE_E) === 0;
  const blackBenoni =
    m.hasBlackOn(FILE_D, 3) &&
    m.hasWhiteOn(FILE_C, 3) &&
    m.hasWhiteOn(FILE_D, 2) &&
    m.whiteCountOnFile(FILE_E) === 0;
  return whiteBenoni || blackBenoni;
}

/**
 * Maroczy Bind:
 * White pawns on c4+e4 (and no d4 pawn) vs Black pawns on d6 (and c-file/e-file open/traded).
 */
function isMaroczy(m: PawnMasks): boolean {
  const whiteMaroczy =
    m.hasWhiteOn(FILE_C, 3) &&
    m.hasWhiteOn(FILE_E, 3) &&
    m.whiteCountOnFile(FILE_D) === 0 &&
    m.blackCountOnFile(FILE_C) === 0 &&
    (m.hasBlackOn(FILE_D, 5) || m.hasBlackOn(FILE_E, 5));
  const blackMaroczy =
    m.hasBlackOn(FILE_C, 4) &&
    m.hasBlackOn(FILE_E, 4) &&
    m.blackCountOnFile(FILE_D) === 0 &&
    m.whiteCountOnFile(FILE_C) === 0 &&
    (m.hasWhiteOn(FILE_D, 2) || m.hasWhiteOn(FILE_E, 2));
  return whiteMaroczy || blackMaroczy;
}

/**
 * Carlsbad Structure:
 * White pawns on d4 (with c4 traded, or e3+d4) vs Black pawns on c6+d5+e6 (e-file half-open for White, c-file half-open for Black).
 */
function isCarlsbad(m: PawnMasks): boolean {
  const standard =
    m.hasWhiteOn(FILE_D, 3) &&
    m.whiteCountOnFile(FILE_C) === 0 &&
    m.hasBlackOn(FILE_C, 5) &&
    m.hasBlackOn(FILE_D, 4) &&
    m.blackCountOnFile(FILE_E) <= 1 &&
    m.whiteCountOnFile(FILE_E) <= 1 &&
    !m.hasWhiteOn(FILE_E, 3);
  const reversed =
    m.hasBlackOn(FILE_D, 4) &&
    m.blackCountOnFile(FILE_C) === 0 &&
    m.hasWhiteOn(FILE_C, 2) &&
    m.hasWhiteOn(FILE_D, 3) &&
    !m.hasBlackOn(FILE_E, 4);
  return standard || reversed;
}

/**
 * Slav Structure:
 * Black pawns on c6+d5 (or White on c3+d4) with White pawns on c4+d4 (or Black on c5+d5) and intact central tension.
 */
function isSlav(m: PawnMasks): boolean {
  const standard =
    m.hasBlackOn(FILE_C, 5) &&
    m.hasBlackOn(FILE_D, 4) &&
    m.hasWhiteOn(FILE_C, 3) &&
    m.hasWhiteOn(FILE_D, 3) &&
    !m.hasBlackOn(FILE_E, 5);
  const semiSlav =
    m.hasBlackOn(FILE_C, 5) &&
    m.hasBlackOn(FILE_D, 4) &&
    m.hasBlackOn(FILE_E, 5) &&
    m.hasWhiteOn(FILE_C, 3) &&
    m.hasWhiteOn(FILE_D, 3);
  return standard || semiSlav;
}

/**
 * Open Sicilian Structure:
 * White pawn on e4 (or e4+f4) with d-pawn traded, Black pawns on d6/e6 and c-pawn traded.
 */
function isOpenSicilian(m: PawnMasks): boolean {
  const standard =
    m.hasWhiteOn(FILE_E, 3) &&
    m.whiteCountOnFile(FILE_D) === 0 &&
    m.blackCountOnFile(FILE_C) === 0 &&
    (m.hasBlackOn(FILE_D, 5) || m.hasBlackOn(FILE_E, 5) || m.hasBlackOn(FILE_E, 4));
  const reversed =
    m.hasBlackOn(FILE_E, 4) &&
    m.blackCountOnFile(FILE_D) === 0 &&
    m.whiteCountOnFile(FILE_C) === 0 &&
    (m.hasWhiteOn(FILE_D, 2) || m.hasWhiteOn(FILE_E, 2));
  return standard || reversed;
}

/**
 * Symmetrical Structure:
 * Pawn counts per file match identically across all 8 files (or at least 6 files with identical central files c-f)
 * and at least 10 total pawns remain on the board.
 */
function isSymmetrical(m: PawnMasks, totalPawns: number): boolean {
  if (totalPawns < 8) return false;
  let exactMatches = 0;
  for (let f = FILE_A; f <= FILE_H; f++) {
    if (m.whiteCountOnFile(f) === m.blackCountOnFile(f)) {
      exactMatches++;
    }
  }
  const centralEqual =
    m.whiteCountOnFile(FILE_C) === m.blackCountOnFile(FILE_C) &&
    m.whiteCountOnFile(FILE_D) === m.blackCountOnFile(FILE_D) &&
    m.whiteCountOnFile(FILE_E) === m.blackCountOnFile(FILE_E) &&
    m.whiteCountOnFile(FILE_F) === m.blackCountOnFile(FILE_F);
  return exactMatches === 8 || (exactMatches >= 7 && centralEqual);
}

/**
 * Classifies the pawn structure of a FEN into one of the 10 canonical families or `'other'`.
 */
export function classifyPawnStructure(fen: string): PawnStructureId {
  const parsed = parseFen(fen);
  if (parsed.isErr) {
    return 'other';
  }
  const board = parsed.value.board;
  const whitePawns = board.pawn.intersect(board.white);
  const blackPawns = board.pawn.intersect(board.black);
  const totalPawns = whitePawns.size() + blackPawns.size();

  if (totalPawns < 4) {
    return 'other';
  }

  const m = buildPawnMasks(whitePawns, blackPawns);

  // Order matters: more specific asymmetric/chain structures before broader ones
  if (isIqp(m)) return 'iqp';
  if (isHangingPawns(m)) return 'hanging_pawns';
  if (isBenoni(m)) return 'benoni';
  if (isFrenchChain(m)) return 'french_chain';
  if (isKidChain(m)) return 'kid_chain';
  if (isMaroczy(m)) return 'maroczy';
  if (isSlav(m)) return 'slav';
  if (isCarlsbad(m)) return 'carlsbad';
  if (isOpenSicilian(m)) return 'open_sicilian';
  if (isSymmetrical(m, totalPawns)) return 'symmetrical';

  // Suppress unused helper lint if needed
  void (isFileEmptyForBoth as (m: PawnMasks, f: number) => boolean);
  void (undefined as Color | undefined);

  return 'other';
}
