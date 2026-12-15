import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type AppSettings } from '@shared/types';
import {
  normalizeAppSettings,
  SITE_THEME_IDS,
  SITE_THEMES,
} from '@shared/siteThemes';
import { partialSettingsSchema, settingsSchema } from '@shared/validation';
import { parseSettingsRows } from '@worker/routes/settings';
import app from '@worker/index';
import type { Env } from '@worker/env';

function createMockEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: {} as D1Database,
    BUCKET: {} as R2Bucket,
    DEV_AUTH_BYPASS: 'true',
    ACCESS_TEAM_DOMAIN: '',
    ACCESS_AUD: '',
    ...overrides,
  };
}

describe('siteTheme validation & migration', () => {
  it('settingsSchema and partialSettingsSchema accept all 5 site themes and reject invalid ones', () => {
    for (const theme of SITE_THEME_IDS) {
      const full = settingsSchema.safeParse({ ...DEFAULT_SETTINGS, siteTheme: theme });
      expect(full.success).toBe(true);

      const partial = partialSettingsSchema.safeParse({ siteTheme: theme });
      expect(partial.success).toBe(true);
    }

    const invalidFull = settingsSchema.safeParse({
      ...DEFAULT_SETTINGS,
      siteTheme: 'neon-pink',
    });
    expect(invalidFull.success).toBe(false);

    const invalidPartial = partialSettingsSchema.safeParse({ siteTheme: 'sepia' });
    expect(invalidPartial.success).toBe(false);
  });

  it('SITE_THEMES metadata defines all 5 themes with complete swatch tokens', () => {
    expect(SITE_THEMES.map((t) => t.id)).toEqual([
      'midnight',
      'obsidian',
      'walnut',
      'royal',
      'light',
    ]);
    for (const meta of SITE_THEMES) {
      expect(meta.themeColor).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(meta.swatches.canvas).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(meta.swatches.surface).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(meta.swatches.accent).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });

  it('parseSettingsRows migrates legacy darkMode-only rows and keeps darkMode synced', () => {
    expect(parseSettingsRows([])).toEqual({
      ...DEFAULT_SETTINGS,
      siteTheme: 'midnight',
      darkMode: true,
    });

    const legacyLight = parseSettingsRows([{ key: 'darkMode', value: 'false' }]);
    expect(legacyLight.siteTheme).toBe('light');
    expect(legacyLight.darkMode).toBe(false);

    const legacyDark = parseSettingsRows([{ key: 'darkMode', value: 'true' }]);
    expect(legacyDark.siteTheme).toBe('midnight');
    expect(legacyDark.darkMode).toBe(true);

    const walnutWithStaleDarkMode = parseSettingsRows([
      { key: 'siteTheme', value: '"walnut"' },
      { key: 'darkMode', value: 'false' },
    ]);
    expect(walnutWithStaleDarkMode.siteTheme).toBe('walnut');
    expect(walnutWithStaleDarkMode.darkMode).toBe(true);

    const lightWithStaleDarkMode = parseSettingsRows([
      { key: 'siteTheme', value: '"light"' },
      { key: 'darkMode', value: 'true' },
    ]);
    expect(lightWithStaleDarkMode.siteTheme).toBe('light');
    expect(lightWithStaleDarkMode.darkMode).toBe(false);
  });

  it('normalizeAppSettings migrates legacy client settings and syncs darkMode', () => {
    expect(normalizeAppSettings(null)).toEqual(DEFAULT_SETTINGS);

    const legacyLight = normalizeAppSettings({ darkMode: false });
    expect(legacyLight.siteTheme).toBe('light');
    expect(legacyLight.darkMode).toBe(false);

    const legacyDark = normalizeAppSettings({ darkMode: true });
    expect(legacyDark.siteTheme).toBe('midnight');
    expect(legacyDark.darkMode).toBe(true);

    const invalidTheme = normalizeAppSettings({
      siteTheme: 'invalid' as unknown as AppSettings['siteTheme'],
      darkMode: false,
    });
    expect(invalidTheme.siteTheme).toBe('light');
    expect(invalidTheme.darkMode).toBe(false);

    const outOfSync = normalizeAppSettings({ siteTheme: 'royal', darkMode: false });
    expect(outOfSync.siteTheme).toBe('royal');
    expect(outOfSync.darkMode).toBe(true);
  });

  it('PATCH /api/settings persists siteTheme and returns synced darkMode', async () => {
    const upserts: Array<{ key: string; value: string }> = [];
    const mockDb = {
      prepare(sql: string) {
        let boundArgs: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            boundArgs = args;
            return this;
          },
          async raw() {
            if (sql.includes('from "settings"')) {
              return [['darkMode', 'false', 1000]];
            }
            return [];
          },
          async run() {
            if (sql.includes('INSERT INTO settings')) {
              upserts.push({ key: String(boundArgs[0]), value: String(boundArgs[1]) });
            }
            return { success: true };
          },
        };
      },
      async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
        for (const s of stmts) {
          await s.run();
        }
        return [];
      },
    } as unknown as D1Database;

    const env = createMockEnv({ DB: mockDb });
    const res = await app.request(
      '/api/settings',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteTheme: 'obsidian', darkMode: true }),
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { settings: AppSettings };
    expect(body.settings.siteTheme).toBe('obsidian');
    expect(body.settings.darkMode).toBe(true);
    expect(upserts).toEqual([
      { key: 'darkMode', value: 'true' },
      { key: 'siteTheme', value: '"obsidian"' },
    ]);
  });
});
