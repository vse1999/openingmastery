/**
 * Deterministic 64-bit FNV-1a style hash (two 32-bit halves) for stable IDs across
 * browser, Web Worker, Node, and Cloudflare Worker without async crypto overhead.
 */
export function stableHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export function makeNodeId(chapterId: string, uciPath: string[]): string {
  return stableHash(`${chapterId}::${uciPath.join(' ')}`);
}

export interface StableHashState {
  h1: number;
  h2: number;
  len: number;
}

export function initStableHash(prefix: string): StableHashState {
  return updateStableHash({ h1: 0x811c9dc5, h2: 0x811c9dc5, len: 0 }, prefix);
}

export function updateStableHash(state: StableHashState, chunk: string): StableHashState {
  let { h1, h2, len } = state;
  for (let i = 0; i < chunk.length; i++) {
    const ch = chunk.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (len & 0xff);
    h2 = Math.imul(h2, 0x01000193);
    len++;
  }
  return { h1, h2, len };
}

export function finalizeStableHash(state: StableHashState): string {
  return (state.h1 >>> 0).toString(16).padStart(8, '0') + (state.h2 >>> 0).toString(16).padStart(8, '0');
}

export function stepNodeIdHash(
  parentState: StableHashState,
  uci: string,
  isFirstMove: boolean,
): StableHashState {
  const withSep = isFirstMove ? parentState : updateStableHash(parentState, ' ');
  return updateStableHash(withSep, uci);
}

export function makeLineId(chapterIdx: number, nodeIds: string[]): string {
  return stableHash(`line:${chapterIdx}:${nodeIds.join('>')}`);
}

/**
 * Normalizes a FEN string by stripping the halfmove clock and fullmove number,
 * keeping only board placement, active color, castling rights, and en-passant target.
 * Transpositions in the same course therefore share the same card key.
 */
export function normalizeFenKey(fen: string): string {
  const parts = fen.trim().split(/\s+/);
  return parts.slice(0, 4).join(' ');
}

function expandFenRank(rankStr: string): string {
  let out = '';
  for (let i = 0; i < rankStr.length; i++) {
    const ch = rankStr[i]!;
    const code = ch.charCodeAt(0);
    if (code >= 49 && code <= 56) {
      out += '.'.repeat(code - 48);
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Canonicalizes a 4-field FEN key by also stripping pseudo-en-passant squares
 * when no enemy pawn stands on an adjacent file to capture en passant.
 */
export function canonicalizeFenKey(fen: string): string {
  const parts = fen.trim().split(/\s+/).slice(0, 4);
  if (parts.length < 4) return parts.join(' ');
  const ep = parts[3]!;
  if (ep !== '-' && /^[a-h][36]$/.test(ep)) {
    const rows = parts[0]!.split('/');
    if (rows.length === 8) {
      const fileIdx = ep.charCodeAt(0) - 97;
      const isRank3 = ep[1] === '3';
      const targetRow = expandFenRank(isRank3 ? rows[4]! : rows[3]!);
      const attacker = isRank3 ? 'p' : 'P';
      const hasLeft = fileIdx > 0 && targetRow[fileIdx - 1] === attacker;
      const hasRight = fileIdx < 7 && targetRow[fileIdx + 1] === attacker;
      if (!hasLeft && !hasRight) {
        parts[3] = '-';
      }
    }
  }
  return parts.join(' ');
}

function canonicalizeCastlingCardUci(fenKey: string, uci: string): string {
  if (uci !== 'e1g1' && uci !== 'e1c1' && uci !== 'e8g8' && uci !== 'e8c8') {
    return uci;
  }
  const board = fenKey.split(' ')[0] ?? '';
  const rows = board.split('/');
  if (rows.length !== 8) return uci;
  if (uci === 'e1g1' || uci === 'e1c1') {
    const r1 = expandFenRank(rows[7]!);
    if (r1[4] === 'K') {
      return uci === 'e1g1' ? 'e1h1' : 'e1a1';
    }
  } else {
    const r8 = expandFenRank(rows[0]!);
    if (r8[4] === 'k') {
      return uci === 'e8g8' ? 'e8h8' : 'e8a8';
    }
  }
  return uci;
}

export function makeCardId(courseId: string, fenOrKey: string, uci: string): string {
  const fenKey = normalizeFenKey(fenOrKey);
  const canonicalUci = canonicalizeCastlingCardUci(fenKey, uci);
  return stableHash(`card:${courseId}:${fenKey}:${canonicalUci}`);
}
