const NAG_GLYPHS: Record<number, { glyph: string; label: string }> = {
  1: { glyph: '!', label: 'Good move' },
  2: { glyph: '?', label: 'Mistake' },
  3: { glyph: '!!', label: 'Brilliant move' },
  4: { glyph: '??', label: 'Blunder' },
  5: { glyph: '!?', label: 'Interesting move' },
  6: { glyph: '?!', label: 'Dubious move' },
  7: { glyph: '□', label: 'Only move' },
  10: { glyph: '=', label: 'Equal position' },
  11: { glyph: '=', label: 'Equal chances' },
  13: { glyph: '∞', label: 'Unclear position' },
  14: { glyph: '+=', label: 'White is slightly better' },
  15: { glyph: '=+', label: 'Black is slightly better' },
  16: { glyph: '±', label: 'White is clearly better' },
  17: { glyph: '∓', label: 'Black is clearly better' },
  18: { glyph: '+-', label: 'White is winning' },
  19: { glyph: '-+', label: 'Black is winning' },
  22: { glyph: '⊙', label: 'Zugzwang' },
  32: { glyph: '⟳', label: 'Development advantage' },
  36: { glyph: '↑', label: 'Initiative' },
  40: { glyph: '→', label: 'Attack' },
  44: { glyph: '=∞', label: 'Compensation' },
  132: { glyph: '⇆', label: 'Counterplay' },
  138: { glyph: '⊕', label: 'Time trouble' },
  146: { glyph: 'N', label: 'Novelty' },
};

export function formatNag(nag: number): string {
  return NAG_GLYPHS[nag]?.glyph ?? `$${nag}`;
}

export function describeNag(nag: number): string {
  return NAG_GLYPHS[nag]?.label ?? `NAG $${nag}`;
}

export function formatNags(nags: number[]): string {
  return nags.map(formatNag).join('');
}
