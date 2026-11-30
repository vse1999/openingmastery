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

export function makeCardId(courseId: string, fenOrKey: string, uci: string): string {
  const fenKey = normalizeFenKey(fenOrKey);
  return stableHash(`card:${courseId}:${fenKey}:${uci}`);
}
