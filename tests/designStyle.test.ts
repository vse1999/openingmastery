import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type AppSettings } from '@shared/types';
import {
  DESIGN_STYLE_IDS,
  DESIGN_STYLES,
  getDesignStyleMeta,
  isDesignStyle,
} from '@shared/designStyles';
import { normalizeAppSettings } from '@shared/siteThemes';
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

describe('designStyle validation & migration', () => {
  it('settingsSchema and partialSettingsSchema accept all 4 styles and reject invalid ones', () => {
    for (const style of DESIGN_STYLE_IDS) {
      const full = settingsSchema.safeParse({ ...DEFAULT_SETTINGS, designStyle: style });
      expect(full.success).toBe(true);
      if (full.success) {
        expect(full.data.designStyle).toBe(style);
      }

      const partial = partialSettingsSchema.safeParse({ designStyle: style });
      expect(partial.success).toBe(true);
    }

    const invalidFull = settingsSchema.safeParse({
      ...DEFAULT_SETTINGS,
      designStyle: 'brutalist',
    });
    expect(invalidFull.success).toBe(false);

    const invalidPartial = partialSettingsSchema.safeParse({ designStyle: 'glass' });
    expect(invalidPartial.success).toBe(false);
  });

  it('legacy settings payload without designStyle defaults to studio', () => {
    const legacy = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
    delete legacy.designStyle;
    const parsed = settingsSchema.safeParse(legacy);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.designStyle).toBe('studio');
    }

    const rowsWithoutStyle = parseSettingsRows([{ key: 'siteTheme', value: '"walnut"' }]);
    expect(rowsWithoutStyle.designStyle).toBe('studio');
    expect(rowsWithoutStyle.siteTheme).toBe('walnut');

    const rowsWithInvalidStyle = parseSettingsRows([
      { key: 'designStyle', value: '"unknown-style"' },
    ]);
    expect(rowsWithInvalidStyle.designStyle).toBe('studio');

    const rowsWithValidStyle = parseSettingsRows([
      { key: 'designStyle', value: '"editorial"' },
    ]);
    expect(rowsWithValidStyle.designStyle).toBe('editorial');
  });

  it('normalizeAppSettings defaults missing/invalid designStyle to studio and preserves valid ones', () => {
    expect(normalizeAppSettings(null).designStyle).toBe('studio');
    expect(normalizeAppSettings({}).designStyle).toBe('studio');
    expect(
      normalizeAppSettings({
        designStyle: 'invalid' as unknown as AppSettings['designStyle'],
      }).designStyle,
    ).toBe('studio');
    expect(normalizeAppSettings({ designStyle: 'console' }).designStyle).toBe('console');
    expect(normalizeAppSettings({ designStyle: 'arena' }).designStyle).toBe('arena');
  });

  it('DESIGN_STYLES metadata covers all 4 styles and helpers resolve fallbacks', () => {
    expect(DESIGN_STYLES.map((s) => s.id)).toEqual(['studio', 'editorial', 'console', 'arena']);
    expect(isDesignStyle('studio')).toBe(true);
    expect(isDesignStyle('arena')).toBe(true);
    expect(isDesignStyle('retro')).toBe(false);
    expect(getDesignStyleMeta('editorial').name).toBe('Editorial');
  });

  it('PATCH /api/settings persists designStyle independently of siteTheme', async () => {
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
              return [['siteTheme', '"royal"', 1000]];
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
        body: JSON.stringify({ designStyle: 'console' }),
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { settings: AppSettings };
    expect(body.settings.designStyle).toBe('console');
    expect(body.settings.siteTheme).toBe('royal');
    expect(upserts).toEqual([{ key: 'designStyle', value: '"console"' }]);
  });
});
