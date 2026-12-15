import type { DesignStyle } from './types';

export const DESIGN_STYLE_IDS: readonly DesignStyle[] = [
  'studio',
  'editorial',
  'console',
  'arena',
] as const;

export function isDesignStyle(val: unknown): val is DesignStyle {
  return typeof val === 'string' && (DESIGN_STYLE_IDS as readonly string[]).includes(val);
}

export interface DesignStyleMeta {
  id: DesignStyle;
  name: string;
  tagline: string;
  description: string;
}

export const DESIGN_STYLES: readonly DesignStyleMeta[] = [
  {
    id: 'studio',
    name: 'Studio',
    tagline: 'Modular bento',
    description: 'Floating dock, soft elevation, and asymmetrical bento tiles.',
  },
  {
    id: 'editorial',
    name: 'Editorial',
    tagline: 'Print journal',
    description: 'Serif display, hairline rules, numbered sections, and airy margins.',
  },
  {
    id: 'console',
    name: 'Console',
    tagline: 'Analysis terminal',
    description: 'Left icon rail, tiled 1px panes, compact density, and mono numerals.',
  },
  {
    id: 'arena',
    name: 'Arena',
    tagline: 'Live broadcast',
    description: 'Condensed uppercase display, chamfered panels, and scoreboard bands.',
  },
] as const;

export const DESIGN_STYLE_MAP: Record<DesignStyle, DesignStyleMeta> = {
  studio: DESIGN_STYLES[0]!,
  editorial: DESIGN_STYLES[1]!,
  console: DESIGN_STYLES[2]!,
  arena: DESIGN_STYLES[3]!,
};

export function getDesignStyleMeta(style: DesignStyle): DesignStyleMeta {
  return DESIGN_STYLE_MAP[style] ?? DESIGN_STYLE_MAP.studio;
}
