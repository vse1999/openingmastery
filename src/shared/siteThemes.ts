import { isDesignStyle } from './designStyles';
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type DarkSiteTheme,
  type DesignStyle,
  type SiteTheme,
} from './types';

export const SITE_THEME_IDS: readonly SiteTheme[] = [
  'midnight',
  'obsidian',
  'walnut',
  'royal',
  'light',
] as const;

export const DARK_SITE_THEME_IDS: readonly DarkSiteTheme[] = [
  'midnight',
  'obsidian',
  'walnut',
  'royal',
] as const;

export function isSiteTheme(val: unknown): val is SiteTheme {
  return typeof val === 'string' && (SITE_THEME_IDS as readonly string[]).includes(val);
}

export function isDarkSiteTheme(val: unknown): val is DarkSiteTheme {
  return typeof val === 'string' && (DARK_SITE_THEME_IDS as readonly string[]).includes(val);
}

export interface SiteThemeSwatches {
  canvas: string;
  surface: string;
  surfaceControl: string;
  border: string;
  fg: string;
  fgMuted: string;
  accent: string;
  accentFg: string;
}

export interface SiteThemeMeta {
  id: SiteTheme;
  name: string;
  description: string;
  isDark: boolean;
  themeColor: string;
  swatches: SiteThemeSwatches;
}

export const SITE_THEMES: readonly SiteThemeMeta[] = [
  {
    id: 'midnight',
    name: 'Midnight',
    description: 'Slate & emerald',
    isDark: true,
    themeColor: '#0f172a',
    swatches: {
      canvas: '#020617',
      surface: '#0f172a',
      surfaceControl: '#1e293b',
      border: '#334155',
      fg: '#f1f5f9',
      fgMuted: '#94a3b8',
      accent: '#10b981',
      accentFg: '#022c22',
    },
  },
  {
    id: 'obsidian',
    name: 'Obsidian',
    description: 'OLED black & cyan',
    isDark: true,
    themeColor: '#111111',
    swatches: {
      canvas: '#000000',
      surface: '#111111',
      surfaceControl: '#1c1c1c',
      border: '#363636',
      fg: '#f5f5f5',
      fgMuted: '#9e9e9e',
      accent: '#22d3ee',
      accentFg: '#041e24',
    },
  },
  {
    id: 'walnut',
    name: 'Walnut',
    description: 'Espresso & warm gold',
    isDark: true,
    themeColor: '#1f1914',
    swatches: {
      canvas: '#14100c',
      surface: '#1f1914',
      surfaceControl: '#2d241c',
      border: '#47392c',
      fg: '#f6efe7',
      fgMuted: '#b09e88',
      accent: '#d4a24c',
      accentFg: '#1a1104',
    },
  },
  {
    id: 'royal',
    name: 'Royal',
    description: 'Deep indigo & violet',
    isDark: true,
    themeColor: '#15132b',
    swatches: {
      canvas: '#0b0a1a',
      surface: '#15132b',
      surfaceControl: '#211d40',
      border: '#3c366d',
      fg: '#f3f1ff',
      fgMuted: '#a59ec9',
      accent: '#b78bfa',
      accentFg: '#140a2b',
    },
  },
  {
    id: 'light',
    name: 'Light',
    description: 'Bright daylight',
    isDark: false,
    themeColor: '#f8fafc',
    swatches: {
      canvas: '#f8fafc',
      surface: '#ffffff',
      surfaceControl: '#e2e8f0',
      border: '#cbd5e1',
      fg: '#0f172a',
      fgMuted: '#475569',
      accent: '#047857',
      accentFg: '#ffffff',
    },
  },
] as const;

export const SITE_THEME_MAP: Record<SiteTheme, SiteThemeMeta> = {
  midnight: SITE_THEMES[0]!,
  obsidian: SITE_THEMES[1]!,
  walnut: SITE_THEMES[2]!,
  royal: SITE_THEMES[3]!,
  light: SITE_THEMES[4]!,
};

export function getSiteThemeMeta(theme: SiteTheme): SiteThemeMeta {
  return SITE_THEME_MAP[theme] ?? SITE_THEME_MAP.midnight;
}

/**
 * Normalizes a partial or legacy AppSettings object, migrating legacy
 * `darkMode`-only records to `siteTheme` and keeping `darkMode` in sync.
 */
export function normalizeAppSettings(
  raw: Partial<AppSettings> | null | undefined,
): AppSettings {
  const input = raw && typeof raw === 'object' ? raw : {};
  const merged: AppSettings = { ...DEFAULT_SETTINGS, ...input };

  let siteTheme: SiteTheme;
  if (isSiteTheme(input.siteTheme)) {
    siteTheme = input.siteTheme;
  } else if (input.darkMode === false) {
    siteTheme = 'light';
  } else {
    siteTheme = 'midnight';
  }

  const designStyle: DesignStyle = isDesignStyle(input.designStyle)
    ? input.designStyle
    : DEFAULT_SETTINGS.designStyle;

  const desiredRetention =
    typeof input.desiredRetention === 'number' &&
    Number.isFinite(input.desiredRetention) &&
    input.desiredRetention >= 0.75 &&
    input.desiredRetention <= 0.97
      ? input.desiredRetention
      : DEFAULT_SETTINGS.desiredRetention;

  const hapticsEnabled =
    typeof input.hapticsEnabled === 'boolean'
      ? input.hapticsEnabled
      : DEFAULT_SETTINGS.hapticsEnabled;

  const learnMaxDepth =
    typeof input.learnMaxDepth === 'number' &&
    Number.isFinite(input.learnMaxDepth) &&
    input.learnMaxDepth >= 0 &&
    input.learnMaxDepth <= 40
      ? Math.round(input.learnMaxDepth)
      : DEFAULT_SETTINGS.learnMaxDepth;

  const sparringRatingBucket =
    typeof input.sparringRatingBucket === 'number' &&
    Number.isFinite(input.sparringRatingBucket) &&
    input.sparringRatingBucket >= 1000 &&
    input.sparringRatingBucket <= 2500
      ? Math.round(input.sparringRatingBucket)
      : DEFAULT_SETTINGS.sparringRatingBucket;

  return {
    ...merged,
    siteTheme,
    darkMode: siteTheme !== 'light',
    designStyle,
    desiredRetention,
    hapticsEnabled,
    learnMaxDepth,
    sparringRatingBucket,
  };
}
