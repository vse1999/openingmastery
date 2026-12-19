import { Hono } from 'hono';
import type { Env } from '../env';
import { getDb } from '../db/client';
import { settings } from '../db/schema';
import { DEFAULT_SETTINGS, type AppSettings } from '@shared/types';
import { partialSettingsSchema, settingsSchema } from '@shared/validation';

export const settingsRoutes = new Hono<{ Bindings: Env }>();

export function parseSettingsRows(rows: Array<{ key: string; value: string }>): AppSettings {
  const result: AppSettings = { ...DEFAULT_SETTINGS };
  let hasSiteTheme = false;
  let hasDarkMode = false;

  for (const row of rows) {
    if (!(row.key in settingsSchema.shape)) continue;
    const key = row.key as keyof AppSettings;
    try {
      const parsedVal = JSON.parse(row.value) as unknown;
      const validated = settingsSchema.shape[key].safeParse(parsedVal);
      if (validated.success) {
        (result as unknown as Record<string, unknown>)[key] = validated.data;
        if (key === 'siteTheme') hasSiteTheme = true;
        if (key === 'darkMode') hasDarkMode = true;
      }
    } catch {
      // Ignore malformed entry
    }
  }

  if (!hasSiteTheme && hasDarkMode) {
    result.siteTheme = result.darkMode ? 'midnight' : 'light';
  }
  result.darkMode = result.siteTheme !== 'light';

  return result;
}

settingsRoutes.get('/', async (c) => {
  const db = getDb(c.env.DB);
  const rows = await db.select().from(settings);
  return c.json({ settings: parseSettingsRows(rows) });
});

settingsRoutes.put('/', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = settingsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid settings payload', details: parsed.error.flatten() }, 400);
  }

  const now = Date.now();
  const data: AppSettings = {
    ...parsed.data,
    darkMode: parsed.data.siteTheme !== 'light',
  };
  const stmts = (Object.entries(data) as [keyof AppSettings, AppSettings[keyof AppSettings]][]).map(
    ([key, value]) =>
      c.env.DB.prepare(
        `INSERT INTO settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).bind(key, JSON.stringify(value), now),
  );

  await c.env.DB.batch(stmts);
  return c.json({ settings: data });
});

settingsRoutes.patch('/', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = partialSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid settings payload', details: parsed.error.flatten() }, 400);
  }

  const entries = (
    Object.entries(parsed.data) as [keyof AppSettings, AppSettings[keyof AppSettings] | undefined][]
  ).filter((entry): entry is [keyof AppSettings, AppSettings[keyof AppSettings]] => entry[1] !== undefined);

  const db = getDb(c.env.DB);
  const existingRows = await db.select().from(settings);
  const merged = parseSettingsRows(existingRows);

  if (entries.length > 0) {
    const now = Date.now();
    const stmts = entries.map(([key, value]) => {
      (merged as unknown as Record<string, unknown>)[key] = value;
      return c.env.DB.prepare(
        `INSERT INTO settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).bind(key, JSON.stringify(value), now);
    });
    await c.env.DB.batch(stmts);
  }

  if (parsed.data.siteTheme !== undefined) {
    merged.darkMode = parsed.data.siteTheme !== 'light';
  } else if (parsed.data.darkMode !== undefined) {
    merged.siteTheme = parsed.data.darkMode
      ? merged.siteTheme === 'light'
        ? 'midnight'
        : merged.siteTheme
      : 'light';
  }

  return c.json({ settings: merged });
});

settingsRoutes.get('/export-backup', async (c) => {
  const [settingsRes, coursesRes, cardsRes, progressRes, statsRes, reviewCountRes] =
    await c.env.DB.batch([
      c.env.DB.prepare('SELECT key, value, updated_at AS updatedAt FROM settings'),
      c.env.DB.prepare(
        `SELECT id, name, color, kind, chapter_count AS chapterCount, line_count AS lineCount,
                tags_json AS tagsJson, lichess_study_id AS lichessStudyId, created_at AS createdAt, updated_at AS updatedAt
         FROM courses`,
      ),
      c.env.DB.prepare(
        `SELECT id, course_id AS courseId, fen, uci, san, due, stability, difficulty,
                elapsed_days AS elapsedDays, scheduled_days AS scheduledDays, reps, lapses, state, last_review AS lastReview
         FROM cards`,
      ),
      c.env.DB.prepare(
        `SELECT course_id AS courseId, line_id AS lineId, chapter_idx AS chapterIdx, learned_at AS learnedAt, suspended
         FROM line_progress`,
      ),
      c.env.DB.prepare(
        `SELECT course_id AS courseId, total_reviews AS totalReviews, correct_reviews AS correctReviews, updated_at AS updatedAt
         FROM course_stats`,
      ),
      c.env.DB.prepare('SELECT count(*) AS count FROM review_log'),
    ]);

  const reviewCountRow = (reviewCountRes?.results?.[0] ?? null) as { count?: number } | null;
  const payload = {
    exportedAt: new Date().toISOString(),
    version: 1,
    settings: parseSettingsRows((settingsRes?.results ?? []) as Array<{ key: string; value: string }>),
    courses: coursesRes?.results ?? [],
    cards: cardsRes?.results ?? [],
    lineProgress: progressRes?.results ?? [],
    courseStats: statsRes?.results ?? [],
    reviewLogCount: Number(reviewCountRow?.count ?? 0),
  };

  return c.json(payload, 200, {
    'Content-Disposition': 'attachment; filename="opening-mastery-backup.json"',
  });
});
